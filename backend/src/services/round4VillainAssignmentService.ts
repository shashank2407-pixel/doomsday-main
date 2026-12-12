import crypto from 'crypto';
import { pool, withTransaction } from '../db/pool';
import { ingestSanitizedImage } from './shared/mediaService';
import { writeAuditLog } from './shared/auditService';
import { sseHub } from './shared/sseHubService';
import { getPublicEventSnapshot, invalidateSnapshotCache } from './shared/stateMachineService';

export interface MarvelVillainPreset {
  name: string;
  title: string;
}

/**
 * Curated canonical Marvel villains inspired by editorial rankings for Round 4 admin selection.
 */
export const MARVEL_VILLAINS_CATALOG: MarvelVillainPreset[] = [
  { name: 'Thanos', title: 'The Mad Titan' },
  { name: 'Doctor Doom', title: 'Sovereign of Latveria' },
  { name: 'Magneto', title: 'Master of Magnetism' },
  { name: 'Loki', title: 'God of Mischief' },
  { name: 'Killmonger', title: 'Challenger of Wakanda' },
  { name: 'Green Goblin', title: 'Osborn Chaos Heir' },
  { name: 'Doctor Octopus', title: 'Architect of Fusion' },
  { name: 'Hela', title: 'Goddess of Death' },
  { name: 'Ultron', title: 'Rogue Extinction AI' },
  { name: 'Kingpin', title: 'Shadow Boss of Hell’s Kitchen' },
  { name: 'Baron Zemo', title: 'Mastermind of Sokovia' },
  { name: 'Mysterio', title: 'Grand Illusionist' },
  { name: 'Scarlet Witch', title: 'Wielder of Chaos Magic' },
  { name: 'Wenwu', title: 'Lord of the Ten Rings' },
  { name: 'Gorr', title: 'The God Butcher' },
  { name: 'Kang the Conqueror', title: 'Warlord of the Multiverse' },
  { name: 'Ronan the Accuser', title: 'Kree Fanatic Enforcer' },
  { name: 'Red Skull', title: 'Hydra High Commander' },
  { name: 'Venom', title: 'Lethal Symbiote Apex' },
  { name: 'Ego', title: 'The Living Planet' },
  { name: 'Mystique', title: 'Shape-Shifting Infiltrator' },
  { name: 'Vulture', title: 'Winged Salvage Baron' },
  { name: 'Apocalypse', title: 'The First Mutant' },
  { name: 'Galactus', title: 'Devourer of Worlds' },
];

const MAX_PORTRAIT_BYTES = 5 * 1024 * 1024;
const ALLOWED_PORTRAIT_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

let r4VillainSchemaReady = false;

