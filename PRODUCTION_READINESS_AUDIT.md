# PRODUCTION-READINESS AUDIT, ADVERSARIAL TESTING & QA REPORT

**Event Platform:** AVENGERS: DOOMSDAY — AI Club 5-Round Competition System  
**Audit Cycle:** Second-Pass Independent Production-Readiness & Security Audit (incorporating Onboarding, R1–R5 Overhauls, Cloudflare Workers AI, and 300-VU Hardening)  
**Audit Date:** 2026-12-12  
**Branch Verified:** `perf/production-hardening-300vu`  
**Auditor Role:** Independent QA Director / Senior Software Test Engineer / Application Security Auditor

---

## A. Executive Summary

An end-to-end inspection, automated adversarial & concurrency test cycle (`12` Vitest suites, `52` tests), 300-VU load & Single-NAT benchmark (`7` scenarios), live headless Chromium desktop (`1280x800`) + mobile (`390x844`) UI verification, and 5-round event rehearsal under `150` concurrent background VUs were completed against the current built codebase (`npm run build` clean, `1,613` Vite modules).

In addition to the **11 baseline defects** fixed and retained from prior QA (`D-01`–`D-11`), this audit uncovered and remediated **7 new second-pass functional, concurrency, persistence, and UI defects (`QA2-BUG-01`–`QA2-BUG-07`)**, including:
1. **`QA2-BUG-01` (HIGH):** Transient network/Wi-Fi blips or `5xx` responses during `window.focus` or snapshot changes wiped `user` and `csrfToken` inside `useAuth.tsx`, kicking authenticated participants to `/login`.
2. **`QA2-BUG-02` (HIGH):** Round 5 Gates 1–4 submission buttons lacked click locks and rotated `Idempotency-Key` on `Date.now()` per click, enabling double-click cooldown penalties; additionally, Gate 1–3/5 `r5_squad_drafts` were saved on blur but never hydrated back into inputs after page refresh (`F5`).
3. **`QA2-BUG-03` (MEDIUM):** Super Admin `override-score` lacked frontend double-click guards and backend `Idempotency-Key` deduplication.
4. **`QA2-BUG-04` (MEDIUM):** Admin `createTeam` unconditionally called `form.reset()` even when validation failed, wiping typed fields.
5. **`QA2-BUG-05` (MEDIUM):** Round 4 pitch submissions allowed post-voting edits after `pitch_status !== 'QUEUED'` and lacked frontend button locks on Pitch & Vote buttons.
6. **`QA2-BUG-06` (MEDIUM):** Missing top-level React `ErrorBoundary` around routes for graceful recovery on unexpected client render exceptions.
7. **`QA2-BUG-07` (MEDIUM):** Discovered during live Chromium QA — `/onboarding/gemini` hardcoded `CLOUDFLARE WORKERS AI (READY)` even when Admin Cloudflare credentials were missing (`cloudflareConfigured: false`), contradicting Round 1's blocked banner on `/app`.

All 7 newly identified issues were fixed and verified post-edit across builds, all `52/52` Vitest tests, and the full 5-round concurrent rehearsal (`rehearsalPassed: true`, `0` errors). Local staging tests ran against isolated `@electric-sql/pglite` WASM and deterministic AI mocks (`15 ms`); final Railway PostgreSQL + live API rehearsal and Firefox/Edge checks remain to be run before public doors open.

---

## B. Application Inventory & System Architecture

### System Architecture Diagram

