import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { Router } from 'express';
import { pool } from '../db/pool';
import { env } from '../config/env';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireApiOnboarding } from '../middleware/rbacMiddleware';
import { getPublicEventSnapshot } from '../services/shared/stateMachineService';

export const mediaRouter = Router();

interface CachedAssetMeta {
  storage_rel_path: string;
  mime_type: string;
  sha256_hex: string;
  file_size_bytes: number;
  is_r3_secret: boolean;
  is_r3_comp: boolean;
  r5_gate_number: number | null;
  r1_owner_team_id: string | null;
  expiresAtMs: number;
}

const MAX_META_CACHE = 400;
const MAX_MEM_BYTES = 1536 * 1024;
const MAX_MEM_ITEMS = 80;
const assetMetaCache = new Map<string, CachedAssetMeta>();
const assetBufferCache = new Map<string, { buf: Buffer; expiresAtMs: number }>();
const inFlightMeta = new Map<string, Promise<CachedAssetMeta | null>>();
const inFlightBuffers = new Map<string, Promise<Buffer>>();

export function clearMediaCache() {
  assetMetaCache.clear();
  assetBufferCache.clear();
}

async function loadAssetMeta(assetId: string): Promise<CachedAssetMeta | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) {
    return null;
  }
  const now = Date.now();
  const cached = assetMetaCache.get(assetId);
  if (cached && now < cached.expiresAtMs) return cached;

  const existing = inFlightMeta.get(assetId);
  if (existing) return existing;

  const promise = (async () => {
    const { rows } = await pool.query(
      `SELECT a.storage_rel_path, a.mime_type, a.sha256_hex, a.file_size_bytes,
              EXISTS(SELECT 1 FROM r3_answer_keys k WHERE k.original_ref_asset_id = a.id OR k.highlight_overlay_id = a.id) AS is_r3_secret,
              EXISTS(SELECT 1 FROM r3_images i WHERE i.competition_asset_id = a.id) AS is_r3_comp,
              (SELECT q.gate_number FROM r5_questions q WHERE q.media_asset_id = a.id LIMIT 1) AS r5_gate_number,
              COALESCE(
                (SELECT g.team_id FROM r1_generations g WHERE g.full_asset_id = a.id OR g.thumbnail_asset_id = a.id LIMIT 1),
                (SELECT s.team_id FROM r1_submissions s WHERE s.final_asset_id = a.id LIMIT 1)
              ) AS r1_owner_team_id
         FROM uploaded_assets a
        WHERE a.id = $1`,
      [assetId]
    );
    if (rows.length === 0) return null;

    const meta: CachedAssetMeta = {
      storage_rel_path: rows[0].storage_rel_path,
      mime_type: rows[0].mime_type,
      sha256_hex: rows[0].sha256_hex,
      file_size_bytes: Number(rows[0].file_size_bytes ?? 0),
      is_r3_secret: Boolean(rows[0].is_r3_secret),
      is_r3_comp: Boolean(rows[0].is_r3_comp),
      r5_gate_number: rows[0].r5_gate_number ?? null,
      r1_owner_team_id: rows[0].r1_owner_team_id ?? null,
      expiresAtMs: Date.now() + 30_000,
    };
    if (assetMetaCache.size >= MAX_META_CACHE) {
      const oldest = assetMetaCache.keys().next().value;
      if (oldest) assetMetaCache.delete(oldest);
    }
    assetMetaCache.set(assetId, meta);
    return meta;
  })().finally(() => {
    inFlightMeta.delete(assetId);
  });

  inFlightMeta.set(assetId, promise);
  return promise;
}

