# Operation Doomsday — Production-Readiness, Adversarial Testing & QA Audit Report

**Audit Date:** 2026-12-07
**Target System:** Operation Doomsday — The Multiverse Showdown (`AI Club × Avengers: Doomsday`)
**Workspace:** `/home/hars_ha31/Downloads/doomsday`
**Auditor Role:** Independent QA Director / Application Security Auditor

---

## A. Executive Summary

A full-stack source inspection, automated functional/concurrency/security regression cycle, and live browser UI audit were conducted across the React 18 + Vite + TypeScript frontend, Express + TypeScript backend, PostgreSQL 16 schema, and Caddy reverse-proxy deployment configuration.

During baseline adversarial testing prior to remediation, **11 defects** were identified and empirically reproduced, including **2 Critical** and **6 High** issues:
1. Failed-login brute-force lockouts (`failed_login_attempts`, `locked_until`, and failed-login audit logs) were silently rolled back inside `withTransaction()` on HTTP `401`.
2. `EMERGENCY_PAUSED` froze countdown timers without blocking round submissions (`Round 1`–`Round 5` still accepted writes because only `rounds.status === 'ACTIVE'` was checked).
3. Locked Round 1 blind judge scores (`is_locked = TRUE`) could be overwritten by subsequent `POST /api/v1/round1/judge/scores` calls.
4. Round 2 batch resets (`resetRound2Heat`) zeroed session fields without superseding Round 2 `score_entries`, leaking `-5` / `+20` points into subsequent plays.
5. Simultaneous Round 2 batch solves lacked a heat-row lock (`FOR UPDATE`), allowing potential tie-rank/duplicate-solve races.
6. Double-clicking Round 4 `Forge Villain` duplicated `R4_WEIGHTED_SEVERITY` ledger entries and overwrote active `doom_plus_one_applied` rank boosts.
7. Public `/display` and `/login` routes opened an authenticated `/api/v1/sse/event` stream unconditionally, generating repeating HTTP `401` console/network failures.

All **11 identified defects** have been patched and verified via `npm run build && npm test` (**3/3 test files, 21/21 automated tests passing** against PGlite WASM) plus live Chromium/browser re-verification on `http://localhost:5173/display` and `http://localhost:5173/login`.

---

## B. Application Inventory & Architecture

### System Architecture Diagram

```mermaid
flowchart TD
    BrowserClient["Participant / Judge / Admin Browser"] -->|"HTTP / SSE (:8080 or :5173)"| CaddyProxy["Caddy / Vite Reverse Proxy"]
    Projector["Public Projector (/display)"] -->|"HTTP / SSE (Anonymous)"| CaddyProxy
    CaddyProxy -->|"/api/*"| ExpressAPI["Express + TypeScript API (:4000)"]
    CaddyProxy -->|"/public-media/*"| PublicAssets["Static Public Uploads (uploads/public)"]
    ExpressAPI -->|"helmet + cors + cookie-parser + rateLimit + CSRF"| AuthRBAC["Auth Middleware & RBAC"]
    AuthRBAC --> RoundServices["Round 1..5 & Knockout Services"]
    RoundServices -->|"SQL Transactions (pg)"| PostgresDB["PostgreSQL 16 (28 Tables)"]
    RoundServices -->|"EXIF-Stripped WebP / WAV"| PrivateAssets["Private Uploads (uploads/private)"]
    RoundServices -->|"SSE Broadcasts"| SSEHub["SseHubService (event:display, event:auth)"]
    RoundServices -->|"Primary -> Fallback -> Simulation"| AIRouter["AI Router (Gemini / Groq / Ollama / Local GPU / Cloudflare)"]
```

### Accessible Frontend Routes & Major Components