```mermaid
flowchart TD
    Browsers["Participants / Judges / Admins (Desktop & Mobile)"] -->|"HTTPS / SSE"| EdgeProxy["Railway Edge / Caddy (:8080 -> :4000)"]
    Display["Public Venue Projector (/display)"] -->|"HTTP / SSE (Anonymous)"| EdgeProxy
    EdgeProxy -->|"/api/*"| Backend["Express 4.21 API (:4000, backlog 2048)"]
    EdgeProxy -->|"/public-media/*"| StaticPub["Static Public Uploads"]
    EdgeProxy -->|"/*"| SPA["React 18 + Vite Built SPA (frontend/dist)"]

    Backend -->|"Helmet CSP, 64KB JSON, CSRF, Bounded Rate Limit"| Auth["Argon2id + Session Cache (5s) + AES-256-GCM Gemini Vault"]
    Auth -->|"RBAC + Onboarding Gate"| Services["Round 1–5 Services + State Machine + Knockout + Scoring + SSE Hub"]
    Services -->|"Parameterized Transactions (DB_POOL_MAX=45)"| DB["PostgreSQL (Migrations 001–014, 59 Tables)"]
    Services -->|"Out-of-Lock HTTP Calls"| AI["Gemini 2.5 / Cloudflare Workers AI / Groq / Ollama"]
    Services -->|"EXIF-Stripped WebP / WAV"| MediaStore["Private Uploads & ETag Memory Cache"]
```

### Frontend Routes & Components (`frontend/src/`)

| Route | Component | Allowed Roles | Interactive Controls & State Guards |
|---|---|---|---|
| `/login` | [LoginPage.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/LoginPage.tsx) | Public | Username/Passcode inputs, password visibility toggle, submit lock (`submitting`), `/display` link |
| `/onboarding/gemini` | [GeminiOnboardingPage.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/onboarding/GeminiOnboardingPage.tsx) | `TEAM` | Gemini 2.5 API key mask/toggle, AI Studio manual, live key verify/replace, R1 image capability probe, Cloudflare readiness check |
| `/display` | [ProjectorDisplay.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/display/ProjectorDisplay.tsx) | Public | `RoundIntroOverlay`, `RoundBriefingBoard`, `R1_REFERENCE_15S`, `R2_LIVE_CHAT`, `R3_EVIDENCE_REVEAL`, `R4_VILLAIN_REVEAL`, `R5_VAULT_BOARD`, leaderboard, fullscreen |
| `/app` | [ParticipantDashboard.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/ParticipantDashboard.tsx) | `TEAM` (`apiOnboardingCompleted`) | Round tabs/views: [Round1Workspace.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round1Workspace.tsx), [Round2UltronChat.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round2UltronChat.tsx), [Round3ForensicsLab.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round3ForensicsLab.tsx), [Round4VillainForge.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round4VillainForge.tsx), [Round5DoomsdayVault.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round5DoomsdayVault.tsx) |
| `/judge` | [BlindJudgePortal.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/judge/BlindJudgePortal.tsx) | `JUDGE` | [Round1JudgeConsole.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/judge/Round1JudgeConsole.tsx), [Round2JudgeConsole.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/judge/Round2JudgeConsole.tsx), [Round3JudgeConsole.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/judge/Round3JudgeConsole.tsx), R4 Judge Vote, [Round5JudgeConsole.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/judge/Round5JudgeConsole.tsx) |
| `/admin` | [AdminDashboard.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/admin/AdminDashboard.tsx) | `ADMIN`, `SUPER_ADMIN` | State launcher, Projector remote, R2 heats & AI gateway, Squad roster & onboarding summary, CMS ([CmsManager.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/admin/CmsManager.tsx), `Round1/2/3/5CmsPanel`) |
| `/super-admin` | [SuperAdminPanel.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/admin/SuperAdminPanel.tsx) | `SUPER_ADMIN` | Create/delete staff, Audited Score Override, Multiverse Comeback Restore, Hash-Chained Audit Integrity, Event Factory Reset (`KEEP_STAFF` / `WIPE_EVERYTHING`) |

