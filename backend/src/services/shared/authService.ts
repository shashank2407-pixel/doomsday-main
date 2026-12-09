import crypto from 'crypto';
import argon2 from 'argon2';
import { pool, withTransaction } from '../../db/pool';
import { clearSessionCache, hashSessionToken } from '../../middleware/authMiddleware';
import { writeAuditLog } from './auditService';

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function loginWithPassword(params: {
  username: string;
  password: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  const cleanUsername = params.username.trim();

  // Phase 1: Fast read without holding any DB connection or transaction lock during Argon2id CPU verification
  const userRes = await pool.query(
    `SELECT u.*, t.team_code, t.team_name, t.status AS team_status, e.session_epoch
       FROM users u
       LEFT JOIN teams t ON t.id = u.team_id
       CROSS JOIN event_state e
      WHERE u.username = $1 AND e.id = 1`,
    [cleanUsername]
  );

  if (userRes.rows.length === 0) {
    await writeAuditLog({
      actorUserId: null,
      actorRole: 'ANON',
      actionType: 'LOGIN_FAILED_UNKNOWN_USER',
      targetEntity: 'USER',
      targetId: cleanUsername,
      ipAddress: params.ipAddress,
    }).catch(() => {});
    throw Object.assign(new Error('Invalid username or password.'), { statusCode: 401, code: 'INVALID_CREDENTIALS' });
  }

  const user = userRes.rows[0];
  if (!user.is_active) {
    throw Object.assign(new Error('Account has been disabled by administrator.'), { statusCode: 403, code: 'ACCOUNT_DISABLED' });
  }

  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    const remainingSec = Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 1000);
    throw Object.assign(new Error(`Account temporarily locked. Retry in ${remainingSec}s.`), {
      statusCode: 423,
      code: 'ACCOUNT_LOCKED',
      details: { retryAfterSeconds: remainingSec },
    });
  }

  // Phase 2: CPU-intensive Argon2id verification executes with ZERO Postgres connections held
  const verified = await argon2.verify(user.password_hash, params.password);

  // Phase 3: Brief atomic DB commit (records lockout or issues session, writing audit log last)
  const outcome = await withTransaction(async (client) => {
    const lockedUserRes = await client.query(
      `SELECT u.id, u.role_code, u.failed_login_attempts, u.locked_until, u.is_active,
              e.session_epoch
         FROM users u
         CROSS JOIN event_state e
        WHERE u.id = $1 AND e.id = 1
        FOR UPDATE OF u`,
      [user.id]
    );
    const fresh = lockedUserRes.rows[0];
    if (!fresh || !fresh.is_active) {
      return { ok: false as const, statusCode: 403, code: 'ACCOUNT_DISABLED', message: 'Account has been disabled by administrator.' };
    }
    if (fresh.locked_until && new Date(fresh.locked_until).getTime() > Date.now()) {
      const remainingSec = Math.ceil((new Date(fresh.locked_until).getTime() - Date.now()) / 1000);
      return {
        ok: false as const,
        statusCode: 423,
        code: 'ACCOUNT_LOCKED',
        message: `Account temporarily locked. Retry in ${remainingSec}s.`,
        details: { retryAfterSeconds: remainingSec },
      };
    }

    if (!verified) {
      const nextFailures = (fresh.failed_login_attempts ?? 0) + 1;
      const shouldLock = nextFailures >= 5;
      await client.query(
        `UPDATE users
            SET failed_login_attempts = $1,
                locked_until = CASE WHEN $2 THEN NOW() + INTERVAL '5 minutes' ELSE NULL END,
                updated_at = NOW()
          WHERE id = $3`,
        [nextFailures, shouldLock, user.id]
      );
      await writeAuditLog({
        actorUserId: user.id,
        actorRole: user.role_code,
        actionType: shouldLock ? 'LOGIN_LOCKED_OUT' : 'LOGIN_FAILED_BAD_PASSWORD',
        targetEntity: 'USER',
        targetId: user.id,
        ipAddress: params.ipAddress,
      }, client);
      return { ok: false as const, statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' };
    }

    if (fresh.failed_login_attempts > 0 || fresh.locked_until !== null) {
      await client.query(
        `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $1`,
        [user.id]
      );
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(rawToken);
    const csrfToken = crypto.randomBytes(24).toString('hex');

    await client.query(
      `INSERT INTO sessions (token_hash, user_id, csrf_token, session_epoch, ip_address, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '12 hours')`,
      [tokenHash, user.id, csrfToken, fresh.session_epoch, params.ipAddress ?? null, params.userAgent ?? null]
    );

    await writeAuditLog({
      actorUserId: user.id,
      actorRole: user.role_code,
      actionType: 'LOGIN_SUCCESS',
      targetEntity: 'USER',
      targetId: user.id,
      ipAddress: params.ipAddress,
    }, client);

    return {
      ok: true as const,
      rawToken,
      csrfToken,
      user: {
        userId: user.id,
        username: user.username,
        displayName: user.display_name,
        role: user.role_code,
        teamId: user.team_id,
        teamCode: user.team_code,
        teamName: user.team_name,
        teamStatus: user.team_status,
        apiOnboardingCompleted: Boolean(user.api_onboarding_completed),
        apiKeyStatus: (user.api_key_status ?? 'NOT_SUBMITTED') as 'NOT_SUBMITTED' | 'FAILED' | 'VERIFIED',
        apiKeyVerifiedAt: user.api_key_verified_at ?? null,
        apiKeyUpdatedAt: user.api_key_updated_at ?? null,
        apiKeyReplacementCount: Number(user.api_key_replacement_count ?? 0),
        imageGenerationVerified: Boolean(user.gemini_image_verified),
        imageGenerationModel: (user.gemini_image_model as string | null) ?? null,
        imageGenerationVerifiedAt: user.gemini_image_verified_at ?? null,
        imageGenerationErrorCode: (user.gemini_image_error_code as string | null) ?? null,
      },
    };
  });

  if (!outcome.ok) {
    throw Object.assign(new Error(outcome.message), {
      statusCode: outcome.statusCode,
      code: outcome.code,
      details: outcome.details,
    });
  }
  return outcome;
}

export async function logoutSession(rawToken: string | undefined, userId?: string, role?: string) {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  clearSessionCache(tokenHash);
  await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE token_hash = $1', [tokenHash]);
  if (userId && role) {
    await writeAuditLog({
      actorUserId: userId,
      actorRole: role,
      actionType: 'LOGOUT',
      targetEntity: 'USER',
      targetId: userId,
    }).catch(() => {});
  }
}

export async function bumpGlobalSessionEpoch(actorUserId: string, reason: string) {
  const newEpoch = await withTransaction(async (client) => {
    const res = await client.query(
      'UPDATE event_state SET session_epoch = session_epoch + 1, version = version + 1, updated_at = NOW() WHERE id = 1 RETURNING session_epoch'
    );
    await writeAuditLog({
      actorUserId,
      actorRole: 'SUPER_ADMIN',
      actionType: 'GLOBAL_SESSION_EPOCH_BUMPED',
      targetEntity: 'EVENT_STATE',
      targetId: '1',
      reason,
      details: { newEpoch: res.rows[0].session_epoch },
    }, client);
    return res.rows[0].session_epoch as number;
  });
  clearSessionCache();
  return newEpoch;
}
