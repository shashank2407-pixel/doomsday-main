# BUG FIX LOG

## BUG-01 — Round 1 15-Second Reference Display Auto-Reveal & Upload Auto-Fill
- **Severity:** P1 — High
- **Reproduction Steps:** Link reference image in CMS after uploading; click `Open Round Active` for Round 1; observe `/display`.
- **Root Cause:** `stateMachineService.ts` set `projector_scene = 'EVENT_OPENING'` when Round 1 entered `ROUND_ACTIVE`. `ProjectorDisplay.tsx` used local `useState(15)` instead of a server timestamp (`r1RevealStartedAtMs`), preventing replay/sync, and `CmsManager.tsx` used `defaultValue` so the uploaded asset UUID did not populate after upload.
- **Files Modified:** `backend/src/services/shared/stateMachineService.ts`, `backend/src/routes/adminRoutes.ts`, `frontend/src/pages/display/ProjectorDisplay.tsx`, `frontend/src/pages/admin/AdminDashboard.tsx`, `frontend/src/pages/admin/CmsManager.tsx`
- **Implemented Fix:** Auto-switch `/display` to `R1_REFERENCE_15S` with `r1RevealStartedAtMs` when Round 1 starts `ROUND_ACTIVE`; update timestamp on `R1_REFERENCE_15S` / `Flash 15s Reference Now`; display explicit `NO REFERENCE IMAGE LINKED` guidance if unset; convert CMS asset UUID fields to controlled state with `LINKED ✓` thumbnail preview.
- **Regression Tests:** `qaAdversarialAudit.test.ts` (`QA-STATE-01..05`) + Rehearsal 1 & 2 R1 checks.
- **Final Status:** Fixed & Verified

## BUG-02 — Blank Judge Portal (`/judge`) During Round 1 Evaluation
- **Severity:** P1 — High
- **Reproduction Steps:** Transition Round 1 to `ROUND_LOCKED` and `EVALUATION` while Judge is signed into `/judge`; observe `/judge`.
- **Root Cause:** `round1Service.ts` filtered `WHERE s.blind_alias IS NOT NULL`, while entering `ROUND_LOCKED`/`EVALUATION` did not auto-assign blind aliases. Additionally, `App.tsx` did not pass `snapshot`/`lastSseEvent` into `BlindJudgePortal`.
- **Files Modified:** `backend/src/services/round1Service.ts`, `backend/src/services/shared/stateMachineService.ts`, `backend/src/routes/adminRoutes.ts`, `frontend/src/App.tsx`, `frontend/src/pages/judge/BlindJudgePortal.tsx`
- **Implemented Fix:** Auto-assign shuffled `ENTRY-XX` blind aliases inside `ROUND_LOCKED`/`EVALUATION` transitions (plus backfill on read and auto-run R3 auto-scorer on R3 `EVALUATION`); broadcast `EVALUATION_DATA_UPDATED`; wire SSE `snapshot` & `lastSseEvent` into `BlindJudgePortal`.
- **Regression Tests:** `qaAdversarialAudit.test.ts` (`QA-BUG-01`) + Rehearsal 1 & 2.
- **Final Status:** Fixed & Verified

## BUG-03 — Round 1 Judge Scores Showed `0.00` on Leaderboard
- **Severity:** P1 — High
- **Reproduction Steps:** Lock a blind Round 1 score in `/judge`, transition to `RESULTS`, inspect standings on `/judge`.
- **Root Cause:** `submitRound1JudgeScore` did not aggregate into `score_entries`/`round_participation`, `RESULTS` did not trigger auto-aggregation, and `BlindJudgePortal.tsx` read `row.total_points` & `row.status` instead of `row.computed_total_score` & `row.team_status`.
- **Files Modified:** `backend/src/services/round1Service.ts`, `backend/src/services/shared/stateMachineService.ts`, `backend/src/services/shared/knockoutService.ts`, `frontend/src/pages/judge/BlindJudgePortal.tsx`
- **Implemented Fix:** Trigger idempotent `aggregateRound1Scores` + cache invalidation + SSE notification immediately on judge score lock, on `RESULTS`, and before knockout; fix UI column keys to `team_status` and `computed_total_score`.
- **Regression Tests:** `qaAdversarialAudit.test.ts` (`QA-BUG-01` standings assertion) + Rehearsal 1 & 2.
- **Final Status:** Fixed & Verified