### Backend Modules & Database (`backend/src/`, `database/migrations/`)
- **Route Groups:** `authRoutes.ts`, `onboardingRoutes.ts`, `eventRoutes.ts`, `mediaRoutes.ts`, `round1Routes.ts`, `round2Routes.ts`, `round3Routes.ts`, `round4Routes.ts`, `round5Routes.ts`, `adminRoutes.ts`, `superAdminRoutes.ts`.
- **Database Entities:** `59` tables across migrations `001`–`014` (`014_performance_indexes_v2.sql` adds 7 hot-path indexes).
- **Event State Machine Transitions:**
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

---

## C. Test Coverage Summary

| Test Domain | Execution / Suite | Executed | Passed | Failed | Skipped | Not Tested / Environmental Boundary |
|---|---|---:|---:|---:|---:|---|
| Unit Scoring & Validators | `tests/unit/scoringAndValidators.test.ts` | 4 | 4 | 0 | 0 | — |
| Gemini Onboarding & Vault | `tests/integration/geminiOnboarding.test.ts` | 5 | 5 | 0 | 0 | Live upstream Gemini quota probe stubbed in unit/staging |
| Round 1 Overhaul & Cloudflare | `round1Overhaul.test.ts` + `cloudflareRound1.test.ts` | 4 | 4 | 0 | 0 | Live Cloudflare image API credentials not configured in local staging |
| Round 2 Overhaul, Scale & Restore | `round2Overhaul.test.ts`, `round2ScaleAndBulk.test.ts`, `round2And3Restoration.test.ts` | 8 | 8 | 0 | 0 | Live multi-provider RPM throttling tested via mock HTTP 429s |
| Round 3 Bureau & Triage | `tests/integration/round3Bureau.test.ts` | 5 | 5 | 0 | 0 | — |
| Round 5 Vault Overhaul | `tests/integration/round5Vault.test.ts` | 4 | 4 | 0 | 0 | — |
| Adversarial Auth, State & Security | `qaAdversarialAudit.test.ts` + `fullPlatformSecurity.test.ts` + `qaProductionAudit2.test.ts` | 22 | 22 | 0 | 0 | — |
| Production TypeScript & Vite Build | `npm run build` (`tsc -p` + `tsc -b && vite build`) | 2 | 2 | 0 | 0 | — |
| Staging 300-VU Matrix & Single-NAT | `scripts/stagingLoadBenchmark.ts` (7 scenarios) | 7 | 7 | 0 | 0 | Executed on local `@electric-sql/pglite` WASM; standalone native Postgres TCP daemon not running on Windows host |
| 5-Round Rehearsal Under Load | `scripts/rehearsalStaging300.ts` (`150` BG VUs) | 1 | 1 | 0 | 0 | Re-run after final code edit (`0` 5xx/net/SQL errors, hash chain `200` rows valid) |
| Live Browser UI Audit | Chrome Browser Agent on `http://127.0.0.1:4198` (`1280x800` & `390x844`) | 7 routes | 7 | 0 | 0 | **Firefox & Edge:** NOT TESTED (Chrome engine used). Multi-tab localStorage inspection blocked by sandbox JS eval boundary |
| Native Backup/Restore (`pg_dump`) | — | 0 | 0 | 0 | 0 | **NOT TESTED** against Railway production DB directly in this cycle (safe read-only boundary) |

---

## D. Complete Bug Register

### Baseline Fixes Retained (`D-01`–`D-11`)
Prior baseline fixes verified intact via `qaAdversarialAudit.test.ts` and `fullPlatformSecurity.test.ts`: transaction rollback protection on failed login lockouts (`D-01`), `EMERGENCY_PAUSED` submission lock (`D-02`), R2 score reset invalidation (`D-03`/`D-04`), R4 idempotent Forge Villain (`D-05`), R1 locked judge score `409` (`D-06`), admin config validation + cache invalidation (`D-07`), public `/display` unauthenticated SSE fix (`D-08`), Admin/R1/R3 busy & retry guards (`D-09`), projector layout hints (`D-10`), and seed UPSERT fix (`D-11`).

### Newly Discovered & Remediated Defects (`QA2-BUG-01`–`QA2-BUG-07`)

