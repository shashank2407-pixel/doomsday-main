# SYSTEM ARCHITECTURE AUDIT — OPERATION DOOMSDAY

**Audit Date:** 2026-12-12  
**Branch:** `perf/production-hardening-300vu` (branched from `main` commit `d29cc6a`)  
**Target Capacity:** 150–200 expected participants across ~50–75 squads, with **300 concurrent virtual users (VUs)** engineering ceiling  
**Host Runtime Verified:** Node.js `v24.18.0` (`UV_THREADPOOL_SIZE=8`), Vite `6.4.6` / React `18.3.1`, Express `4.21.2`, Sharp `0.33.5`, PostgreSQL migrations `001`–`014` executed on in-process `@electric-sql/pglite` during automated regression and staging load testing.

---

## 1. High-Level Topology

```
[150–200 (validated to 300) Participant Browsers + /display Projector + Judge/Admin]
                                 │
                                 ▼
         [Railway Edge / Caddy Reverse Proxy (:8080 -> :4000)]
           ├── /api/*          ─► Express 4.21 Backend (backlog 2048, keepAlive 65s)
           ├── /public-media/* ─► Static files (./uploads/public, Cache-Control)
           └── /*              ─► Built React SPA (./frontend/dist, 1,613 modules)
                                 │
                                 ▼
                   [Backend Application Layer]
           ├── Helmet CSP / CORS / 64KB JSON limit / X-Request-Id
           ├── Bounded NAT-safe Token-Bucket Rate Limiters (max 10,000 keys)
           ├── Argon2id Auth + Session Cache (5s TTL, max 4000, in-flight coalescing)
           ├── AES-256-GCM Encrypted Per-Participant Gemini Vault
           ├── Coalesced Public State Snapshot Cache (1s TTL) + SSE Hub (cap 1200)
           └── PostgreSQL Pool (DB_POOL_MAX=45, statement_timeout=8000ms)
                                 │
                                 ▼
      [PostgreSQL (Migrations 001–014) + External AI Providers (Gemini / Cloudflare / Groq / Ollama)]
```

---

## 2. Frontend Architecture (`frontend/`)

- **Build Output (`npm --prefix frontend run build`):** `tsc -b && vite build` bundles `1,613` modules into `dist/index.html` (`1.86 kB`), `dist/assets/index-CeyUwnR3.css` (`53.23 kB` / `9.55 kB` gzip), and `dist/assets/index-Bb51pzdY.js` (`715.58 kB` / `182.50 kB` gzip) in `6.86s`.
- **Primary Portals:**
  - `/login` — Shared login entry point (`LoginPage`).
  - `/onboarding` — Mandatory Google Gemini 2.5 API key submission & server-side verification flow (`POWER UP YOUR ACCESS`).
  - `/display` — Unauthenticated public projector portal, restricted strictly to sanitized public state, display pulse metrics, and scene-gated `/api/v1/media/display/:assetId` assets.
  - `/app` — Participant Command Console (`TEAM` role + `apiOnboardingCompleted`), hosting Rounds 1–5 live interfaces (`Round2UltronChat.tsx`, `Round3ForensicsLab.tsx`, `Round5DoomsdayVault.tsx`, plus jittered fallback polling intervals `0–1500 ms` alongside SSE).
  - `/judge` — Blind Judge scoring portal (`JUDGE` role) with blind aliases, Round 1 scoring rubric + bonus awards, Round 2 calibration/overrides, Round 3 Bureau/Triage scoring, and Round 5 console.
  - `/admin` & `/super-admin` — Event state transitions, squad roster & onboarding status monitoring (masked, zero plaintext keys), CMS configuration & preview, knockout finalization, factory reset, and cryptographic audit hash-chain verifier.

---

## 3. Backend API, Concurrency & State Layer (`backend/src/`)