async function ensureR4VillainSchema(): Promise<void> {
  if (r4VillainSchemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS r4_villain_portraits (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slot_index INT NOT NULL,
      villain_name VARCHAR(100) NOT NULL,
      villain_title VARCHAR(160) NOT NULL DEFAULT '',
      asset_id UUID NOT NULL REFERENCES uploaded_assets(id) ON DELETE CASCADE,
      uploaded_by UUID REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS r4_team_villain_assignments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      team_id UUID NOT NULL UNIQUE REFERENCES teams(id) ON DELETE CASCADE,
      portrait_id UUID NOT NULL REFERENCES r4_villain_portraits(id) ON DELETE CASCADE,
      assigned_by UUID REFERENCES users(id),
      is_revealed BOOLEAN NOT NULL DEFAULT FALSE,
      revealed_at TIMESTAMPTZ,
      assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS r4_assignment_state (
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      assignments_finalized BOOLEAN NOT NULL DEFAULT FALSE,
      assignments_revealed BOOLEAN NOT NULL DEFAULT FALSE,
      allow_duplicates BOOLEAN NOT NULL DEFAULT FALSE,
      expected_team_count INT,
      finalized_by UUID REFERENCES users(id),
      finalized_at TIMESTAMPTZ,
      revealed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`INSERT INTO r4_assignment_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  r4VillainSchemaReady = true;
}

export async function getRound4VillainAdminOverview() {
  await ensureR4VillainSchema();

  const [activeTeamsRes, totalTeamsRes, portraitsRes, assignmentsRes, stateRes] = await Promise.all([
    pool.query<{ id: string; team_code: string; team_name: string; status: string }>(
      `SELECT id, team_code, team_name, status FROM teams WHERE status = 'ACTIVE' ORDER BY team_code ASC`
    ),
    pool.query<{ total_count: number; multiverse_count: number }>(
      `SELECT COUNT(*)::int AS total_count,
              COUNT(*) FILTER (WHERE status = 'ELIMINATED_MULTIVERSE')::int AS multiverse_count
         FROM teams
        WHERE status <> 'DISQUALIFIED'`
    ),
    pool.query(
      `SELECT p.*, a.sha256_hex, a.file_size_bytes, a.mime_type
         FROM r4_villain_portraits p
         JOIN uploaded_assets a ON a.id = p.asset_id
        ORDER BY p.slot_index ASC, p.created_at ASC`
    ),
    pool.query(
      `SELECT asn.*, t.team_code, t.team_name, t.status AS team_status,
              p.villain_name, p.villain_title, p.asset_id, p.slot_index
         FROM r4_team_villain_assignments asn
         JOIN teams t ON t.id = asn.team_id
         JOIN r4_villain_portraits p ON p.id = asn.portrait_id
        ORDER BY t.team_code ASC`
    ),
    pool.query(`SELECT * FROM r4_assignment_state WHERE id = 1`),
  ]);

  const participatingTeams = activeTeamsRes.rows;
  const participatingTeamCount = participatingTeams.length;
  const activeTeamIds = new Set(participatingTeams.map((t) => t.id));
  const portraits = portraitsRes.rows;
  const assignments = assignmentsRes.rows;
  const state = stateRes.rows[0] ?? {
    assignments_finalized: false,
    assignments_revealed: false,
    allow_duplicates: false,
    expected_team_count: null,
  };

  const assignedTeamIds = new Set(assignments.map((a) => a.team_id));
  const missingTeamAssignments = participatingTeams.filter((t) => !assignedTeamIds.has(t.id));
  const orphanedAssignments = assignments.filter((a) => !activeTeamIds.has(a.team_id));
  const expectedMismatch =
    state.expected_team_count !== null &&
    state.expected_team_count !== undefined &&
    Number(state.expected_team_count) !== participatingTeamCount;
  const portraitCountMismatch = portraits.length !== participatingTeamCount;

  const hasDiscrepancy =
    (portraits.length > participatingTeamCount) ||
    orphanedAssignments.length > 0 ||
    (assignments.length > 0 && missingTeamAssignments.length > 0) ||
    ((portraits.length > 0 || assignments.length > 0) && expectedMismatch) ||
    (Boolean(state.assignments_finalized) && (portraitCountMismatch || expectedMismatch));

  const remainingToUpload = Math.max(0, participatingTeamCount - portraits.length);
  const canFinalize =
    participatingTeamCount > 0 &&
    portraits.length === participatingTeamCount &&
    orphanedAssignments.length === 0;

  return {
    participatingTeamCount,
    totalRegisteredTeams: Number(totalTeamsRes.rows[0]?.total_count ?? participatingTeamCount),
    multiverseSpectatorTeams: Number(totalTeamsRes.rows[0]?.multiverse_count ?? 0),
    participatingTeams,
    portraits: portraits.map((p) => ({
      id: p.id,
      slotIndex: Number(p.slot_index),
      villainName: p.villain_name,
      villainTitle: p.villain_title,
      assetId: p.asset_id,
      previewUrl: `/api/v1/media/private/${p.asset_id}`,
      byteSize: Number(p.file_size_bytes),
      mimeType: p.mime_type,
      createdAt: p.created_at,
    })),
    remainingToUpload,
    assignments: assignments.map((a) => ({
      id: a.id,
      teamId: a.team_id,
      teamCode: a.team_code,
      teamName: a.team_name,
      teamStatus: a.team_status,
      portraitId: a.portrait_id,
      slotIndex: Number(a.slot_index),
      villainName: a.villain_name,
      villainTitle: a.villain_title,
      assetId: a.asset_id,
      previewUrl: `/api/v1/media/private/${a.asset_id}`,
      isRevealed: Boolean(a.is_revealed),
      assignedAt: a.assigned_at,
    })),
    assignmentsFinalized: Boolean(state.assignments_finalized),
    assignmentsRevealed: Boolean(state.assignments_revealed),
    allowDuplicates: Boolean(state.allow_duplicates),
    expectedTeamCount: state.expected_team_count !== null && state.expected_team_count !== undefined
      ? Number(state.expected_team_count)
      : null,
    canFinalize,
    discrepancy: {
      hasDiscrepancy,
      expectedTeamCountChanged: expectedMismatch,
      portraitCountMismatch,
      excessPortraitsCount: Math.max(0, portraits.length - participatingTeamCount),
      missingAssignmentsCount: missingTeamAssignments.length,
      missingTeamCodes: missingTeamAssignments.map((t) => t.team_code),
      orphanedAssignmentsCount: orphanedAssignments.length,
      orphanedTeamCodes: orphanedAssignments.map((a) => a.team_code),
    },
    curatedPresets: MARVEL_VILLAINS_CATALOG,
  };
}

export async function uploadRound4VillainPortrait(params: {
  fileBuffer: Buffer;
  mimeType: string;
  villainName: string;
  villainTitle?: string;
  actorUserId: string;
  replacePortraitId?: string;
}) {
  await ensureR4VillainSchema();

  const cleanName = params.villainName.trim();
  if (cleanName.length < 2 || cleanName.length > 100) {
    throw Object.assign(new Error('Villain name must be between 2 and 100 characters.'), {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  }
  if (!ALLOWED_PORTRAIT_MIMES.has(params.mimeType.toLowerCase())) {
    throw Object.assign(new Error('Unsupported portrait format. Upload PNG, JPEG, or WEBP only.'), {
      statusCode: 415,
      code: 'INVALID_IMAGE_FORMAT',
    });
  }
  if (params.fileBuffer.byteLength === 0 || params.fileBuffer.byteLength > MAX_PORTRAIT_BYTES) {
    throw Object.assign(new Error('Portrait file must be between 1 byte and 5 MB.'), {
      statusCode: 413,
      code: 'INVALID_FILE_SIZE',
    });
  }

  // Sanitize & compute deterministic hash before transaction
  const asset = await ingestSanitizedImage({
    buffer: params.fileBuffer,
    originalMime: params.mimeType,
    assetType: 'PORTRAIT',
    visibility: 'PRIVATE',
    subfolder: 'r4-villains',
    uploadedBy: params.actorUserId,
  });

  const saved = await withTransaction(async (client) => {
    const state = (await client.query(`SELECT * FROM r4_assignment_state WHERE id = 1 FOR UPDATE`)).rows[0];
    if (state?.assignments_finalized) {
      throw Object.assign(
        new Error('Villain assignments are finalized. Reopen assignments before uploading or replacing portraits.'),
        { statusCode: 409, code: 'ASSIGNMENTS_FINALIZED' }
      );
    }

    const activeTeamsCountRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM teams WHERE status = 'ACTIVE'`
    );
    const activeCount = Number(activeTeamsCountRes.rows[0]?.cnt ?? 0);
    if (activeCount === 0) {
      throw Object.assign(new Error('No active teams are participating in Round 4 yet.'), {
        statusCode: 400,
        code: 'NO_PARTICIPATING_TEAMS',
      });
    }

    const existingPortraits = (
      await client.query(
        `SELECT p.*, a.sha256_hex
           FROM r4_villain_portraits p
           JOIN uploaded_assets a ON a.id = p.asset_id
          ORDER BY p.slot_index ASC FOR UPDATE`
      )
    ).rows;

    // Duplicate binary upload guard (ignores replacing the same slot with updated image or check others)
    const duplicate = existingPortraits.find(
      (ep) => ep.sha256_hex === asset.sha256_hex && ep.id !== params.replacePortraitId
    );
    if (duplicate) {
      throw Object.assign(
        new Error(`Duplicate portrait rejected: image matches existing villain "${duplicate.villain_name}".`),
        { statusCode: 409, code: 'DUPLICATE_PORTRAIT' }
      );
    }

    if (params.replacePortraitId) {
      const target = existingPortraits.find((ep) => ep.id === params.replacePortraitId);
      if (!target) {
        throw Object.assign(new Error('Target portrait to replace was not found.'), {
          statusCode: 404,
          code: 'PORTRAIT_NOT_FOUND',
        });
      }
      const upd = (
        await client.query(
          `UPDATE r4_villain_portraits
              SET villain_name = $1,
                  villain_title = $2,
                  asset_id = $3,
                  uploaded_by = $4,
                  updated_at = NOW()
            WHERE id = $5
            RETURNING *`,
          [cleanName, (params.villainTitle ?? '').trim(), asset.id, params.actorUserId, params.replacePortraitId]
        )
      ).rows[0];
      await client.query(
        `UPDATE r4_assignment_state SET expected_team_count = $1, updated_at = NOW() WHERE id = 1`,
        [activeCount]
      );
      await writeAuditLog(
        {
          actorUserId: params.actorUserId,
          actorRole: 'ADMIN',
          actionType: 'R4_VILLAIN_PORTRAIT_REPLACED',
          targetEntity: 'R4_VILLAIN_PORTRAIT',
          targetId: upd.id,
          details: { villainName: cleanName, assetId: asset.id },
        },
        client
      );
      return upd;
    }

    if (existingPortraits.length >= activeCount) {
      throw Object.assign(
        new Error(`Portrait limit reached (${existingPortraits.length}/${activeCount} participating teams). Replace an existing portrait instead.`),
        { statusCode: 409, code: 'PORTRAIT_LIMIT_REACHED' }
      );
    }

    const usedSlots = new Set(existingPortraits.map((p) => Number(p.slot_index)));
    let nextSlot = 1;
    while (usedSlots.has(nextSlot)) nextSlot += 1;

    const ins = (
      await client.query(
        `INSERT INTO r4_villain_portraits (slot_index, villain_name, villain_title, asset_id, uploaded_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [nextSlot, cleanName, (params.villainTitle ?? '').trim(), asset.id, params.actorUserId]
      )
    ).rows[0];

    await client.query(
      `UPDATE r4_assignment_state SET expected_team_count = $1, updated_at = NOW() WHERE id = 1`,
      [activeCount]
    );

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: 'ADMIN',
        actionType: 'R4_VILLAIN_PORTRAIT_UPLOADED',
        targetEntity: 'R4_VILLAIN_PORTRAIT',
        targetId: ins.id,
        details: { villainName: cleanName, slotIndex: nextSlot, activeTeamsCount: activeCount },
      },
      client
    );
    return ins;
  });

  invalidateSnapshotCache();
  return { portrait: saved, overview: await getRound4VillainAdminOverview() };
}

export async function deleteRound4VillainPortrait(portraitId: string, actorUserId: string) {
  await ensureR4VillainSchema();
  await withTransaction(async (client) => {
    const state = (await client.query(`SELECT * FROM r4_assignment_state WHERE id = 1 FOR UPDATE`)).rows[0];
    if (state?.assignments_finalized) {
      throw Object.assign(
        new Error('Reopen finalized assignments before deleting a portrait.'),
        { statusCode: 409, code: 'ASSIGNMENTS_FINALIZED' }
      );
    }
    const del = await client.query(`DELETE FROM r4_villain_portraits WHERE id = $1 RETURNING *`, [portraitId]);
    if (del.rows.length === 0) {
      throw Object.assign(new Error('Portrait not found.'), { statusCode: 404, code: 'PORTRAIT_NOT_FOUND' });
    }
    await writeAuditLog(
      {
        actorUserId,
        actorRole: 'ADMIN',
        actionType: 'R4_VILLAIN_PORTRAIT_DELETED',
        targetEntity: 'R4_VILLAIN_PORTRAIT',
        targetId: portraitId,
        details: { villainName: del.rows[0].villain_name },
      },
      client
    );
  });
  invalidateSnapshotCache();
  return getRound4VillainAdminOverview();
}

export async function assignRound4VillainsToTeams(params: {
  mode: 'RANDOM' | 'MANUAL';
  assignments?: Array<{ teamId: string; portraitId: string }>;
  allowDuplicates?: boolean;
  finalize?: boolean;
  actorUserId: string;
}) {
  await ensureR4VillainSchema();

  const overviewAfter = await withTransaction(async (client) => {
    const state = (await client.query(`SELECT * FROM r4_assignment_state WHERE id = 1 FOR UPDATE`)).rows[0];
    if (state?.assignments_finalized) {
      throw Object.assign(
        new Error('Villain assignments are already finalized. Reopen assignments if team membership changed.'),
        { statusCode: 409, code: 'ASSIGNMENTS_FINALIZED' }
      );
    }

    const activeTeams = (
      await client.query<{ id: string; team_code: string }>(
        `SELECT id, team_code FROM teams WHERE status = 'ACTIVE' ORDER BY team_code ASC`
      )
    ).rows;
    const portraits = (
      await client.query<{ id: string; villain_name: string }>(
        `SELECT id, villain_name FROM r4_villain_portraits ORDER BY slot_index ASC, created_at ASC`
      )
    ).rows;

    if (activeTeams.length === 0) {
      throw Object.assign(new Error('No participating Round 4 teams found.'), {
        statusCode: 400,
        code: 'NO_PARTICIPATING_TEAMS',
      });
    }

    const allowDuplicates = Boolean(params.allowDuplicates);
    if (!allowDuplicates && portraits.length < activeTeams.length) {
      throw Object.assign(
        new Error(`Upload all ${activeTeams.length} villain portraits before assigning (${portraits.length}/${activeTeams.length} uploaded).`),
        { statusCode: 400, code: 'PORTRAITS_INCOMPLETE' }
      );
    }
    if (portraits.length !== activeTeams.length && !allowDuplicates) {
      throw Object.assign(
        new Error(`Participating team count discrepancy (${activeTeams.length} active teams vs ${portraits.length} uploaded portraits). Reconcile portraits first.`),
        { statusCode: 409, code: 'TEAM_COUNT_DISCREPANCY' }
      );
    }

    const validTeamIds = new Set(activeTeams.map((t) => t.id));
    const validPortraitIds = new Set(portraits.map((p) => p.id));

    let pairs: Array<{ teamId: string; portraitId: string }> = [];
    if (params.mode === 'RANDOM') {
      const shuffledPortraits = [...portraits];
      for (let i = shuffledPortraits.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [shuffledPortraits[i], shuffledPortraits[j]] = [shuffledPortraits[j], shuffledPortraits[i]];
      }
      pairs = activeTeams.map((t, idx) => ({
        teamId: t.id,
        portraitId: shuffledPortraits[idx % shuffledPortraits.length].id,
      }));
    } else {
      const incoming = params.assignments ?? [];
      if (incoming.length !== activeTeams.length) {
        throw Object.assign(
          new Error(`Manual assignment must cover every participating team (${incoming.length}/${activeTeams.length}).`),
          { statusCode: 400, code: 'INCOMPLETE_ASSIGNMENTS' }
        );
      }
      const seenTeams = new Set<string>();
      const seenPortraits = new Set<string>();
      for (const pair of incoming) {
        if (!validTeamIds.has(pair.teamId)) {
          throw Object.assign(new Error(`Invalid or non-participating team in assignment: ${pair.teamId}`), {
            statusCode: 400,
            code: 'INVALID_TEAM_FOR_ROUND4',
          });
        }
        if (!validPortraitIds.has(pair.portraitId)) {
          throw Object.assign(new Error(`Unknown villain portrait ID: ${pair.portraitId}`), {
            statusCode: 400,
            code: 'INVALID_PORTRAIT',
          });
        }
        if (seenTeams.has(pair.teamId)) {
          throw Object.assign(new Error('Duplicate team entry in manual assignment list.'), {
            statusCode: 400,
            code: 'DUPLICATE_TEAM_ASSIGNMENT',
          });
        }
        if (!allowDuplicates && seenPortraits.has(pair.portraitId)) {
          throw Object.assign(
            new Error('Duplicate villain assignment blocked. Enable "Allow Duplicates" explicitly if you intend multiple teams to share one villain.'),
            { statusCode: 409, code: 'DUPLICATE_VILLAIN_FORBIDDEN' }
          );
        }
        seenTeams.add(pair.teamId);
        seenPortraits.add(pair.portraitId);
      }
      pairs = incoming;
    }

    await client.query(`DELETE FROM r4_team_villain_assignments`);
    for (const pair of pairs) {
      await client.query(
        `INSERT INTO r4_team_villain_assignments (team_id, portrait_id, assigned_by, is_revealed, revealed_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          pair.teamId,
          pair.portraitId,
          params.actorUserId,
          Boolean(state?.assignments_revealed),
          state?.assignments_revealed ? new Date() : null,
        ]
      );
    }

    const finalized = Boolean(params.finalize);
    await client.query(
      `UPDATE r4_assignment_state
          SET assignments_finalized = $1,
              allow_duplicates = $2,
              expected_team_count = $3,
              finalized_by = CASE WHEN $1 THEN $4::uuid ELSE finalized_by END,
              finalized_at = CASE WHEN $1 THEN COALESCE(finalized_at, NOW()) ELSE finalized_at END,
              updated_at = NOW()
        WHERE id = 1`,
      [finalized, allowDuplicates, activeTeams.length, params.actorUserId]
    );

    await writeAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: 'ADMIN',
        actionType: 'R4_VILLAINS_ASSIGNED',
        targetEntity: 'ROUND',
        targetId: '4',
        details: { mode: params.mode, count: pairs.length, allowDuplicates, finalized },
      },
      client
    );
  });

  void overviewAfter;
  invalidateSnapshotCache();
  return getRound4VillainAdminOverview();
}