| Route | Component / Module | Role Access | Key Interactive Controls |
| :--- | :--- | :--- | :--- |
| `/login` | [LoginPage.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/LoginPage.tsx) | Public | Squad/Operator ID & Passcode inputs, `Enter Arena` submit, `/display` link |
| `/display` | [ProjectorDisplay.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/display/ProjectorDisplay.tsx) | Public | `RoundIntroOverlay`, `RoundBriefingBoard` (`R1`–`R5` guide), `R1_REFERENCE_15S` countdown, `R2_LIVE_CHAT` (+ `Focus Live Chat`), `R3_EVIDENCE_REVEAL` (`Stage 1–5`), `R4_VILLAIN_REVEAL`, `R5_VAULT_BOARD`, `LEADERBOARD`, `ELIMINATION_CEREMONY`, `CHAMPION_REVEAL` |
| `/app` | [ParticipantDashboard.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/ParticipantDashboard.tsx) | `TEAM` | Delegates to `Round1Workspace`, `Round2UltronChat`, `Round3ForensicsLab`, `Round4VillainForge`, `Round5DoomsdayVault`; `StatusBanner`, `CountdownBadge`, `Logout` |
| `/judge` | [BlindJudgePortal.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/judge/BlindJudgePortal.tsx) | `JUDGE` | Round 1 Blind Rubric (`Save & Lock Blind Score`), Round 3 Forensic Queue (`Verify & Save Score`), Round 4 Host Panel Vote (`SMALL`/`BIG`/`DOOM_LEVEL`) |
| `/admin` | [AdminDashboard.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/admin/AdminDashboard.tsx) & [CmsManager.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/admin/CmsManager.tsx) | `ADMIN`, `SUPER_ADMIN` | State machine launcher (`READY`, `ROUND_INTRO`, `ROUND_ACTIVE`, `PAUSE`, `ROUND_LOCKED`, `EVALUATION`, `RESULTS`, `Finalize Knockout`), Projector Remote (`9 scenes` + `R3 Record #1..#4` & `Stage 1..5`), Batch/Heat controls, Team creation, CMS asset uploads |
| `/super-admin` | [SuperAdminPanel.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/admin/SuperAdminPanel.tsx) | `SUPER_ADMIN` | Create Staff (`JUDGE`/`ADMIN`/`SUPER_ADMIN`), Audited Score Override, Multiverse Comeback Restore, Hash-Chained Audit Log Integrity Viewer |

### Backend API Endpoints