## BUG-04 — Judge Dashboard Missing Rounds 2 & 5 + Silent `Promise.all` Failure
- **Severity:** P2 — Medium
- **Reproduction Steps:** Sign in as `JUDGE` and inspect round navigation & auto-scored rounds.
- **Root Cause:** `BlindJudgePortal` only mounted 3 tabs (`r1`, `r3`, `r4`) and fetched with `Promise.all`, discarding all panels on any partial failure; `/event/leaderboard/:roundId` hid unpublished scores for auto-scored R2/R5.
- **Files Modified:** `backend/src/routes/eventRoutes.ts`, `frontend/src/pages/judge/BlindJudgePortal.tsx`
- **Implemented Fix:** Added `GET /api/v1/event/judge/round-standings/:roundId` (exposing R2/R5 live standings while keeping R1/R3 blind until Reveal); upgraded `/judge` to show all 5 rounds, live phase status cards, evaluation alert banner, and `Promise.allSettled`.
- **Regression Tests:** `qaAdversarialAudit.test.ts` (`JUDGE` 200 vs `TEAM` 403) + Rehearsal 1 & 2.
- **Final Status:** Fixed & Verified

## BUG-05 — Judge Round 2 Live Breach Telemetry Stale During Active Round
- **Severity:** P2 — Medium
- **Reproduction Steps:** Keep `JUDGE1` open on `/judge` while squads breach Ultron in Round 2.
- **Root Cause:** `round2Service.ts` emitted `r2_solved` and `r2_buzzer` only on `event:display`, not `event:auth`, and `BlindJudgePortal` did not poll active telemetry.
- **Files Modified:** `backend/src/services/round2Service.ts`, `frontend/src/pages/judge/BlindJudgePortal.tsx`
- **Implemented Fix:** Emit `r2_solved` and `r2_buzzer` to both `event:display` and `event:auth`; add 3.5s active-phase refresh interval in `BlindJudgePortal`.
- **Regression Tests:** Rehearsal 1 & 2 Round 2 live breach check on `JUDGE1`.
- **Final Status:** Fixed & Verified

## BUG-06 — CMS Entered Content List Did Not Refresh After Adding R2/R3/R5 Items
- **Severity:** P2 — Medium
- **Reproduction Steps:** Add R2 squad session, R3 record, or R5 question in `/admin` CMS tab without reloading page.
- **Root Cause:** `createR2Session`, `createR3Image`, and `createR5Question` in `CmsManager.tsx` did not call `await loadRefs()`.
- **Files Modified:** `frontend/src/pages/admin/CmsManager.tsx`
- **Implemented Fix:** Added `await loadRefs()` after each save operation.
- **Regression Tests:** Rehearsal 1 & 2 CMS setup step dropped from `105s` to `6.9s`.
- **Final Status:** Fixed & Verified

## BUG-07 — `CountdownBadge` Continued Displaying Active Time After Round Lock/Completion
- **Severity:** P3 — Low
- **Reproduction Steps:** Complete Round 5 (`COMPLETED` / `RESULTS`) and observe top countdown badge.
- **Root Cause:** `CountdownBadge.tsx` kept formatting `closes_at` even when `globalStatus` had already closed the round.
- **Files Modified:** `frontend/src/components/CountdownBadge.tsx`, `frontend/src/pages/display/ProjectorDisplay.tsx`, `frontend/src/pages/ParticipantDashboard.tsx`, `frontend/src/pages/judge/BlindJudgePortal.tsx`
- **Implemented Fix:** Added `closed` & `closedLabel` (`LOCKED` / `COMPLETED`) props driven by `globalStatus`.
- **Regression Tests:** Rehearsal 2 `CHAMPION_REVEAL` & `ParticipantDashboard` verification + screenshot `21_display_champion_reveal.png`.
- **Final Status:** Fixed & Verified

## BUG-08 — Factory Reset (`KEEP_STAFF`) FK Violation on `audit_logs`
- **Severity:** P2 — Medium
- **Reproduction Steps:** Run `KEEP_STAFF` event reset after `TEAM` users logged actions into `audit_logs`.
- **Root Cause:** `resetService.ts` executed `DELETE FROM users WHERE role_code = 'TEAM'` before `DELETE FROM audit_logs`, violating `audit_logs_actor_user_id_fkey`.
- **Files Modified:** `backend/src/services/shared/resetService.ts`
- **Implemented Fix:** Moved `DELETE FROM audit_logs` before `DELETE FROM users WHERE role_code = 'TEAM'`.
- **Regression Tests:** `qaAdversarialAudit.test.ts` (`QA-RESET-02`) + Rehearsal 2 final `KEEP_STAFF` reset check.
- **Final Status:** Fixed & Verified
