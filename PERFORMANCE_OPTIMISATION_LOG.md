# PERFORMANCE OPTIMISATION LOG — OPERATION DOOMSDAY

Every optimisation below was driven by empirical measurements from the `plan300` load test baseline and verified against full regression tests (`npm run build && npm test`) and live browser rehearsal (`rehearsalE2E.ts --pass=3`) with **zero alteration to event rules, scoring, or validation semantics**.

---

## OPT-01 — Eliminated Critical Round 5 DB Deadlock (`40P01`) & Checkpoint Survival Bug
- **Files:** `backend/src/services/round5Service.ts` (`evaluateRound5Submission`, `activateRound5TacticalProtocol`)
- **Problem Discovered Under Load:**
  1. Concurrent Round 5 Gate 1 solves caused **100% failure (`40P01 deadlock detected`, 8s statement timeouts, and 45-connection pool exhaustion)** because each transaction locked its own `r5_tactical_state` row (`FOR UPDATE`), then executed bulk `INSERT INTO r5_tactical_state ... SELECT DISTINCT` and `UPDATE r5_tactical_state WHERE team_id <> $1` in arbitrary row order (ABBA deadlock), plus a `for` loop of sequential `UPDATE teams` queries on checkpoint lockouts.
  2. In `evaluateRound5Submission`, checkpoint straggler lockout `WHERE gate_number >= $1 AND status IN ('LOCKED','UNLOCKED')` erroneously locked out **already-advancing survivors'** Gates 3–5 at Gate 2 (`survivors_after_gate = 3`), preventing anyone from ever reaching Gate 5.
- **Fix Applied:**
  - Enforced a strict total lock ordering across all Round 5 transactions: `[pg_advisory_xact_lock(555001) on checkpoint/G5 gates only] -> r5_team_progress -> [pg_advisory_xact_lock(555002) for multi-row tactical updates] -> r5_tactical_state (ORDER BY team_id ASC) -> r5_gates -> event_state`.
  - Moved trailing `+15 EN` catch-up grant (`grantCatchupEnergy`) to a post-commit helper using `WHERE energy < 200` (skipping ~98% of row updates once squads cap at 200 EN).
  - Restricted checkpoint lockout subquery to `AND team_id IN (SELECT team_id FROM r5_team_progress WHERE gate_number = $1 AND status IN ('LOCKED','UNLOCKED'))` and converted per-team elimination loop into a single `WHERE id = ANY($1::uuid[])`.
  - Coalesced rapid non-champion/non-lockout `R5_PROGRESS_UPDATE` SSE/snapshot invalidations over a 40 ms micro-window (immediate flush preserved for `isChampion` and `lockedOutTeams`).
- **Impact at 300 VUs:** `r5_gate1_submit` dropped from **99.7% failure (`P95 = 15,000.6 ms`)** to **0.00% failure (`P95 = 811.2 ms`)**; `r5_gates_read` dropped from **10,497.3 ms (25 errors)** to **736.8 ms (0 errors)**; `r5ChampionsCount` became reliably **`1`**.

---

## OPT-02 — Promise Coalescing on Public Event Snapshot (`getPublicEventSnapshot`)
- **Files:** `backend/src/services/shared/stateMachineService.ts`, `backend/src/routes/adminRoutes.ts`
- **Problem:** When the 1-second snapshot cache expired or was invalidated, up to 300–1,200 concurrent callers (`/event/state` and `/media/private/:assetId`) stampeded Postgres simultaneously with 4 sequential queries each.
- **Fix:** Added `inFlightSnapshot` promise coalescing with a generation counter (`snapshotGeneration`) so mid-flight invalidations cannot populate stale cache data, parallelized the 4 snapshot queries via `Promise.all`, and ensured CMS write routes (`POST /round3/dossiers`, `/round3/images`, `/round5/questions`) call `invalidateSnapshotCache()`.
- **Impact at 300 VUs:** `dashboard_state P95` dropped from **130.2 ms** to **74.0 ms**.

---

## OPT-03 — Auth Session In-Flight Coalescing & TTL Tuning
- **Files:** `backend/src/middleware/authMiddleware.ts`
- **Problem:** Concurrent requests from the same authenticated team (such as loading 4 Round 3 images concurrently) duplicated identical 4-table session validation SQL joins before `sessionCache` warmed.
- **Fix:** Added `inFlightSessions` per `tokenHash` with `sessionCacheGeneration` invalidation safety, and extended short-lived `sessionCache` TTL from `1500 ms` to `4000 ms` (still respecting `sessionExpMs` and immediate `clearSessionCache()` on logout/epoch bump/state changes).

---

## OPT-04 — Eliminated TCP Listen Queue SYN Drops (1,000 ms Tail Latency Spike)
- **Files:** `backend/src/index.ts`, `scripts/loadServerRunner.ts`
- **Problem:** Node `http.Server.listen()` defaulted to a `511` SYN backlog while OS `somaxconn = 4096`. Under a 1,200-connection burst (`300 VUs x 4` Round 3 images), ~10% of sockets experienced a Linux 1-second TCP SYN RTO retransmit (`r3_image_fetch P95 = 1,088.6 ms` at 300 VUs, `1,126.4 ms` on burst).
- **Fix:** Explicitly passed listen backlog `2048` to `app.listen(...)` in production entry (`backend/src/index.ts`) and staging load runner (`scripts/loadServerRunner.ts`).
- **Impact at 300 VUs:** `r3_image_fetch P95` dropped from **1,088.6 ms** to **372.2 ms** (**2.9x faster**); `r5_gate1_image P95` dropped from **10,031.5 ms** to **232.5 ms**.

---

## OPT-05 — Round 1 `O(1)` Judge Score Sync
- **Files:** `backend/src/services/round1Service.ts`
- **Problem:** `submitRound1JudgeScore` called full-table `aggregateRound1Scores()`, executing sequential SQL loops across all locked Round 1 submissions (`O(N)` — up to ~900 queries per judge rubric save).
- **Fix:** Replaced inline call with a serialized per-submission helper `syncSubmissionRound1Score(submissionId, actorUserId)` updating only the scored submission's `score_entries` and `round_participation` metrics in `O(1)` (~3 queries), leaving `aggregateRound1Scores()` intact for batch admin aggregation.

---

## OPT-06 — Round 3 & Round 5 Read-Only CMS Catalog Caches
- **Files:** `backend/src/services/round3Service.ts`, `backend/src/services/round5Service.ts`
- **Problem:** Participant read endpoints re-queried static/admin-authored `r3_dossiers`/`r3_images` and `r5_gates`/`r5_questions`/`r5_doom_decrees` and re-ran `INSERT ... ON CONFLICT DO NOTHING` on every poll.
- **Fix:** Added 5-second coalesced catalog caches (`r3CatalogCache`, `r5CatalogCache` honoring decree `expires_at`), 1.5s coalesced `getCachedVaultStanding()`, and `ensuredTacticalTeams` guard — all hooked into `onSnapshotInvalidate` for instant consistency on CMS/state changes.