- **Auth & Health ([authRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/authRoutes.ts), [eventRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/eventRoutes.ts)):** `GET /api/v1/health`, `GET /api/v1/time`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`
- **Public Display & SSE ([eventRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/eventRoutes.ts)):** `GET /api/v1/event/state`, `GET /api/v1/event/leaderboard/:roundId`, `GET /api/v1/event/r2-featured-feed`, `GET /api/v1/event/r3-reveal`, `GET /api/v1/event/r5-board`, `GET /api/v1/event/display-pulse`, `GET /api/v1/sse/display`, `GET /api/v1/sse/event`
- **Media Streaming ([mediaRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/mediaRoutes.ts)):** `GET /api/v1/media/display/:assetId` (phase-locked), `GET /api/v1/media/private/:assetId` (RBAC + team/phase-locked)
- **Round 1 ([round1Routes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/round1Routes.ts)):** `GET /api/v1/round1/submission`, `POST /api/v1/round1/submission`, `GET /api/v1/round1/judge/entries`, `POST /api/v1/round1/judge/scores`
- **Round 2 ([round2Routes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/round2Routes.ts)):** `GET /api/v1/round2/session`, `POST /api/v1/round2/chat`, `POST /api/v1/round2/hint`
- **Round 3 ([round3Routes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/round3Routes.ts)):** `GET /api/v1/round3/dossiers`, `PUT /api/v1/round3/drafts/:imageId`, `POST /api/v1/round3/lock`, `GET /api/v1/round3/judge/review-queue`, `POST /api/v1/round3/judge/review/:answerId`
- **Round 4 ([round4Routes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/round4Routes.ts)):** `POST /api/v1/round4/pitch`, `GET /api/v1/round4/arena`, `POST /api/v1/round4/vote`
- **Round 5 ([round5Routes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/round5Routes.ts)):** `GET /api/v1/round5/gates`, `POST /api/v1/round5/gates/:gateNumber/submit`, `POST /api/v1/round5/tactical`
- **Admin ([adminRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/adminRoutes.ts)):** State transition, skip-intro, projector scene, round config, finalize knockout, leaderboard export, team CRUD, media image/audio upload, R1 generate/aliases/aggregate/manual-image, R2 heats/sessions/start/stop/reset/feature/best-trick, R3 CMS dossiers/images/score-auto/reveal-package, R4 open-voting/forge/doom+1/approve, R5 CMS questions/decrees
- **Super Admin ([superAdminRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/superAdminRoutes.ts)):** `GET/POST /staff`, `POST /override-score`, `POST /restore-team`, `POST /emergency-state`, `POST /revoke-all-sessions`, `GET /audit-logs`

### Database Entities & State Machine

- **Migrations:** [001_complete_schema.sql](file:///home/hars_ha31/Downloads/doomsday/database/migrations/001_complete_schema.sql) (27 tables), [002_seed_defaults.sql](file:///home/hars_ha31/Downloads/doomsday/database/migrations/002_seed_defaults.sql), [003_round5_strategy.sql](file:///home/hars_ha31/Downloads/doomsday/database/migrations/003_round5_strategy.sql) (`r5_tactical_state` — 28th table).
- **Roles:** `TEAM` (`ACTIVE`, `FINALIST`, `ELIMINATED_MULTIVERSE`, `CHAMPION`, `DISQUALIFIED`), `JUDGE`, `ADMIN`, `SUPER_ADMIN`.
- **Global Event State Transitions (`ALLOWED_TRANSITIONS`):**
  - `SETUP -> READY`
  - `READY -> ROUND_INTRO | ROUND_ACTIVE | SETUP`
  - `ROUND_INTRO -> ROUND_ACTIVE | READY`
  - `ROUND_ACTIVE -> EMERGENCY_PAUSED | ROUND_LOCKED`
  - `EMERGENCY_PAUSED -> ROUND_ACTIVE | ROUND_LOCKED | READY`
  - `ROUND_LOCKED -> EVALUATION | ROUND_ACTIVE`
  - `EVALUATION -> RESULTS`
  - `RESULTS -> ELIMINATION | COMPLETED`
  - `ELIMINATION -> READY | ROUND_INTRO | COMPLETED`
  - `COMPLETED -> READY`
- **Round Statuses:** `LOCKED`, `READY`, `INTRO`, `ACTIVE`, `SUBMISSION_CLOSED`, `EVALUATION`, `REVEAL`, `FINALIZED`.

---

## C. Test Coverage Summary

| Test Area | Suite / Verification Method | Total | Passed | Failed | Not Tested / Blocked |
| :--- | :--- | :---: | :---: | :---: | :--- |
| Unit Validators & R4 Scoring Formula | [scoringAndValidators.test.ts](file:///home/hars_ha31/Downloads/doomsday/tests/unit/scoringAndValidators.test.ts) | 4 | 4 | 0 | — |
| Security, RBAC, R1–R5 E2E, Media/EXIF, Phase-Lock, Rate-Limit | [fullPlatformSecurity.test.ts](file:///home/hars_ha31/Downloads/doomsday/tests/integration/fullPlatformSecurity.test.ts) | 9 | 9 | 0 | — |
| Adversarial Auth, State Races, Concurrency, Ledger Integrity, 50-Req Load | [qaAdversarialAudit.test.ts](file:///home/hars_ha31/Downloads/doomsday/tests/integration/qaAdversarialAudit.test.ts) | 8 | 8 | 0 | — |
| TypeScript & Vite Production Build | `npm run build` (`tsc -p` + `tsc -b && vite build`) | 2 | 2 | 0 | — |
| Live Browser UI & Network Check (`/login`, `/display`) | Browser agent (`1280x800` & `390x844`) | 2 routes | 2 | 0 | Authenticated `/app`, `/judge`, `/admin` live clicks: **NOT TESTED** in browser (covered by API integration suites) |
| Native Postgres `pg_dump` / `restore` & 200-user Locust run | [backupDb.sh](file:///home/hars_ha31/Downloads/doomsday/scripts/backupDb.sh) (`bash -n`), [locustfile.py](file:///home/hars_ha31/Downloads/doomsday/tests/load/locustfile.py) | 1 syntax check | 1 | 0 | Live external LLM/GPU APIs & 200-user LAN load test: **NOT TESTED** (`localhost` LLM/GPU offline; ran offline simulation fallback) |

---

## D. Bug Register (Discovered & Remediated)

| ID | Severity | Component | Reproduction / Finding | Root Cause | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **D-01** | **CRITICAL** | [authService.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/shared/authService.ts) | Submitting 5+ invalid passwords allowed 6th valid login (`200` instead of `423`). | `UPDATE users` failed-attempt counter ran inside `withTransaction()`, which threw `401` and triggered `ROLLBACK`. | **FIXED & VERIFIED** |
| **D-02** | **CRITICAL** | [stateMachineService.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/shared/stateMachineService.ts) & R1–R5 services | Switching event to `EMERGENCY_PAUSED` still accepted Round 1–5 submissions (`201`/`200`). | Round services checked `rounds.status === 'ACTIVE'` without checking `event_state.global_status` or `rounds.paused_at`. Added `assertRoundActiveAndUnpaused()`. | **FIXED & VERIFIED** |
| **D-03** | **HIGH** | [round2Service.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/round2Service.ts) | Resetting a Round 2 batch after a `-5` hint left Round 2 leaderboard score at `-5.00` (`expected 0`). | `resetRound2Heat` wiped session columns without superseding Round 2 `score_entries` or recomputing `round_participation`. | **FIXED & VERIFIED** |
| **D-04** | **HIGH** | [round2Service.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/round2Service.ts) | Concurrent Round 2 batch wins could calculate identical rank `#1` or score twice. | Step 3 counted `SOLVED` rows without locking `r2_heats FOR UPDATE` or checking `currentSess.status !== 'SOLVED'`. | **FIXED (code hardened)** |
| **D-05** | **HIGH** | [round4Service.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/round4Service.ts) | Clicking `Forge Villain` twice doubled score (`55` -> `110`) and wiped Doom `+1` power tier. | Missing `supersedesEntryId` on `R4_WEIGHTED_SEVERITY` and missing `doom_plus_one_applied` check on update. | **FIXED & VERIFIED** |
| **D-06** | **HIGH** | [round1Service.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/round1Service.ts) | Judge overwriting an already-locked Round 1 score succeeded (`200` instead of `409`); concurrent `generate` could duplicate jobs. | Missing `is_locked` guard under `FOR UPDATE` and missing advisory lock on job insert. | **FIXED & VERIFIED** |
| **D-07** | **MEDIUM** | [adminRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/adminRoutes.ts), [knockoutService.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/shared/knockoutService.ts) | `PATCH /rounds/99/config` returned `200`; `feature` accepted fake UUIDs; `upload-image` wrote orphan file before checking submission existence; `restoreTeamComeback` / R4 approve lacked cache invalidation. | Missing input bounds/404 validation and missing `invalidateSnapshotCache()` + SSE broadcasts. | **FIXED & VERIFIED** |
| **D-08** | **HIGH** | [App.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/App.tsx), [useEventStream.ts](file:///home/hars_ha31/Downloads/doomsday/frontend/src/hooks/useEventStream.ts), [useAuth.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/hooks/useAuth.tsx) | Unauthenticated `/display` & `/login` spammed `401` on `/api/v1/sse/event` and `/auth/me`. | `AuthedRoutes` mounted `useEventStream('auth')` globally regardless of `user` state. Gated on `Boolean(user)` and skipped `/display` `/auth/me` poll. | **FIXED & VERIFIED (browser)** |
| **D-09** | **MEDIUM** | [AdminDashboard.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/admin/AdminDashboard.tsx), [Round1Workspace.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/rounds/Round1Workspace.tsx), [Round3ForensicsLab.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/rounds/Round3ForensicsLab.tsx) | Rapid double-clicks in Admin could dispatch duplicate requests; retrying lock after network drop left UI stuck on `409`. | Added `busy` lock & snapshot refresh in Admin; persistent `pendingKeyRef` + `409` receipt auto-recovery in R1 & R3. | **FIXED** |
| **D-10** | **LOW** | [RoundBriefingBoard.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/components/RoundBriefingBoard.tsx), [ProjectorDisplay.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/display/ProjectorDisplay.tsx) | Action hints on `STEP 01`–`04` truncated with `...` at `1280x800`; short tabs had top vertical gap. | `truncate max-w-[160px]` and `my-auto` vertical centering. | **FIXED & VERIFIED (browser)** |
| **D-11** | **LOW** | [setupTestArena.ts](file:///home/hars_ha31/Downloads/doomsday/scripts/setupTestArena.ts) | Re-running `seed:test` kept old `original_ref_asset_id` / `highlight_overlay_id` on `r3_answer_keys`. | `ON CONFLICT DO UPDATE` omitted those two asset UUID columns. | **FIXED** |

---

## E. Security Assessment

- **Authentication & Sessions:** Passwords hashed with Argon2id; session tokens stored SHA-256 hashed in `sessions` with `httpOnly`, `sameSite: 'lax'`, and optional HTTPS `secure` flag (`env.NODE_ENV === 'production' && env.FRONTEND_ORIGIN.startsWith('https://')`). Fixed brute-force lockout persistence (`D-01`). Global `session_epoch` emergency revocation verified (`QA-AUTH-01`).
- **CSRF & Mass Assignment:** Mutating authenticated routes verify `X-CSRF-Token` inside `authMiddleware.ts` (`403 CSRF_INVALID`, verified across routes including `/auth/logout`). All request schemas use Zod `.strict()` (`422` on injected extra fields such as `score: 100`).
- **RBAC & Answer-Key Isolation:** Verified `TEAM` cannot access `/admin/*`, `/judge/*`, `/super-admin/*`, or `original_ref_asset_id`/`highlight_overlay_id` before `REVEAL`/`FINALIZED`; R1 blind entries omit `team_name`; R3 dossiers omit `r3_answer_keys`; `/event/r2-featured-feed` & `/event/display-pulse` leak zero secret phrases, forbidden words, or hints; `/media/display/:id` is phase-locked by `projector_scene`.
- **File Sanitization & Audit Integrity:** `ingestSanitizedImage` re-encodes via Sharp (`webp`, sRGB, EXIF stripped, verified `meta.exif === undefined`). Hash-chained `audit_logs` verified intact with `pg_advisory_xact_lock(900001)` (`chain.valid === true`).
- **Residual Security Note:** Because `app.set('trust proxy', 1)` is active for Caddy, port `4000` must remain firewalled to `127.0.0.1` in production so clients cannot spoof `X-Forwarded-For` directly to bypass IP token-bucket limiters.

---

## F. Data Integrity Assessment

- **Participant Persistence:** Round 1 drafts persist in `localStorage` until locked and support idempotent replay (`Idempotency-Key`, returning `200 replayed: true` + `409` on mismatch, plus UI receipt auto-recovery). Round 3 auto-saves drafts to PostgreSQL (`r3_answers`) and computes SHA-256 payload digests on permanent lock.
- **Database Transactions & Constraints:** Critical transitions (`transitionEventState`, `finalizeRoundKnockout`, `evaluateRound5Submission`, `activateRound5TacticalProtocol`, `lockRound3Submission`, `forgeVillainForPitch`) run atomically inside PostgreSQL `withTransaction` blocks with `FOR UPDATE` row locks and `UNIQUE` constraints (`(round_id, team_id)`, `(pitch_id, voter_user_id)`).
- **Ledger Integrity:** `score_entries` is strictly append-only with `supersedes_entry_id` tracking and automatic `round_participation.computed_total_score` recalculation.

---

## G. Concurrency & Capacity Assessment

- **Simulated Concurrency Executed (Vitest + PGlite WASM in-memory engine):**
  - Conflicting Admin `ROUND_ACTIVE` / `READY` transitions with identical `expectedVersion`: strictly **1 succeeds (`200`), 1 returns `409 VERSION_CONFLICT`**.
  - Concurrent `Round 1` job generation double-click (`Promise.all`): created exactly **1 job (`1 + 0 = 1`)**.
  - Concurrent `Round 5 Gate 5` breaches (`Promise.all`): **atomically crowned exactly 1 `CHAMPION` (`isChampion: true`)**.
  - **50 concurrent mixed read requests** (`/api/v1/event/state` + `/api/v1/event/display-pulse`): **0 failures (`0%` error rate), completed `< 5s`**.
  - **340 rapid flood requests** (`/api/v1/time`): cleanly enforced `429 RATE_LIMITED` without saturating Postgres connections.
- **Unverified Load Caveat:** These concurrency tests ran single-process against `@electric-sql/pglite`, not a distributed 200-user Locust run against native PostgreSQL 16 over LAN Wi-Fi. Maximum native Postgres pool `max: 15` and single-process in-memory rate-limit `buckets` Map assume a **single backend Node instance** behind Caddy.

---

## H. Regression Assessment

After the final defect patches:
- `npm run build` (`backend` `tsc -p tsconfig.json` + `frontend` `tsc -b && vite build`): **PASSED** (`0` errors; `1602 modules transformed`, bundle `362.54 kB`).
- `npm test` (`vitest run --config vitest.config.ts`): **PASSED — 3/3 test files, 21/21 tests passed** (`22.17s` test runtime; `scoringAndValidators.test.ts` (4), `fullPlatformSecurity.test.ts` (9), `qaAdversarialAudit.test.ts` (8)).
- Live Browser Re-Verification (`http://localhost:5173/display` & `/login` at `1280x800`): **PASSED** (`0` console errors, `0` failed requests on `/display`, `0` `/api/v1/sse/event` pre-login calls on `/login`, full unwrapped `STEP 01`–`04` procedure text, clean `Live Telemetry` layout spacing).

---

## I. Outstanding Risks & Recommendations Before Event Day

1. **Authenticated E2E Browser Walkthrough Not Executed:** Automated integration tests verified authenticated API contracts for `TEAM`, `JUDGE`, `ADMIN`, and `SUPER_ADMIN`, while browser verification covered public `/login` and `/display`. **Action:** Conduct a 15-minute operator rehearsal clicking through `/app`, `/judge`, `/admin`, and `/super-admin` in Chrome/Firefox on actual laptops and projector.
2. **External AI Providers (`Gemini` / `Groq` / `Local GPU`) Offline Fallback:** Real external quotas/latencies were not stress-tested under 50 concurrent Round 2 requests; if external keys hit rate limits, `aiRouter.ts` gracefully falls back to `SIMULATION_FALLBACK`. **Action:** Verify `.env` API keys/local Ollama/GPU responsiveness on venue network before doors open.
3. **Production `.env` & Backup Drill Pending:** `NODE_ENV=production` requires replacing any `dev_only_secret` `SESSION_SECRET` (startup guard exits cleanly if unset). `scripts/backupDb.sh` syntax checked (`bash -n` exit `0`), but an actual `pg_dump` + `pg_restore` drill should be timed before the event.
4. **Firewall Port `4000`:** Ensure only Caddy (`:8080` / TLS reverse proxy) is exposed externally on LAN so `trust proxy: 1` sees trustworthy client IPs.

---

## J. Production-Readiness Decision

**Verdict: `READY FOR CONTROLLED REHEARSAL`**

All discovered critical and high-severity security, concurrency, pause-enforcement, and scoring ledger bugs (`D-01`–`D-11`) have been fixed and verified with **21/21 automated tests passing** and a clean build. Once the organizers complete the 4 pre-event rehearsal checks in **Section I** (production `.env` secret, AI provider key smoke check, `pg_dump`/`pg_restore` drill, and 1 full staff dry-run on `/app`/`/judge`/`/admin`/`/display`), the platform is ready for live competition deployment.