async function streamAssetFile(meta: CachedAssetMeta, req: any, res: any, cacheControl: string) {
  const absPath = path.resolve(env.UPLOAD_ROOT, meta.storage_rel_path);
  const rootAbs = path.resolve(env.UPLOAD_ROOT);
  if (!absPath.startsWith(rootAbs) || !fs.existsSync(absPath)) {
    return res.status(404).json({ error: 'FILE_MISSING' });
  }

  const etag = `"${meta.sha256_hex}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Content-Type', meta.mime_type);
  res.setHeader('Cache-Control', cacheControl);

  if (req.headers['if-none-match'] === etag) {
    return res.status(304).end();
  }

  if (meta.file_size_bytes > 0 && meta.file_size_bytes <= MAX_MEM_BYTES) {
    const now = Date.now();
    const cachedBuf = assetBufferCache.get(absPath);
    if (cachedBuf && now < cachedBuf.expiresAtMs) {
      return res.send(cachedBuf.buf);
    }
    let promise = inFlightBuffers.get(absPath);
    if (!promise) {
      promise = fsp.readFile(absPath)
        .then((buf) => {
          if (assetBufferCache.size >= MAX_MEM_ITEMS) {
            const oldest = assetBufferCache.keys().next().value;
            if (oldest) assetBufferCache.delete(oldest);
          }
          assetBufferCache.set(absPath, { buf, expiresAtMs: Date.now() + 15_000 });
          return buf;
        })
        .finally(() => {
          inFlightBuffers.delete(absPath);
        });
      inFlightBuffers.set(absPath, promise);
    }
    const buf = await promise;
    return res.send(buf);
  }

  return fs.createReadStream(absPath).pipe(res);
}

/**
 * Phase-locked public projector media endpoint (/display).
 */
mediaRouter.get('/display/:assetId', async (req, res, next) => {
  try {
    const assetId = String(req.params.assetId);
    const snapshot = await getPublicEventSnapshot();
    const state = snapshot.event;
    const r1 = snapshot.rounds.find((r: any) => r.id === 1);
    const r3 = snapshot.rounds.find((r: any) => r.id === 3);

    const activeSlotRef = snapshot.round1Schedule?.activeReferenceAssetId;
    const isSlotRefAsset =
      Array.isArray(snapshot.round1Slots) &&
      snapshot.round1Slots.some((s: any) => s.reference_asset_id === assetId);
    const r1RefWindowOpen =
      ['OBSERVATION', 'REVEAL', 'FINALIZED'].includes(r1?.status) ||
      Boolean(snapshot.round1Schedule?.isReferenceVisibleNow);
    const isAllowedR1Ref =
      r1RefWindowOpen &&
      (r1?.reference_asset_id === assetId ||
        activeSlotRef === assetId ||
        (['REVEAL', 'FINALIZED'].includes(r1?.status) && isSlotRefAsset)) &&
      (['R1_REFERENCE_15S', 'R1_GENERATED_GALLERY'].includes(state?.projector_scene) ||
        ['OBSERVATION', 'REVEAL', 'FINALIZED'].includes(r1?.status) ||
        (r1?.status === 'ACTIVE' && Boolean(snapshot.round1Schedule?.isReferenceVisibleNow)));

    let isAllowedR3Reveal = false;
    if (
      state?.projector_scene === 'R3_EVIDENCE_REVEAL' &&
      ['SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL', 'FINALIZED'].includes(r3?.status)
    ) {
      const r3Match = await pool.query(
        `SELECT 1 FROM r3_images i
           LEFT JOIN r3_answer_keys k ON k.image_id = i.id
          WHERE i.competition_asset_id = $1 OR k.original_ref_asset_id = $1 OR k.highlight_overlay_id = $1
          LIMIT 1`,
        [assetId]
      );
      isAllowedR3Reveal = r3Match.rows.length > 0;
    }

    let isAllowedR4Portrait = false;
    if (state?.projector_scene === 'R4_VILLAIN_REVEAL') {
      const r4Match = await pool.query(
        `SELECT 1 FROM r4_pitches WHERE portrait_asset_id = $1 AND admin_approved = TRUE LIMIT 1`,
        [assetId]
      );
      if (r4Match.rows.length > 0) {
        isAllowedR4Portrait = true;
      } else {
        const r4AssignMatch = await pool
          .query(
            `SELECT 1
               FROM r4_team_villain_assignments asn
               JOIN r4_villain_portraits p ON p.id = asn.portrait_id
              WHERE p.asset_id = $1 AND asn.is_revealed = TRUE
              LIMIT 1`,
            [assetId]
          )
          .catch(() => ({ rows: [] as any[] }));
        isAllowedR4Portrait = r4AssignMatch.rows.length > 0;
      }
    }

    if (!isAllowedR1Ref && !isAllowedR3Reveal && !isAllowedR4Portrait) {
      return res.status(403).json({ error: 'DISPLAY_MEDIA_LOCKED' });
    }

    const meta = await loadAssetMeta(assetId);
    if (!meta) return res.status(404).json({ error: 'ASSET_NOT_FOUND' });
    return await streamAssetFile(meta, req, res, 'no-store');
  } catch (err) {
    next(err);
  }
});

/**
 * Serves protected PRIVATE assets to authenticated users after role & phase verification.
 */
mediaRouter.get('/private/:assetId', authMiddleware, requireApiOnboarding(), async (req, res, next) => {
  try {
    const assetId = String(req.params.assetId || '');
    const meta = await loadAssetMeta(assetId);
    if (!meta) {
      return res.status(404).json({ error: 'ASSET_NOT_FOUND' });
    }

    // Never leak unrevealed Round 4 villain portraits to participants or judges
    if (req.auth!.role === 'TEAM' || req.auth!.role === 'JUDGE') {
      const portraitCheck = await pool
        .query(
          `SELECT p.id,
                  EXISTS (
                    SELECT 1 FROM r4_team_villain_assignments asn
                     WHERE asn.portrait_id = p.id AND asn.is_revealed = TRUE
                  ) AS revealed
             FROM r4_villain_portraits p
            WHERE p.asset_id = $1
            LIMIT 1`,
          [assetId]
        )
        .catch(() => ({ rows: [] as any[] }));
      if (portraitCheck.rows.length > 0 && !portraitCheck.rows[0].revealed) {
        return res.status(403).json({ error: 'VILLAIN_PORTRAIT_LOCKED' });
      }
    }

    if (req.auth!.role === 'TEAM') {
      if (meta.r1_owner_team_id && meta.r1_owner_team_id !== req.auth!.teamId) {
        return res.status(403).json({
          error: 'ASSET_TEAM_ISOLATED',
          message: 'Access denied: Round 1 generated media belongs strictly to the creating squad.',
        });
      }
      const snapshot = await getPublicEventSnapshot();
      const state = snapshot.event;
      const r1 = snapshot.rounds.find((r: any) => r.id === 1);
      const r3 = snapshot.rounds.find((r: any) => r.id === 3);

      // Block R1 reference image(s) from TEAM accounts directly while active (shown on projector /display)
      const isSlotRefAsset =
        Array.isArray(snapshot.round1Slots) &&
        snapshot.round1Slots.some((s: any) => s.reference_asset_id === assetId);
      if ((r1?.reference_asset_id === assetId || isSlotRefAsset) && !['REVEAL', 'FINALIZED'].includes(r1?.status)) {
        return res.status(403).json({ error: 'PROJECTOR_ONLY_ASSET' });
      }

      // Block R3 answer-key overlays/originals from teams unless Round 3 is in REVEAL/FINALIZED
      if (meta.is_r3_secret && !['REVEAL', 'FINALIZED'].includes(r3?.status)) {
        return res.status(403).json({ error: 'ASSET_LOCKED' });
      }

      // Block R3 competition images until Round 3 is ACTIVE+
      if (
        meta.is_r3_comp &&
        state?.active_round_number !== 3 &&
        !['RESULTS', 'ELIMINATION', 'COMPLETED'].includes(state?.global_status) &&
        !['ACTIVE', 'SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL', 'FINALIZED'].includes(r3?.status)
      ) {
        return res.status(403).json({ error: 'ROUND_NOT_ACTIVE' });
      }

      // Block R5 gate media unless team is FINALIST and that gate is UNLOCKED/SOLVED
      if (meta.r5_gate_number && req.auth!.teamId) {
        const prog = await pool.query(
          `SELECT status FROM r5_team_progress WHERE team_id = $1 AND gate_number = $2`,
          [req.auth!.teamId, meta.r5_gate_number]
        );
        if (!['UNLOCKED', 'SOLVED'].includes(prog.rows[0]?.status)) {
          return res.status(403).json({ error: 'GATE_LOCKED' });
        }
      }
    }

    return await streamAssetFile(meta, req, res, 'private, max-age=300');
  } catch (err) {
    next(err);
  }
});