- **Express App (`backend/src/app.ts`):** `trust proxy = 1`, `helmet` CSP (`defaultSrc 'self'`, `scriptSrc 'self'`, `objectSrc 'none'`, `frameAncestors 'none'`), `express.json({ limit: '64kb' })`, `cookie-parser`, `cors` with credentials, and `csrfMiddleware`.
- **HTTP Server Hardening (`backend/src/index.ts`):** `UV_THREADPOOL_SIZE=8`, `listen` backlog `2048`, `keepAliveTimeout = 65_000`, `headersTimeout = 66_000`, `requestTimeout = 30_000`, SSE connection cap `1200` (`sseHubService.ts`).
- **Route Modules (`backend/src/routes/`):**
  - `authRoutes.ts` (`/api/v1/auth`: login, logout, `/me`).
  - `onboardingRoutes.ts` (`/api/v1/onboarding`: participant Gemini key verification & status without credential echo).
  - `eventRoutes.ts` (`/api/v1/event/state`, `/time`, `/sse/event`, `/sse/display`, `/event/display-pulse`, `/event/leaderboard/:roundId`).
  - `mediaRoutes.ts` (`/api/v1/media/display/:assetId`, `/private/:assetId`: `ETag`/`304`, 30s metadata + 15s up to `1.5 MB` × `80` in-memory buffer cache, single SQL metadata + R1 ownership query, in-flight coalescing).
  - `round1Routes.ts` (`round1OverhaulService.ts` + `round1Service.ts`), `round2Routes.ts` (`round2OverhaulService.ts` + `round2Service.ts`), `round3Routes.ts` (`round3Service.ts` + `round3BureauService.ts` + `round3ForensicAssets.ts`), `round4Routes.ts` (`round4Service.ts`), `round5Routes.ts` (`round5Service.ts` + `round5OverhaulService.ts` + `round5MediaAssets.ts`), `adminRoutes.ts`, `superAdminRoutes.ts`.
- **Background Sweepers:**
  - `startRound3DeadlineSweeper()` (2s interval, short-circuits via `getPublicEventSnapshot()` with 0 DB queries when Round 3 is not `ACTIVE` or deadline not expired).
  - `autoFinalizeExpiredRound5Runs()` (5s interval, pre-checks snapshot `closes_at` before running DB lock logic).

---

## 4. Database Schema & Migrations (`database/migrations/`)

- **Migrations `001` through `014`:**
  - `001_complete_schema.sql` – `005_admin_purge_guard.sql`: Core RBAC, teams, sessions, rounds, legacy Round 1–5 tables, append-only `score_entries`, hash-chained `audit_logs`, base indexes (`004`), and purge guard (`005`).
  - `006_gemini_onboarding.sql`: `participant_gemini_keys` encrypted key vault & onboarding flags.
  - `007_round1_overhaul.sql` & `008_cloudflare_image_provider.sql`: `r1_generation_sessions`, `r1_generations`, `r1_ai_chat_messages`, `r1_bonus_point_awards`, and Cloudflare Workers AI provider config/fallback columns.
  - `009_round2_overhaul.sql`: `r2_challenges`, `r2_team_runs`, `r2_challenge_responses`, `r2_challenge_ai_turns`, `r2_ai_evaluations`, `r2_judge_evaluations`, `r2_judge_score_audits`.
  - `010_round3_bureau.sql`: `r3_bureau_cases`, `r3_bureau_evidence`, `r3_bureau_team_workspaces` (OCC versions), `r3_bureau_ai_conversations` (private per `user_id`), `r3_bureau_submissions`, `r3_bureau_ai_grading_jobs`, `r3_bureau_judge_audits`.
  - `011_round5_vault_overhaul.sql`, `012_master_content_redesign.sql`, `013_restore_r2_r3_original_gameplay.sql`: `r5_squad_drafts`, `r5_ai_tutor_turns`, `r5_idempotency_keys`, unified master challenge/case/chapter content, `r2_challenge_breach_states`, and `r2_challenge_breach_turns`.
  - `014_performance_indexes_v2.sql` *(added in this hardening pass)*: 7 safe `IF NOT EXISTS` partial/composite indexes on `sessions`, `r1_generations`, `r1_submissions`, `r2_challenge_breach_states`, `r5_ai_tutor_turns`, and `score_entries`.

---

## 5. External AI Architecture & Staging Scope Boundaries

- **Round 1 Image Generation:** Supports per-participant `gemini-2.5-flash-image` via encrypted `participant_gemini_keys`, Admin-configured Cloudflare Workers AI (`CF_ACCOUNT_ID` / `CF_API_TOKEN`), or `auto` fallback, executed outside DB locks with atomic quota reservation/reconciliation (`r1_generation_sessions`).
- **Round 2–5 AI Copilots / Tutors:** Executed outside SQL transaction locks with multi-tier rate limits (`authUser` + squad + team-level quotas) and prompt-injection guards.
- **Staging Boundary Notice:** All automated tests (`vitest`), 7-scenario load benchmarks (`scripts/stagingLoadBenchmark.ts`), and the 5-round rehearsal under concurrent load (`scripts/rehearsalStaging300.ts`) run against an isolated single-process Node server backed by `@electric-sql/pglite` (in-process PostgreSQL WASM engine) and a deterministic `15 ms` HTTP mock for `generativelanguage.googleapis.com` so no external API quotas or live production databases (`doomsday-web-production.up.railway.app`) are touched.
