# COMPLETE QA AUDIT — AVENGERS: DOOMSDAY EVENT PLATFORM

**Audit Date:** 2026-12-08  
**Branch:** `qa/e2e-rehearsal-validation` (backup branch created at `backup-pre-redesign` from `795155d`)  
**Release Status:** **READY FOR EVENT** *(with AI provider note: live event using external LLM/GPU keys requires checking those keys in `.env` at venue; all application, database, SSE, media, RBAC, scoring, and browser workflows passed both complete 10-session rehearsals and all automated Vitest suites)*

---

## 1. Existing Application Architecture
- **Frontend (`frontend/src/`):** React 18 + TypeScript + Vite 6 SPA styled with Tailwind CSS (`command-grid-bg`, `command-surface`, `command-inset`, `ROUND_THEMES`).
  - Routes (`frontend/src/App.tsx`): `/login`, `/app` (`TEAM`), `/judge` (`JUDGE`), `/admin` (`ADMIN` / `SUPER_ADMIN`), `/super-admin` (`SUPER_ADMIN`), `/display` (unauthenticated public projector).
  - Real-time client sync (`frontend/src/hooks/useEventStream.ts`): SSE (`/api/v1/sse/event`, `/api/v1/sse/display`) with automatic 5s polling fallback, plus synchronized server countdown (`useServerClock.ts`).
- **Backend (`backend/src/`):** Express 4 + TypeScript + Zod `.strict()` schema validation + Helmet CSP + Argon2id password hashing + HttpOnly session cookies (`od_session`) + per-session CSRF token (`X-CSRF-Token`) + bounded NAT-safe token-bucket rate limiters.
  - Services: `stateMachineService.ts`, `round1Service.ts`..`round5Service.ts`, `scoringService.ts`, `knockoutService.ts`, `mediaService.ts`, `auditService.ts`, `resetService.ts`, `sseHubService.ts`.
- **Database (`database/migrations/001`–`005`):** PostgreSQL schema with append-only hash-chained `audit_logs`, immutable `score_entries` & `r1_submissions` (`prevent_mutation()` trigger + `005_admin_purge_guard.sql` scoped purge guard for `SUPER_ADMIN` reset/delete), isolated `r3_answer_keys`, and materialized totals in `round_participation`.

---

## 2. Regressions & Bugs Identified During Audit & Rehearsal 1
During code inspection and live multi-session testing across **Rehearsal 1** and **Rehearsal 2**, **8 distinct issues** (3 P1 High, 3 P2 Medium, 2 P3 Low) were uncovered and resolved:

| ID | Severity | Summary | Root Cause | Resolution Status |
|---|---|---|---|---|
| **BUG-01** | P1 High | Round 1 15s reference image did not auto-display when starting Round 1, and re-triggering did not reset timer | `stateMachineService.ts` set `EVENT_OPENING` on R1 `ROUND_ACTIVE`; `ProjectorDisplay.tsx` used local `useState(15)` without server timestamp; `CmsManager.tsx` used `defaultValue` instead of controlled state | **Fixed & Verified** |
| **BUG-02** | P1 High | `/judge` appeared blank during Round 1 `EVALUATION` & did not auto-update on transitions | `round1Service.ts` required non-null `blind_alias` while `EVALUATION` transition did not assign aliases; `App.tsx` omitted `snapshot`/`lastSseEvent` props to `BlindJudgePortal` | **Fixed & Verified** |
| **BUG-03** | P1 High | Judge Round 1 scores showed `0.00` on Judge/Leaderboard even after locking `100.00` | `submitRound1JudgeScore` did not aggregate into `score_entries`; `RESULTS`/knockout did not auto-aggregate R1/R3; `BlindJudgePortal` read `row.total_points`/`row.status` instead of `row.computed_total_score`/`row.team_status` | **Fixed & Verified** |
| **BUG-04** | P2 Medium | Judge portal lacked Rounds 2 & 5 views and live `EVALUATION` auto-focus | `BlindJudgePortal` had only 3 tabs (`r1`, `r3`, `r4`) and used `Promise.all` with empty catch | **Fixed & Verified** |
| **BUG-05** | P2 Medium | Judge portal didn't reflect live Round 2 `SOLVED` / buzzer updates until manual refresh | `round2Service.ts` emitted `r2_solved`/`r2_buzzer` only on `event:display`, not `event:auth`; `BlindJudgePortal` lacked active-round interval sync | **Fixed & Verified** |
| **BUG-06** | P2 Medium | `CmsManager` didn't immediately show newly added R2 sessions, R3 records, or R5 questions | `createR2Session`, `createR3Image`, and `createR5Question` omitted `await loadRefs()` | **Fixed & Verified** |
| **BUG-07** | P3 Low | `CountdownBadge` kept ticking future time (`59:55`) after a round entered `LOCKED` or `COMPLETED` | `CountdownBadge` only checked `paused` and `closesAt`, ignoring closed/completed event phases | **Fixed & Verified** |
| **BUG-08** | P2 Medium | Factory reset (`KEEP_STAFF`) failed with `23503` FK error when `TEAM` audit logs existed | `resetService.ts` deleted `users WHERE role_code = 'TEAM'` before `DELETE FROM audit_logs` | **Fixed & Verified** |

---

## 3. Verification Summary
- **Build (`npm run build`):** `backend` (`tsc -p tsconfig.json`) and `frontend` (`tsc -b && vite build`) exited with `0` (zero errors).
- **Automated Unit & Integration Suite (`npm test`):** `3 passed (3)` test files, `23 passed (23)` tests (`scoringAndValidators.test.ts`, `fullPlatformSecurity.test.ts`, `qaAdversarialAudit.test.ts`).
- **Two Full End-to-End Browser Rehearsals (`scripts/rehearsalE2E.ts`):**
  - Operated **10 independent Chromium `BrowserContext` sessions** simultaneously (`Super Admin`, `Admin`, `Judge 1`, `Judge 2`, `DOOM-TEST-01`..`DOOM-TEST-05`, and unauthenticated `/display`).
  - Pass 1 (`11/11` steps) & Pass 2 (`11/11` steps) completed with **0 console errors, 0 uncaught page exceptions, and 0 unexpected 5xx network responses**.
  - Verified real file uploads (`.png` + `.wav`), EXIF stripping on disk via `sharp`, rendered DOM `<img>` checks (`complete === true && naturalWidth > 0 && naturalHeight > 0`), `<audio>` HTTP 200 verification, mobile (`390x844`) overflow checks, and `KEEP_STAFF` factory reset verification.
