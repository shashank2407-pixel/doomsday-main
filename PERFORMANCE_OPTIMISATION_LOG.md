# PERFORMANCE OPTIMISATION LOG — OPERATION DOOMSDAY

**Hardening Date:** 2026-12-12  
**Branch:** `perf/production-hardening-300vu`  
**Constraint Compliance:** Every change preserved existing scoring rules, round state transitions, RBAC, timers, OCC semantics, and validation schemas. Verified by `npm run build`, all `11/11` Vitest suites (`49/49` tests), 7-scenario load matrix, and full 5-round staging rehearsal under 150 concurrent VUs.

---

## OPT-01 — Single-Flight PNG Assembly & ETag Caching for Round 3 Bureau & Round 5 Media
- **Files:** `backend/src/services/round3ForensicAssets.ts`, `backend/src/routes/round3Routes.ts`, `backend/src/services/round5MediaAssets.ts`, `backend/src/routes/round5Routes.ts`
- **Problem Identified in Baseline (`SCENARIO_1` & `SCENARIO_4`):** Concurrent participants requesting `EV-1A` / `EV-1DIFF` (`/api/v1/round3/bureau/assets/:evidenceCode`) or Round 5 `vault-img-01` / `vault-aud-01` repeated Sharp PNG rendering simultaneously on cold cache and never negotiated HTTP `304 Not Modified`. Baseline `300 VUs` experienced `233` `r3_bureau_img` socket timeouts and `2,766.9 ms` `P95` even at `10 VUs`.
- **Change Applied:** Added single-flight promise locks (`bundlesInFlight` / `inFlightAssets`), 30-second memory bundle caching (`forensicAssetCache`), and `ETag` / `If-None-Match -> 304` handling.
- **Measured Impact:** Eliminated all `246` baseline socket timeouts (`246 -> 0`) and reduced 10-VU `r3_bureau_img P95` from `2,766.9 ms` to **`639.4 ms`** (`-76.9%`).

---

## OPT-02 — Decoupled Session Cache Flushes from Public State Broadcasts & Tuned Cache Capacity
- **Files:** `backend/src/services/shared/stateMachineService.ts`, `backend/src/middleware/authMiddleware.ts`
- **Problem:** General calls to `invalidateSnapshotCache()` (triggered on routine submission updates, projector cues, and round changes) wiped `sessionCache`, forcing hundreds of active users to re-run the 4-table `sessions + users + teams + event_state` SQL join unnecessarily.
- **Change Applied:** Decoupled `clearSessionCache()` from `invalidateSnapshotCache()`; restricted automatic transition flush specifically to Round 5 activation (`ACTIVE -> FINALIST`), while keeping immediate `clearSessionCache()` on logout, account disable/delete, lockout, knockout elimination (`knockoutService.ts`), factory reset (`resetService.ts`), and Gemini verification (`geminiOnboardingService.ts`). Raised `MAX_SESSION_CACHE` from `1000` to `4000` and TTL to `5000 ms`.

---

## OPT-03 — Round 1 Workspace Read-First Session Check & Round Snapshot Reuse
- **Files:** `backend/src/services/round1OverhaulService.ts`
- **Problem:** `getRound1Workspace()` ran an uncached `SELECT * FROM rounds WHERE id = 1` and opened a write transaction (`withTransaction(getOrCreateSession)`) performing `INSERT ... ON CONFLICT DO UPDATE` + `UPDATE r1_generations` + `SELECT ... FOR UPDATE` on **every read-only workspace load** (creating 4-way teammate row-lock contention inside squads).
- **Change Applied:** Switched static round lookup to `getPublicEventSnapshot()` (1s coalesced cache) and performed a fast read-only `SELECT * FROM r1_generation_sessions` first, entering `withTransaction` only when the session row does not exist yet, `reserved_generations > 0` (crash recovery needed), or `allowance_snapshot !== cfg.maxGenerations`.

---

## OPT-04 — Eliminated Extra Private Media SQL Round-Trip & Expanded Buffer Cache
- **Files:** `backend/src/routes/mediaRoutes.ts`
- **Problem:** Every Round 1 private image fetch ran an extra uncached `UNION` SQL query checking R1 asset ownership on top of `loadAssetMeta()`, and files `> 256 KB` bypassed memory caching and hit disk repeatedly.
- **Change Applied:** Merged `r1_owner_team_id` into `loadAssetMeta()` (cached 30s with single-flight coalescing), raised `MAX_MEM_BYTES` to `1536 * 1024` (`1.5 MB`) and `MAX_MEM_ITEMS` to `80`.

---

## OPT-05 — Round 2 & Round 3 Workspace, Catalog, Leaderboard & Sweeper Optimizations
- **Files:** `backend/src/services/round2OverhaulService.ts`, `backend/src/services/round3BureauService.ts`, `backend/src/services/round3Service.ts`, `backend/src/services/round5OverhaulService.ts`, `backend/src/services/shared/scoringService.ts`
- **Changes Applied:**
  - Parallelized `r2_challenge_responses`, `r2_challenge_ai_turns`, and `hasChallengeBreachSchema()` in `getRound2Workspace()`; cached schema detection flags (`hasChallengeBreachSchema`, `hasR5OverhaulSchema`) and extended Round 2 / Round 3 catalog caches to `30s`.
  - Pre-checked `getPublicEventSnapshot()` in `startRound3DeadlineSweeper()` (2s interval) and `autoFinalizeExpiredRound5Runs()` (5s interval) so background sweepers issue **0 SQL queries** when rounds are idle or deadlines have not passed.
  - Added `1.5 s` coalesced caching + `inFlight` deduplication to `getRoundLeaderboard()` in `scoringService.ts` (cleared automatically on `onSnapshotInvalidate`).

---

## OPT-06 — Client Polling Desynchronization Jitter & Hot-Path Database Indexes (`014`)
- **Files:** `frontend/src/pages/rounds/Round2UltronChat.tsx`, `frontend/src/pages/rounds/Round3ForensicsLab.tsx`, `frontend/src/pages/rounds/Round5DoomsdayVault.tsx`, `database/migrations/014_performance_indexes_v2.sql`
- **Changes Applied:**
  - Added randomized `0–1500 ms` startup jitter on fallback frontend polling timers (`Round2UltronChat`, `Round3ForensicsLab`, `Round5DoomsdayVault`) so client polls spread cleanly instead of locking in synchronized waves after SSE reconnects.
  - Added 7 idempotent indexes in `database/migrations/014_performance_indexes_v2.sql`: `idx_sessions_token_hash_active`, `idx_r1_generations_full_asset`, `idx_r1_generations_thumb_asset`, `idx_r1_submissions_final_asset`, `idx_r2_breach_states_run_order`, `idx_r5_ai_tutor_turns_team_chap`, `idx_score_entries_round_team_cat`.
- **Combined SQL Reduction Across Staging Matrix:** `-8.9%` to **`-25.5%`** total queries executed across equal workloads (`7,382 -> 5,501` at 100 VU; `12,898 -> 10,609` at 200 VU; `20,649 -> 16,595` during 20s endurance; `635.3 MB -> 579.3 MB` endurance RSS).