| ID | Severity | Component | Reproduction & Actual Defect | Root Cause | Remediation & Verification |
|---|---|---|---|---|---|
| **QA2-BUG-01** | **HIGH** | [useAuth.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/hooks/useAuth.tsx) | Transient network drops or `502`/`503`/`429` during `window.focus` or snapshot changes logged users out to `/login`. | `refreshMe()` ran `setUser(null); setCsrfToken('');` unconditionally inside `catch`. | Updated `catch (err)` to clear auth only on explicit `ApiError` HTTP `401` or `403`. Built cleanly (`vite build`). |
| **QA2-BUG-02** | **HIGH** | [Round5DoomsdayVault.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round5DoomsdayVault.tsx) | (a) Double-clicking `Verify Chapter 01..04` sent duplicate wrong-attempt submissions applying double escalating cooldowns; (b) Gates 1–3/5 draft answers saved to `r5_squad_drafts` vanished on browser refresh. | Missing `submittingQId` lock, non-stable `Date.now()` idempotency key per click, and `loadState()` hydrated only Gate 4 draft arrays. | Added `submittingQId` + `tacticalBusy` state locks, `activeSubmitKeysRef`, and Gate 1–3/5 draft hydration from `res.drafts`. Rehearsal + build passed. |
| **QA2-BUG-03** | **MEDIUM** | [SuperAdminPanel.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/admin/SuperAdminPanel.tsx), [superAdminRoutes.ts](file:///C:/Users/tambi/Desktop/doomsday-main/backend/src/routes/superAdminRoutes.ts) | Double-clicking `Apply Override` could append the `+delta` override twice (`+30` instead of `+15`); `createStaff`/`restoreTeam` lacked `busy` locks. | Missing `busy` disable state and no backend `Idempotency-Key` support on `/super-admin/override-score`. | Added frontend `busy` locks + UUID `idempotencyKey` and bounded 30s backend idempotency cache; verified in `QA2-FIX-01`. |
| **QA2-BUG-04** | **MEDIUM** | [AdminDashboard.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/admin/AdminDashboard.tsx) | Invalid `Create Squad` submission displayed error while clearing all 4 form inputs (`form.reset()`). | `runAction()` caught errors silently and resolved void before unconditional `form.reset()`. | `runAction()` returns `Promise<boolean>`; `createTeam` resets form only when `ok === true`. Built cleanly. |
| **QA2-BUG-05** | **MEDIUM** | [Round4VillainForge.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/rounds/Round4VillainForge.tsx), [round4Service.ts](file:///C:/Users/tambi/Desktop/doomsday-main/backend/src/services/round4Service.ts) | Squads could overwrite `problemTitle`/`problemDescription` after `VOTING_OPEN` started; rapid double-click on Pitch/Vote sent duplicate requests. | `submitRound4Pitch()` `ON CONFLICT DO UPDATE` lacked `pitch_status === 'QUEUED'` check; UI lacked `submittingPitch`/`votingPitchId` locks. | Enforced `409 PITCH_LOCKED_AFTER_VOTING` post-`QUEUED` (`QA2-FIX-02` passes) and added UI disable locks. |
| **QA2-BUG-06** | **MEDIUM** | [App.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/App.tsx) | Uncaught component render exception unmounted the app cleanly into an empty viewport. | No React ErrorBoundary around `AuthedRoutes`. | Added `PortalErrorBoundary` with one-click recovery keeping auth session intact. Built cleanly. |
| **QA2-BUG-07** | **MEDIUM** | [geminiOnboardingService.ts](file:///C:/Users/tambi/Desktop/doomsday-main/backend/src/services/shared/geminiOnboardingService.ts), [GeminiOnboardingPage.tsx](file:///C:/Users/tambi/Desktop/doomsday-main/frontend/src/pages/onboarding/GeminiOnboardingPage.tsx) | Chrome QA found `/onboarding/gemini` displaying `CLOUDFLARE WORKERS AI (READY)` even when Admin Cloudflare credentials were missing (`CLOUDFLARE SETUP PENDING` on `/app`). | `getParticipantOnboardingStatus()` omitted `cloudflareConfigured`, and the badge hardcoded `(READY)`. | Returned `cloudflareConfigured: Boolean(cfCreds)` from backend and surfaced accurate `CLOUDFLARE SETUP PENDING` warning in UI. Rebuilt & verified (`12/12` Vitest + rehearsal). |

*(Note: Chrome live UI check also passed with `0` console errors, `0` uncaught exceptions, `0` HTTP 5xx errors, `0` horizontal overflow on both `1280x800` and `390x844` across all 7 portals before `QA2-BUG-07`; after `QA2-BUG-07` was fixed, `npm run build`, `52/52` Vitest suites, and `rehearsalStaging300.ts` all re-ran and passed.)*

---

## E. Security Assessment

- **Authentication & Passwords:** `argon2id` (`19456` KiB) outside DB transactions; `423 ACCOUNT_LOCKED` after repeated failures; `session_epoch` revocation; `httpOnly` + `sameSite: 'lax'` cookie with SHA-256 hashed DB tokens (`od_session`); `csrfMiddleware` checking `Origin` + `X-CSRF-Token`.
- **Encrypted Key Vault & Zero-Exposure:** `participant_gemini_keys` stores keys encrypted via `AES-256-GCM`; participant/admin/judge JSON endpoints and UI DOM omit plaintext `AIza...` strings (`geminiOnboarding.test.ts` + live rehearsal + Chromium UI confirmed).
- **Strict RBAC & Spoiler Isolation:** Verified server-side: unverified accounts blocked before dashboard/round APIs; `TEAM` blocked from Admin/Judge/Super Admin (`403`); Round 1 cross-team private media blocked (`403`); Round 3 `r3_answer_keys` omitted from participant endpoints; Round 3 OCC (`409`) & Designated Submitter enforcement (`403`); Round 4 post-vote pitch lock (`409`); Round 5 Chapter 3 `vault-aud-01` blocked (`403`) until Gate 3 unlocks; hash-chained `audit_logs` verified intact (`200` rows); Zod `.strict()` schemas reject mass assignment/extra fields (`422` verified in `QA2-SEC-01`).
- **Dependency Audit (`npm audit --omit=dev`):**
  - Backend: `2 high` (`sharp <=0.35.5-rc.1`, `zod <4.6.6`) — mitigated by Admin/AI-only image ingestion and `64kb` body limits + bounded Zod schemas.
  - Frontend: `1 moderate`, `1 high` (`react-router` / `react-router-dom`) — mitigated because application is CSR-only SPA with static route paths and zero user-supplied redirects.

---

## F. Data Integrity Assessment

- **Refresh & Navigation:** Round 1–5 saved states (`r1_generations`, `r2_challenge_responses`, `r3_answers`, `r3_bureau_team_workspaces`, `r5_team_progress`, and now `r5_squad_drafts` Gates 1–5) persist cleanly across reloads (`page.reload()` tested live on Round 1 + automated OCC/draft tests across R2/R3/R5). Unsaved local keystrokes in Round 1 Prompt Editor prior to clicking Generate are not stored in `localStorage`/`sessionStorage` (acceptable minor UX trade-off; once submitted/generated, prompts persist server-side).
- **Concurrency & Idempotency:** R1 final submit (`409`), R1 image quota reservation, R2 challenge runs, R3 OCC (`expectedVersion` -> `409`), R4 single vote per user + post-vote pitch lock, R5 Gate 5 atomic Champion (`1` Champion under concurrent race), and Super Admin score overrides (`Idempotency-Key`) prevent duplicate/partial corruption.

---

## G. Concurrency Assessment

- **Staging Capacity Verified (`scripts/stagingLoadBenchmark.ts`, `7` scenarios):**
  - `10 VUs`: `204` reqs, `0` errors (`0.00%`), `p95=495.0 ms`
  - `100 VUs`: `2,017` reqs, `0` errors (`0.00%`), `-25.5%` SQL queries
  - `200 VUs` Peak: `4,034` reqs, `0` errors (`0.00%`), `197/197` R4 votes
  - `300 VUs` Target: `6,050` reqs, `300/300` logins, `75/75` R1 locks, `297/297` R4 votes, `0` errors (`0.00%`)
  - `300 VUs` Burst: `2,153` reqs, `300/300` logins, `0` errors (`0.00%`)
  - `200 VUs` Endurance: `6,256` reqs, `0` errors (`0.00%`), heap settled `91.0 -> 59.0 MB`
  - `200 VUs` Single-NAT (`10.99.0.1`): `4,034` reqs, `0` login `429` blocks, `0` errors (`0.00%`)
- **Full 5-Round Rehearsal Under Concurrent Background Load (`scripts/rehearsalStaging300.ts`):** `150` polling VUs (`900` requests) + 5 full round squads + Staff roles executed end-to-end post-final-edits with `0` server/network/SQL errors (`2,886` SQL queries, `avg 1.48 ms`, `0` slow queries).

---

## H. Regression Assessment

After the final source edit (`geminiOnboardingService.ts` & `GeminiOnboardingPage.tsx`):
- `npm --prefix backend run build` (`tsc -p tsconfig.json`): **PASSED** (exit `0`)
- `npm --prefix frontend run build` (`tsc -b && vite build`, `1,613` modules): **PASSED** (`7.74s`, exit `0`)
- `npm test` (Vitest `v2.1.9`): **12 / 12 test files passed (`52 / 52` tests, `0` failed, `0` skipped)**
- `scripts/rehearsalStaging300.ts`: **PASSED** (`rehearsalPassed: true`, `0` background or rehearsal errors, `auditChainValid: true`)

---

## I. Outstanding Risks & Unverified Boundaries

1. **In-Process PGlite Staging vs Railway Production PostgreSQL:** Automated Vitest, load benchmarks, and staging rehearsals ran against `@electric-sql/pglite` WASM + mocked Gemini HTTP (`15 ms`). Production Railway PostgreSQL performance (`DB_POOL_MAX=45`) and real external AI quota behavior under live event traffic depend on provisioned cloud compute (`>= 2 vCPU / 2 GB RAM` recommended) and live API plan tiers.
2. **Cross-Browser Coverage:** Verified interactively on Google Chrome (`1280x800` and `390x844`); Mozilla Firefox and Microsoft Edge were **NOT TESTED** independently in this cycle (standard Chromium/WebKit Tailwind + standard React 18 SPA code paths used).
3. **Production Backup Execution & Live Smoke Check:** Native `pg_dump` / Railway DB restore (`scripts/backupDb.sh`) was **NOT TESTED** against live production to avoid touching live state. Must be verified alongside migration `014` after deploying to Railway.
4. **Deferred Major Package Upgrades:** `sharp`, `zod`, and `react-router-dom` advisories remain mitigated at runtime; plan major-version upgrades in a post-event maintenance window.

---

## J. Production-Readiness Decision

### **VERDICT: `READY FOR CONTROLLED REHEARSAL`**

All code-level security boundaries, critical gameplay mechanics across Rounds 1–5, concurrency locks, error recovery guards, production builds, `52/52` automated tests, 300-VU staging stress tests, and 5-round end-to-end rehearsal under load pass with zero unresolved Critical or High software defects. Before opening live doors to 150–200 attendees, deploy `perf/production-hardening-300vu`, scale Railway compute (`>= 2 vCPU / 2 GB RAM`), confirm Cloudflare/Gemini keys and migration `014`, verify `pg_dump` backup cleanly, and run a 5-squad controlled smoke rehearsal on the live Railway URL.
