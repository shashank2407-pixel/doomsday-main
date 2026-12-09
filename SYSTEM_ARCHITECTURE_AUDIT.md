# SYSTEM ARCHITECTURE AUDIT — OPERATION DOOMSDAY

**Audit Date:** 2026-12-08  
**Target Capacity:** 150–200 expected participants (validated engineering ceiling: **300 concurrent virtual users**)  
**Runtime Baseline Observed:** Node.js `v24.18.1` (`UV_THREADPOOL_SIZE=8`), PostgreSQL `18.6`, Caddy reverse proxy (`Caddyfile`), 8 CPU cores, 7.1 GiB RAM.

---

## 1. High-Level Topology

```
[150–200 (tested to 300) Participant Browsers + Projector /display + Judge/Admin]
                                 │
                                 ▼
                    [Caddy Reverse Proxy (:8080)]
              ├── /api/*          ─► Express API (127.0.0.1:4000, keepAlive 65s, backlog 2048)
              ├── /public-media/* ─► Static files (./uploads/public, Cache-Control max-age=86400)
              └── /*              ─► Built React SPA (./frontend/dist)
                                 │
                                 ▼
                  [Express 4.21 + TypeScript Backend]
              ├── Helmet CSP / CORS / 64KB JSON cap / Request ID
              ├── NAT-safe Token-Bucket Rate Limiters (bounded Map <= 10,000 keys)
              ├── Argon2id Auth + Session Cache (4s TTL + in-flight coalescing)
              ├── Coalesced Public State Snapshot Cache (1s TTL) + SSE Hub
              └── PostgreSQL Pool (DB_POOL_MAX=45, statement_timeout=8000ms)
                                 │
                                 ▼
                [PostgreSQL 18.6 (ACID Transactions + Advisory Locks)]
```

---

## 2. Frontend Architecture (`frontend/`)

- **Stack:** React `18.3.1`, React Router DOM `6.28.1`, Vite `6.0.5` (built `v6.4.6`), Tailwind CSS `3.4.17`, Lucide React `0.468.0`, `react-zoom-pan-pinch` `3.6.1`.
- **Production Bundle (`vite build`):** 1,604 modules → `dist/index.html` (1.86 kB), CSS (45.58 kB / 8.34 kB gzip), JS (444.75 kB / 121.39 kB gzip).
- **Primary Routes (`frontend/src/App.tsx`):**
  - `/login` — Shared login entry point (`LoginPage`).
  - `/display` — Unauthenticated public projector portal (`DisplayRoute`), restricted to safe public state and scene-gated `/api/v1/media/display/:assetId` assets.
  - `/app` — Participant console (`ProtectedRoute` `['TEAM']`, `ParticipantDashboard`), hosting Rounds 1–5 live views.
  - `/judge` — Blind Judge scoring portal (`ProtectedRoute` `['JUDGE']`, `BlindJudgePortal`), rendering all round tabs including Round 1 blind rubric, Round 3 review, and Round 4 vote queue.
  - `/admin` — Operations Console (`ProtectedRoute` `['ADMIN', 'SUPER_ADMIN']`, `AdminDashboard`) with team/heat/CMS/purge/reset controls.
  - `/super-admin` — Emergency Override, staff/account lifecycle, audit chain verifier, and factory reset (`ProtectedRoute` `['SUPER_ADMIN']`, `SuperAdminPanel`).

---

## 3. Backend API & Middleware (`backend/src/`)

- **Express App (`backend/src/app.ts`):**
  - `trust proxy = 1` for X-Forwarded-For accuracy behind Caddy.
  - `helmet` Content-Security-Policy (`defaultSrc 'self'`, `scriptSrc 'self'`, `objectSrc 'none'`, `frameAncestors 'none'`).
  - `express.json({ limit: '64kb' })`, `cookie-parser`, `cors({ origin: env.FRONTEND_ORIGIN, credentials: true })`, `csrfMiddleware`.
- **Route Modules (`backend/src/routes/`):**
  - `authRoutes.ts` (`/api/v1/auth`: login, logout, `/me`).
  - `eventRoutes.ts` (`/api/v1`: `/event/state`, `/time`, `/sse/event`, `/sse/display`, `/event/display-pulse`, `/event/r3-reveal`, `/event/r5-board`).
  - `mediaRoutes.ts` (`/api/v1/media`: `/display/:assetId`, `/private/:assetId` with ETag, 5s metadata cache + 15s <=256KB buffer cache + in-flight request coalescing).
  - `round1Routes.ts`, `round2Routes.ts`, `round3Routes.ts`, `round4Routes.ts`, `round5Routes.ts` (participant & judge endpoints).
  - `adminRoutes.ts` & `superAdminRoutes.ts` (round controls, CMS, purge/reset, scoring overrides).
- **Concurrency & Threading (`backend/src/index.ts`):**
  - `UV_THREADPOOL_SIZE=8` matches the 8-core CPU for concurrent Argon2id login verification and `sharp` WebP media processing.
  - HTTP server configured with listen backlog `2048`, `keepAliveTimeout = 65_000`, `headersTimeout = 66_000`, `requestTimeout = 30_000` (exceeding Caddy idle timeout to prevent `502` resets).

---

## 4. Database Schema & Migrations (`database/migrations/`)

- **Engine & Pool (`backend/src/db/pool.ts`):** PostgreSQL `18.6`, `pg.Pool` (`max = DB_POOL_MAX || 45`, `idleTimeoutMillis = 30_000`, `connectionTimeoutMillis = 10_000`, `statement_timeout = 8_000`).
- **28 Core Tables (`001`–`005`):**
  - **Core/Auth:** `schema_migrations`, `event_state`, `roles`, `teams`, `team_members`, `users`, `sessions`, `uploaded_assets`, `rounds`, `round_participation`.
  - **Round 1:** `r1_submissions`, `r1_ai_jobs`, `r1_judge_scores`.
  - **Round 2:** `r2_heats`, `r2_chat_sessions`, `r2_chat_messages`.
  - **Round 3:** `r3_dossiers`, `r3_images`, `r3_answer_keys`, `r3_submissions`, `r3_answers`.
  - **Round 4:** `r4_villain_tiers`, `r4_pitches`, `r4_votes`.
  - **Round 5:** `r5_gates`, `r5_questions`, `r5_team_progress`, `r5_doom_decrees`, `r5_tactical_state`.
  - **Ledger & Audit:** `score_entries` (append-only via `supersedes_entry_id`), `audit_logs` (hash-chained via `pg_advisory_xact_lock(900001)`).
- **Performance Indexes (`004_performance_indexes.sql`):**
  - `idx_score_entries_supersedes`, `idx_r2_messages_session_id`, `idx_r2_sessions_heat_status`, `idx_r3_answers_sub_img`, `idx_r3_images_dossier_active`, `idx_r4_votes_pitch`, `idx_teams_status`.

---

## 5. External AI & Operational Fallback Design

- `backend/src/config/env.ts` supports Gemini (`gemini-2.5-flash-lite`), Groq (`llama-3.1-8b-instant`), Ollama (`llama3.2:3b`), and `simulation` fallback for Round 2 Ultron chat, plus `local_gpu`, `cloudflare`, `pollinations`, and `manual` upload fallback for Round 1 image generation.
- Round 2 calls external AI providers **outside** PostgreSQL transaction locks (`round2Service.ts`) so slow LLM calls never hold DB connections.
- Staging load benchmarks execute external AI steps in deterministic `simulation` / `manual` modes (`scripts/loadServerRunner.ts`) so database, concurrency, locking, caching, and HTTP delivery behavior are measured without external network rate-limit noise.
