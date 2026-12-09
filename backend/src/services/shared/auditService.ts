import crypto from 'crypto';
import { PoolClient } from 'pg';
import { withTransaction } from '../../db/pool';

export interface AuditInput {
  actorUserId: string | null;
  actorRole: string;
  actionType: string;
  targetEntity?: string;
  targetId?: string;
  ipAddress?: string;
  reason?: string;
  details?: Record<string, unknown>;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalize(v);
      }
    }
    return out;
  }
  return value;
}

function computeEntryHash(prevHash: string, payload: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(`${prevHash}|${JSON.stringify(canonicalize(payload))}`)
    .digest('hex');
}

export async function writeAuditLog(input: AuditInput, existingClient?: PoolClient): Promise<string> {
  const runner = async (client: PoolClient): Promise<string> => {
    await client.query('SELECT pg_advisory_xact_lock(900001)');

    const prevRes = await client.query<{ entry_hash: string }>(
      'SELECT entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1'
    );
    const prevHash = prevRes.rows[0]?.entry_hash ?? 'GENESIS_00000000000000000000000000000000';

    const payload = {
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      actionType: input.actionType,
      targetEntity: input.targetEntity ?? null,
      targetId: input.targetId ?? null,
      reason: input.reason ?? null,
      details: input.details ?? {},
    };

    const entryHash = computeEntryHash(prevHash, payload);

    await client.query(
      `INSERT INTO audit_logs
        (actor_user_id, actor_role, action_type, target_entity, target_id, ip_address, reason, details_json, prev_hash, entry_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        input.actorUserId,
        input.actorRole,
        input.actionType,
        input.targetEntity ?? null,
        input.targetId ?? null,
        input.ipAddress ?? null,
        input.reason ?? null,
        JSON.stringify(canonicalize(input.details ?? {})),
        prevHash,
        entryHash,
      ]
    );
    return entryHash;
  };

  return existingClient ? runner(existingClient) : withTransaction(runner);
}

export async function verifyAuditHashChain(client: PoolClient): Promise<{ valid: boolean; totalChecked: number; brokenAtId?: number }> {
  const { rows } = await client.query('SELECT * FROM audit_logs ORDER BY id ASC');
  let expectedPrev = 'GENESIS_00000000000000000000000000000000';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, totalChecked: rows.length, brokenAtId: Number(row.id) };
    }
    const payload = {
      actorUserId: row.actor_user_id,
      actorRole: row.actor_role,
      actionType: row.action_type,
      targetEntity: row.target_entity,
      targetId: row.target_id,
      reason: row.reason,
      details: row.details_json ?? {},
    };
    const recomputed = computeEntryHash(row.prev_hash, payload);
    if (recomputed !== row.entry_hash) {
      return { valid: false, totalChecked: rows.length, brokenAtId: Number(row.id) };
    }
    expectedPrev = row.entry_hash;
  }
  return { valid: true, totalChecked: rows.length };
}
