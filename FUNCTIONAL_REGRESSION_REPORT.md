# FUNCTIONAL REGRESSION REPORT — OPERATION DOOMSDAY

**Verification Date:** 2026-12-08  
**Branch:** `perf/load-hardening-validation`  
**Policy Compliance:** Zero alteration to event scoring formulas, round transitions, blind judging isolation, validation errors, or tie-break logic (except resolving a critical `40P01` deadlock and a critical Round 5 Gate 2 checkpoint lockout regression discovered during load verification).

---

## 1. Build & Automated Vitest Regression Suite (`npm run build && npm test`)

Executed after final edits (`backend/src/index.ts`, `authMiddleware.ts`, `stateMachineService.ts`, `adminRoutes.ts`, `round1Service.ts`, `round3Service.ts`, `round5Service.ts`):

- **TypeScript & Frontend Vite Build:** Exited `0` (`tsc -p tsconfig.json` + `tsc -b && vite build`, 1,604 modules bundled cleanly).
- **Vitest Run (`3/3` test files, `23/23` tests passed, `0` failed, `0` skipped, duration `4.92s`):**
  1. `tests/unit/scoringAndValidators.test.ts` (**4/4 passed**): scoring invariants, Round 2 normalization & forbidden-word checks, Zod payload bounds.
  2. `tests/integration/qaAdversarialAudit.test.ts` (**10/10 passed**):
     - `QA-AUTH-01..06` (brute-force `423` lockout, disabled account `403`, logout revocation, session epoch wipe, cross-role isolation)
     - `QA-STATE-01..05` (state transitions, premature round blocking, `expectedVersion` optimistic concurrency)
     - `QA-BUG-01..04` (locked R1 judge score `409`, invalid admin UUIDs `400/404`, R2 heat reset score superseding, R4 idempotent Forge Villain + Doom `+1`)
     - `QA-CONC-01` (concurrent R5 Gate 5 race crowns strictly 1 Champion)
     - `QA-LOAD-01` (50 concurrent API requests without DB corruption)
     - `QA-RESET-01..02` (`KEEP_STAFF` & `WIPE_EVERYTHING` resets preserving valid hash chains)
  3. `tests/integration/fullPlatformSecurity.test.ts` (**9/9 passed**):
     - RBAC isolation (`TEAM` blocked from Admin/Super Admin)
     - Round 1 atomic locking, idempotency replay & blind dual judging
     - Round 2 forbidden-word 10s lockout + auto-start Heat 1 on `ROUND_ACTIVE`
     - EXIF stripping & Round 3 answer-key / phase-lock isolation
     - Round 4 single-vote uniqueness & Judge weighting
     - Round 5 sequential gates, tactical protocols (`CHRONO_TAX` vs `AEGIS_SHIELD`), Gate 4 timeline order & atomic Gate 5 Champion crowning
     - Rapid flood `429 RATE_LIMITED` throttling without hitting Postgres

---

## 2. Full 10-Browser Chrome CDP E2E Event Rehearsal (`scripts/rehearsalE2E.ts --pass=3`)

Executed directly against built code using headless Google Chrome CDP (`rehearsal_run_3/report.json`): **11/11 lifecycle stages passed**, **`0` findings**:

| Step | Milestone Verified in Live Browsers | Result | Duration | Evidence |
|---:|---|---|---:|---|
| 1 | Super Admin Login & Staff Creation (Admin + 2 Judges) | PASS | 1,908 ms | `staffCreated: 3` |
| 2 | Public Display Isolation Verification (`401` on `/auth/me`, safe assets) | PASS | 167 ms | `authStatus: 401`, `visibleImgs: 2` |
| 3 | Admin Login & Register 5 Test Teams (`DOOM-TEST-01..05`) | PASS | 2,454 ms | `teamsCreated: 5` |
| 4 | Independent Logins, RBAC Isolation & Mobile Viewport Check | PASS | 1,793 ms | 9 distinct users verified |
| 5 | Admin CMS Media Uploads, EXIF Strip Check & R1/2/3/5 Config | PASS | 6,964 ms | 5 dossier records, audio/image IDs |
| 6 | Round 1: `READY -> INTRO -> ACTIVE` (Auto 15s Display Reveal + 5 Submissions) | PASS | 4,530 ms | `r1DispImgCount: 3` |
| 7 | Round 1: Lock -> Evaluation -> Manual Image Uploads -> Dual Judge Scoring -> Auto-Synced Standings | PASS | 10,747 ms | `renderedImgs: 11`, `r1ScoresSynced: 5` |
| 8 | Round 2: Intro -> Active -> Lockout Buzzer + Hint Card + Breach Solve + Judge R2 Tab | PASS | 10,387 ms | `r2Solved: 4` |
| 9 | Round 3: Forensics Zoom, Image Load, 5-Team Draft/Refresh/Lock, Judge Grading & Knockout to 4 | PASS | 17,686 ms | `multiverseEliminated: DOOM-TEST-05` |
| 10 | Round 4: 4 Pitches, Multiverse Jury + Judge Voting, Forge Villain, Doom+1 & Super Admin Restore | PASS | 11,033 ms | `villainForgedAndRestored: true` |
| 11 | Round 5: 5-Gate Vault Race, Tactical Strategy, Audio/Image Gates & Champion Crowned | PASS | 24,324 ms | `finalStatus: COMPLETED`, `totalAuditLogs: 118`, `totalScoreEntries: 55` |

---

## 3. Regressions & Pre-Existing Defects Caught and Fixed

1. **Round 5 Checkpoint Straggler Bug (`backend/src/services/round5Service.ts`):** Discovered during 5-round load testing (`r5ChampionsCount: 0`). The straggler lockout `UPDATE r5_team_progress ... WHERE gate_number >= $1 AND status IN ('LOCKED','UNLOCKED')` previously caught advancing Gate 2 survivors' unlocked Gate 3/4/5 rows and marked survivors eliminated. Fixed by scoping `team_id IN (SELECT team_id FROM r5_team_progress WHERE gate_number = $1 AND status IN ('LOCKED','UNLOCKED'))`, verified by `r5ChampionsCount: 1` across all load levels and full Pass 3 rehearsal.
2. **Round 5 Concurrent Gate Solve Deadlock (`40P01`):** Discovered in baseline `plan300` (`100%` error on `r5_gate1_submit`). Resolved via strict lock hierarchy and post-commit bounded `grantCatchupEnergy()`, reducing error rate to `0.00%`.
