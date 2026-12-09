# Load Testing & Performance Engineering Audit — Operation Doomsday

**System Audited:** Operation Doomsday — The Multiverse Showdown  
**Target Capacity:** 150–200 expected participants, **300 concurrent buffered sessions** (+ staff & projector displays), Spike (320), Stress (350–400)  
**Test Methodology:** Real Express HTTP/1.1 + SSE server ([loadServerRunner.ts](file:///home/hars_ha31/Downloads/doomsday/scripts/loadServerRunner.ts)) connected to PostgreSQL 16 isolated schema (`staging_load`) driven by stateful realistic virtual users ([loadSuite.ts](file:///home/hars_ha31/Downloads/doomsday/scripts/loadSuite.ts))  

---

## 1. Executive Verdict

**Production HTTP/DB Capacity Status:** **VERIFIED FOR 300 BUFFERED CONCURRENT SESSIONS (AND TESTED TO 400 PEAK STRESS WITH 0% HTTP ERRORS & 0 LOST SUBMISSIONS)** under single-node local/VPS deployment when running built production bundles behind Caddy with external AI in `local_gpu` / `ollama` / `simulation` / manual fallback modes.

| Optimization Stage | Max Concurrent Users @ 0% Errors | Login Failure Wall | 300-User Error Rate | 300-User R1 Submit p95 | 300-User R1 Ref Image p95 | Lost Submissions |
|---|---:|---:|---:|---:|---:|---:|
| **Baseline (Unmodified)** | **25** (fails at ~55) | **53–55 users** (pool timeout) | **29.56%** (83.67% login err) | `223.7 ms` (only 49 logged in) | `27.7 ms` (49 users) | 0 of 49 |
| **Pass 1** *(Transaction decoupling, indexes, pool=45, caches, NAT limiter)* | **150** (`0.04%` at 200) | **288–300** (15s Argon2 timeout) | **0.40%** (12 timeouts) | `403.7 ms` | `47.0 ms` (`4521 ms` at 400) | 0 of 288 |
| **Pass 2 (Final)** *(+ OWASP Argon2id `19456 KiB/t=2`, media promise coalescing)* | **400+** (all tested levels) | **> 400** (not hit at 400) | **0.00%** (0 of 3,646 reqs) | **`435.1 ms`** | **`41.3 ms`** (`35.8 ms` at 400) | **0 of 300 (0 of 400)** |

> [!IMPORTANT]
> **Critical Scope Caveat on External AI APIs:** Live load runs set `TEXT_AI_PRIMARY=simulation` and `IMAGE_AI_PROVIDER=manual` so automated tests do not exhaust external Gemini/Groq API quotas or require a live GPU server. Under live event load, **Round 2 chat** and **Round 1/4 image generation** depend on external AI quotas (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OLLAMA_BASE_URL`, `CF_API_TOKEN`, or `LOCAL_IMAGE_API_URL`) — see Section 6 and [EVENT_CAPACITY_AND_DEPLOYMENT_PLAN.md](file:///home/hars_ha31/Downloads/doomsday/EVENT_CAPACITY_AND_DEPLOYMENT_PLAN.md).

---

## 2. Host & Infrastructure Audit

Inspected live runtime environment on `/home/hars_ha31/Downloads/doomsday`:

- **Hardware:** 8 CPU cores, 7.1 GiB RAM (~2.4 GiB free headroom at rest), 4.0 GiB swap, 446 GiB free disk.
- **Runtime & Database:**
  - Node.js `v24.18.1` (single-process Express in [index.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/index.ts), `app.ts` JSON limit `64kb`, `trust proxy = 1`).
  - PostgreSQL 16 (`operation_doomsday` DB, role `doomsday_app` non-superuser): `max_connections = 100`, `shared_buffers = 128MB`.
  - Reverse proxy: Caddy (`/usr/bin/caddy`) configured via [Caddyfile](file:///home/hars_ha31/Downloads/doomsday/Caddyfile) on `:8080` with `zstd gzip` compression, SSE `flush_interval -1`, and direct static serving for `./frontend/dist` and `./uploads/public`.
- **External AI Service Timeouts Configured in Code:**
  - Gemini (`geminiAdapter.ts`): `12s` abort timeout
  - Groq (`groqAdapter.ts`): `10s` abort timeout
  - Ollama (`ollamaAdapter.ts`): `18s` abort timeout
  - Image Worker (`imageWorkerAdapter.ts`): Cloudflare `30s`, Local GPU `45s`, automatic `FALLBACK_REQUIRED` queue status when unreachable.

---

## 3. Load Testing Tool Selection & Harness Architecture

| Tool Evaluated | Available on Host | Verdict | Rationale |
|---|---|---|---|
| **Node.js Native Harness** ([loadSuite.ts](file:///home/hars_ha31/Downloads/doomsday/scripts/loadSuite.ts)) | **Yes** (`node v24` + `tsx`) | **Selected Primary** | Handles cookie jars + CSRF `x-csrf-token` headers + unique `x-idempotency-key` UUIDs + persistent HTTP SSE streams + direct SQL persistence verification against PostgreSQL in one reproducible npm command. |
| **Locust** ([tests/load/locustfile.py](file:///home/hars_ha31/Downloads/doomsday/tests/load/locustfile.py)) | `locust` not installed globally | **Included Secondary** | Authored for distributed multi-machine testing on Linux/cloud hosts if `pip install locust` is later used (`locust -f tests/load/locustfile.py`). |
| `k6` / `artillery` / `wrk` / `ab` | Not installed | Not selected | Either unavailable offline without installation (`k6`/`artillery`) or stateless HTTP-only (`ab`/`wrk`) unable to track CSRF/cookie/SSE/SQL assertions cleanly. |

### Safety Guarantee (No Live Data Contamination)
[loadServerRunner.ts](file:///home/hars_ha31/Downloads/doomsday/scripts/loadServerRunner.ts) binds PostgreSQL via `?options=-c%20search_path%3Dstaging_load` and writes temporary Sharp WebP media to `/tmp/doomsday_load_uploads`. After every suite execution, `finally` kills the staging server, executes `DROP SCHEMA IF EXISTS staging_load CASCADE`, and deletes `/tmp/doomsday_load_uploads`.

---

## 4. Realistic Event Workload Model

Every test run in [loadSuite.ts](file:///home/hars_ha31/Downloads/doomsday/scripts/loadSuite.ts) executes an authentic competition lifecycle per virtual participant (`N` teams + Admin + Super Admin + Judge + Projector `/display`):
1. **Concurrent Login Burst:** `N` squads POST `/api/v1/auth/login`, store `od_session` HTTP-only cookies + CSRF tokens.
2. **Real-Time SSE & Dashboard Sync:** All logged-in squads open persistent `/api/v1/sse/event` streams and call `GET /api/v1/event/state` + `GET /api/v1/time`.
3. **Round 1 Reference Reveal & Simultaneous Prompt Lock Spike:** Admin switches `/display` scene to `R1_REFERENCE_15S`; all `N` squads fetch `/api/v1/media/display/:assetId`, simultaneously submit `POST /api/v1/round1/submission` (plus ~15% idempotent double-click retries and 10% conflicting overwrite checks expecting `409`), while Admin/Judge/Display hit `/admin/teams`, `/event/display-pulse`, and `/round1/judge/entries`.
4. **Round 3 Multi-Image Forensic Burst:** All `N` squads open `/api/v1/round3/dossiers`, fetch **4 WebP evidence images each** (`4 × N` media requests), save drafts, and execute a simultaneous `/api/v1/round3/lock` spike.
5. **Single-NAT Stress Simulation (`--single-nat=1`):** Simulates all 300 participants sharing one campus Wi-Fi NAT public IP (`X-Forwarded-For: 10.99.0.1`) so IP rate-limit exhaustion bugs are caught before event day.
6. **Endurance Mode (`--mode=endurance --duration=30`):** 200 logged-in squads continuously poll `/event/state`, `/event/leaderboard/1`, and `/event/display-pulse` for >30s while measuring RSS, V8 heap, and PostgreSQL pool health.

---

## 5. Bottlenecks Identified & Fixes Applied

### Bottleneck A — CPU-Bound `argon2.verify()` Inside PostgreSQL Transaction (Critical)
- **Baseline Symptom:** At 75+ concurrent logins, server hit a hard wall at **53–55 users** (`29.33%` error at 75, `83.67%` error at 300).
- **Root Cause:** [authService.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/shared/authService.ts) previously wrapped `SELECT ... -> argon2.verify() -> UPDATE/INSERT sessions` inside `withTransaction()`. Each `argon2id` check occupied a PostgreSQL connection for ~100–300ms on a small `max: 15` pool with `3000ms` connection timeout and default `UV_THREADPOOL_SIZE=4`.
- **Fix:**
  1. Decoupled user read and `argon2.verify()` outside the PostgreSQL transaction; only the fast failure/session write runs atomically inside `withTransaction()`.
  2. Raised `pool.max` to `45` (configurable via `DB_POOL_MAX`), `connectionTimeoutMillis: 10_000`, `statement_timeout: 8_000` in [pool.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/db/pool.ts).
  3. Set `UV_THREADPOOL_SIZE=8` in [index.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/index.ts).
  4. Tuned `hashPassword()` in [authService.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/services/shared/authService.ts) to **OWASP Argon2id standard (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`)**, cutting 400 simultaneous logins from >15s timeouts to `3,958.7 ms` p95 with `0%` errors. Existing stored hashes remain compatible because `argon2.verify()` reads cost parameters from the PHC string.

### Bottleneck B — Cold-Cache Thundering Herd on `/media/display/:assetId` & `/event/*`
- **Pass 1 Symptom:** At 350–400 concurrent users fetching the Round 1 reference image simultaneously on cold cache, `r1_ref_image` p95 degraded from `47 ms` (300 users) to `2,084.2 ms` (350) and `4,521.3 ms` (400).
- **Root Cause:** Hundreds of requests entered `loadAssetMeta()` and `fsp.readFile()` in parallel before the first request completed and populated `assetBufferCache`.
- **Fix:**
  1. Added `assetMetaCache` (5s TTL, max 300), small asset buffer cache (`<=256 KB`, 15s TTL, max 60), ETag/`304 Not Modified`, and **in-flight promise coalescing** (`inFlightMeta`, `inFlightBuffers`) in [mediaRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/mediaRoutes.ts).
  2. Result: At 400 concurrent users, `r1_ref_image` p95 dropped to **`35.8 ms`**.
  3. Added 1s read-through coalesced snapshot caches (explicitly cleared on `onSnapshotInvalidate`) in [eventRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/eventRoutes.ts) plus 1.5s bounded `sessionCache` (invalidated on logout/epoch bump) in [authMiddleware.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/middleware/authMiddleware.ts).

### Bottleneck C — Campus Wi-Fi Single-NAT Rate-Limit Exhaustion
- **Root Cause:** Rate limiters keyed solely by `req.ip` would throttle an entire 200-seat auditorium sharing 1 campus NAT IPv4 address.
- **Fix:** Added `keyBy: 'sessionOrIp'` in [rateLimitMiddleware.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/middleware/rateLimitMiddleware.ts) (keying authenticated reads on the SHA prefix of `od_session`), applied `natSafeReadLimiter` (`capacity: 300, refillPerSec: 40`) to `/event/state`, `/event/leaderboard/:roundId`, and `/event/display-pulse`, raised `loginBackstopLimiter` to `capacity: 1200, refillPerSec: 40` in [authRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/authRoutes.ts), while keeping per-IP flood protection intact on unauthenticated `/time` and `/auth/login`.

### Bottleneck D — Database Indexes, HTTP Keep-Alive & Background Tab Polling
- Added [004_performance_indexes.sql](file:///home/hars_ha31/Downloads/doomsday/database/migrations/004_performance_indexes.sql) with 7 partial/composite indexes (`idx_score_entries_supersedes`, `idx_r2_messages_session_id`, `idx_r2_sessions_heat_status`, `idx_r3_answers_sub_img`, `idx_r3_images_dossier_active`, `idx_r4_votes_pitch`, `idx_teams_status`).
- Raised Node HTTP server `keepAliveTimeout = 65_000`, `headersTimeout = 66_000`, `requestTimeout = 30_000` in [index.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/index.ts) (prevents 502 resets behind Caddy) and capped `MAX_SSE_CLIENTS = 1200` in [eventRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/eventRoutes.ts).
- Added `!document.hidden` guards on polling timers in `Round2UltronChat.tsx`, `Round4VillainForge.tsx`, `Round5DoomsdayVault.tsx`, and added a live `/api/v1/health` telemetry badge (`DB`, `SSE`, `Pool`, `RSS`) in [AdminDashboard.tsx](file:///home/hars_ha31/Downloads/doomsday/frontend/src/pages/admin/AdminDashboard.tsx).

---

## 6. Observed Test Matrix: Baseline vs Final Pass 2

### 6.1 Multi-Level Ramp & Stress Matrix (All Verified on Real Postgres 16)

| Level | Simulated Concurrent Users | Reqs | RPS | Overall p95 (Before → Final) | Login p95 (Before → Final) | R1 Submit p95 (Final) | R3 Image p95 (Final) | R3 Lock p95 (Final) | Error Rate (Before → Final) | Lost Subs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Baseline** | 25 | 307 | 406.7 | 1113.0 ms → **249.2 ms** | 1987.5 ms → **294.3 ms** | 68.3 ms | 64.7 ms | 32.6 ms | 0.00% → **0.00%** | 0 / 25 |
| **Moderate** | 75 | 914 | 649.1 | 3043.2 ms → **399.7 ms** | 3824.4 ms → **830.3 ms** | 131.6 ms | 40.6 ms | 86.3 ms | 3.29% → **0.00%** | 0 / 75 |
| **Expected** | 150 | 1,825 | 724.3 | 3059.3 ms → **696.2 ms** | 3449.5 ms → **1556.1 ms** | 225.4 ms | 143.0 ms | 153.3 ms | 12.40% → **0.00%** | 0 / 150 |
| **Max Expected** | 200 | 2,432 | 743.9 | 3057.5 ms → **907.6 ms** | 3276.4 ms → **2060.1 ms** | 288.0 ms | 203.0 ms | 189.1 ms | 17.77% → **0.00%** | 0 / 200 |
| **Buffered Target** | **300** | **3,646** | **670.4** | 3122.3 ms → **1379.2 ms** | 3182.1 ms → **3207.5 ms** | **435.1 ms** | **358.1 ms** | **216.2 ms** | 29.56% → **0.00%** | **0 / 300** |
| **Stress** | 350 | 4,253 | 696.5 | 3178.6 ms → **1681.8 ms** | 3182.8 ms → **3739.1 ms** | 483.3 ms | 1080.4 ms | 200.2 ms | 32.43% → **0.00%** | 0 / 350 |
| **Peak Stress** | **400** | **4,861** | **748.7** | 3160.1 ms → **1650.3 ms** | 3173.0 ms → **3958.7 ms** | **539.3 ms** | **1151.8 ms** | **215.8 ms** | 33.96% → **0.00%** | **0 / 400** |

### 6.2 Spike, Single-NAT & Sustained Endurance Results (Final Pass 2)

| Scenario | Parameters | Reqs | Error Rate | Key Latencies | Server Resource Stability | Data Integrity |
|---|---|---:|---:|---|---|---|
| **Campus Wi-Fi Single-NAT (300)** | 300 users via IP `10.99.0.1` | 3,646 | **0.00%** (`0` 429s) | Overall p95 `2123.5 ms`, R1 Submit p95 `455.1 ms`, R1 Img p95 `63.7 ms`, R3 Lock p95 `190.8 ms` | `RSS 328.4 MB`, `heap 44.3 MB`, `poolWaiting 0` | `300/300` R1 & R3 persisted, `30/30` conflict overwrites blocked (`409`) |
| **Sudden Surge Spike (320)** | Instant 0 → 320 user spike | 3,889 | **0.00%** | Overall p95 `2663.9 ms`, Login p95 `3538.1 ms`, R1 Submit p95 `478.2 ms`, R3 Lock p95 `212.4 ms` | `RSS 337.5 MB`, `heap 67.4 MB`, `poolWaiting 0` | `320/320` persisted, `0` lost |
| **Sustained Endurance (200)** | `34.79s` mixed reads + polls | 4,452 | **0.00%** | Overall p95 `299.4 ms`, `endurance_poll` (2000 reqs) p95 **`73.6 ms`**, `display_pulse` p95 `54.6 ms` | `RSS 319.6 → 325.2 MB` (`+5.6 MB`), `heapUsed 35.5 MB`, `poolWaiting 0`, PG conns `46` | `200/200` persisted, `0` leaks |

### 6.3 Security & Functional Regression Check (Post-Optimization)
- Ran `npm run build && npm test`: TypeScript backend build + Vite frontend build (`362.98 kB` gzip `103.39 kB`) + Vitest suite **all passed (`3` test files, `21/21` tests)**.

---

## 7. Remaining Limitations & Operational Guardrails

1. **External AI Quota Limits:** Free-tier Gemini/Groq APIs rate-limit simultaneous RPM/TPM spikes across 200 teams. Round 2 is intentionally architected in Admin **Heats/Batches** (~30–50 squads active per batch) and Round 1/4 batch generation must use local GPU or throttled queues (`local_gpu` / `manual` fallback). Never enable simultaneous unthrottled AI calls across 200+ squads at once on a single free cloud API key.
2. **Maximum Single-Node Argon2id Ceiling:** Login p95 at 400 *simultaneous same-millisecond* logins is `3.96s` on 8 CPU cores; scaling beyond ~800 simultaneous same-second logins on one process would approach client timeouts unless distributed across horizontal instances or pre-authenticated prior to round start.
3. **Host RAM Margin:** The dev laptop tested has 7.1 GiB RAM (~2.4 GiB available before Chromium/Ollama). Closing IDE/heavy browsers before the event frees >1.5 GiB RAM (backend RSS at 400 concurrent sessions stayed at `422.4 MB`).