export async function reopenRound4VillainAssignments(actorUserId: string) {
  await ensureR4VillainSchema();
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE r4_assignment_state
          SET assignments_finalized = FALSE,
              assignments_revealed = FALSE,
              updated_at = NOW()
        WHERE id = 1`
    );
    await client.query(`UPDATE r4_team_villain_assignments SET is_revealed = FALSE, revealed_at = NULL`);
    await writeAuditLog(
      {
        actorUserId,
        actorRole: 'ADMIN',
        actionType: 'R4_VILLAIN_ASSIGNMENTS_REOPENED',
        targetEntity: 'ROUND',
        targetId: '4',
      },
      client
    );
  });
  invalidateSnapshotCache();
  return getRound4VillainAdminOverview();
}

export async function revealRound4Villains(actorUserId: string) {
  await ensureR4VillainSchema();
  await withTransaction(async (client) => {
    const state = (await client.query(`SELECT * FROM r4_assignment_state WHERE id = 1 FOR UPDATE`)).rows[0];
    const activeTeamsRes = await client.query<{ id: string; team_code: string }>(
      `SELECT id, team_code FROM teams WHERE status = 'ACTIVE' ORDER BY team_code ASC`
    );
    const activeTeams = activeTeamsRes.rows;
    const assignments = (await client.query(`SELECT * FROM r4_team_villain_assignments`)).rows;

    const assignedSet = new Set(assignments.map((a) => a.team_id));
    const missing = activeTeams.filter((t) => !assignedSet.has(t.id));
    if (activeTeams.length === 0 || missing.length > 0 || assignments.length !== activeTeams.length) {
      throw Object.assign(
        new Error(`Resolve villain assignment discrepancy before revealing (${missing.length} active team(s) unassigned or team count changed).`),
        { statusCode: 409, code: 'TEAM_COUNT_DISCREPANCY' }
      );
    }
    if (!state?.assignments_finalized) {
      throw Object.assign(
        new Error('Finalize team-to-villain assignments before revealing them to participants and the live display.'),
        { statusCode: 409, code: 'ASSIGNMENTS_NOT_FINALIZED' }
      );
    }

    await client.query(
      `UPDATE r4_assignment_state
          SET assignments_revealed = TRUE,
              revealed_at = COALESCE(revealed_at, NOW()),
              updated_at = NOW()
        WHERE id = 1`
    );
    await client.query(
      `UPDATE r4_team_villain_assignments
          SET is_revealed = TRUE,
              revealed_at = COALESCE(revealed_at, NOW())`
    );
    await client.query(
      `UPDATE event_state
          SET projector_scene = 'R4_VILLAIN_REVEAL',
              version = version + 1,
              updated_at = NOW()
        WHERE id = 1`
    );

    await writeAuditLog(
      {
        actorUserId,
        actorRole: 'ADMIN',
        actionType: 'R4_VILLAINS_REVEALED',
        targetEntity: 'ROUND',
        targetId: '4',
        details: { teamCount: activeTeams.length },
      },
      client
    );
  });

  invalidateSnapshotCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState({ type: 'R4_VILLAINS_REVEALED', snapshot });
  return getRound4VillainAdminOverview();
}

export async function getRound4RevealedAssignmentsForConsumer(teamId?: string | null) {
  await ensureR4VillainSchema();
  const state = (await pool.query(`SELECT assignments_revealed FROM r4_assignment_state WHERE id = 1`)).rows[0];
  if (!state?.assignments_revealed) {
    return {
      villainAssignmentsRevealed: false,
      myAssignedVillain: null,
      assignedVillains: [] as any[],
    };
  }

  const { rows } = await pool.query(
    `SELECT asn.team_id, t.team_code, t.team_name,
            p.villain_name, p.villain_title, p.asset_id, p.slot_index, asn.revealed_at
       FROM r4_team_villain_assignments asn
       JOIN teams t ON t.id = asn.team_id
       JOIN r4_villain_portraits p ON p.id = asn.portrait_id
      WHERE asn.is_revealed = TRUE AND t.status IN ('ACTIVE', 'FINALIST', 'CHAMPION')
      ORDER BY t.team_code ASC`
  );

  const mapped = rows.map((r) => ({
    teamId: r.team_id,
    teamCode: r.team_code,
    teamName: r.team_name,
    villainName: r.villain_name,
    villainTitle: r.villain_title,
    portraitAssetId: r.asset_id,
    slotIndex: Number(r.slot_index),
    revealedAt: r.revealed_at,
  }));

  return {
    villainAssignmentsRevealed: true,
    myAssignedVillain: teamId ? mapped.find((m) => m.teamId === teamId) ?? null : null,
    assignedVillains: mapped,
  };
}
