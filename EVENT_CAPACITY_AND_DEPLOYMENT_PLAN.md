# Event Capacity & Deployment Plan — Operation Doomsday

**Target Attendance:** 150–200 Participants (up to ~40–60 Squads or 200–300 Individual Logins) + Judges, Admin, Super Admin & Projector Displays  
**Design Target:** **300 Simultaneous Buffered Sessions**  
**Budget Priority:** ₹0 (Zero Paid Subscriptions Required; Optional Low-Cost Cloud Contingency Listed)

---

## 1. Current vs Production Architecture

### 1.1 Existing Architecture Verified
- **Frontend:** React + Vite SPA (`frontend/dist` — `362.98 kB` JS gzipped to `103.39 kB`, CSS `27.77 kB` gzipped to `5.82 kB`).
- **Reverse Proxy:** Caddy (`Caddyfile` on `:8080`, `zstd` + `gzip`, direct static serving for `frontend/dist` and `./uploads/public`, `flush_interval -1` for `/api/*` Server-Sent Events).
- **Backend API:** Node.js `v24.18.1` + Express + TypeScript (`PORT=4000`, `UV_THREADPOOL_SIZE=8`, `keepAliveTimeout=65s`).
- **Database:** PostgreSQL 16 (`operation_doomsday`, `shared_buffers = 128MB`, `max_connections = 100`, app pool `DB_POOL_MAX = 45`).
- **Media Storage:** Local filesystem (`UPLOAD_ROOT=./uploads`) with Sharp EXIF stripping & WebP transcoding; zero third-party S3/Cloudinary egress bottlenecks.
- **External AI Integrations:** Configurable via `.env`:
  - Text (`TEXT_AI_PRIMARY` / `TEXT_AI_FALLBACK`): `gemini`, `groq`, `ollama`, or `simulation`
  - Images (`IMAGE_AI_PROVIDER`): `local_gpu`, `cloudflare`, `pollinations`, or `manual`

### 1.2 Single Points of Failure & Mitigations

| Component | SPOF Risk | Engineered Mitigation |
|---|---|---|
| **Login Burst on Round Start** | 300 simultaneous `argon2.verify()` calls stalling DB pool | `argon2.verify()` decoupled from DB transaction; `UV_THREADPOOL_SIZE=8`; OWASP `19456 KiB / t=2` verified for `3.21s` p95 at 300 logins |
| **Auditorium Single NAT Wi-Fi** | 1 campus router IP triggers IP flood `429` blocks | Session-keyed rate limits (`keyBy: 'sessionOrIp'`) verified with `--single-nat=1` for 300 users (`0` 429s) |
| **Cold Media Thundering Herd** | 300 screens loading `/media/display/:id` simultaneously | In-flight promise coalescing + 15s memory buffer cache (`<=256KB`) + `ETag` (`304 Not Modified`) verified at `41.3ms` p95 for 300 users |
| **External Cloud AI Quota / Wi-Fi Drop** | Gemini/Groq RPM limits or campus WAN outage | Round 2 batch scheduling (`30–50` per heat), local Ollama fallback (`llama3.2:3b`), and `simulation` / `manual` AI fallbacks |
| **Backend Process Crash** | Unhandled runtime interruption | `systemd` or `pm2` auto-restart + PostgreSQL persistence (`0` in-memory competition state; SSE clients auto-reconnect + read `/event/state`) |
| **Postgres Data Loss** | Accidental operator reset or power loss | Hot backups before every round via [scripts/backupDb.sh](file:///home/hars_ha31/Downloads/doomsday/scripts/backupDb.sh) (`pg_dump -Fc`) + optional USB mirror |

---

## 2. Deployment Topology Options (Cost vs Reliability)

### Option A — **Primary Recommended (₹0 Cost): Dedicated Campus LAN Host + Caddy Production Build**
- **Setup:** Run compiled backend (`NODE_ENV=production node backend/dist/index.js`) + PostgreSQL 16 + Caddy `:8080` serving static `frontend/dist` directly on a single Linux laptop/workstation (≥8 cores, ≥8 GB RAM, Ethernet LAN preferred over Wi-Fi for the host machine).
- **Why Optimal:** Zero cloud egress cost, zero internet latency for 300 concurrent participants on local college Wi-Fi/LAN, full `4,861 req / 6.5s` throughput already benchmarked locally up to **400 sessions at 0% error**.
- **Important Note:** Do **NOT** run `vite dev` (`npm run dev:frontend`) during the live event — always serve compiled `frontend/dist` through Caddy for zstd/gzip static compression and keep-alive connection reuse.

### Option B — **₹0 Cloud / Hybrid Caution (Not Recommended for 300 Users)**
- **Warning against free cloud tiers (Render Free / Vercel + Neon Free / Railway Trial):**
  - Free serverless/PaaS containers typically sleep after 15m inactivity, throttle CPU (`0.1–0.5 vCPU`), cap SSE/long-lived sockets, and Neon/Supabase free tiers enforce low connection limits & serverless cold starts that fail at 150–300 simultaneous login bursts.
  - **Only deploy to Cloud** using a dedicated VM (Option C).

### Option C — **Low-Cost Cloud VPS Contingency (~₹800–₹1,600/month or ~₹100–₹200 for 2-day event billed hourly)**
- **Spec:** 4–8 vCPU, 8 GiB RAM Ubuntu VPS (e.g., Hetzner CPX31/CPX41 or DigitalOcean 4 vCPU / 8 GiB Droplet in nearest region, e.g., Bangalore/Singapore).
- **Network Requirement:** HTTPS termination via Caddy automatic TLS on domain + PostgreSQL tuned to `max_connections = 100`, `shared_buffers = 512MB`.
- **When to use:** Only if participants must join over mobile data / disparate networks rather than shared campus LAN.

---

## 3. Infrastructure Tuning Checklist (Apply Before Live Event)

### 3.1 PostgreSQL 16 Tuning (Local 8-Core / 7–8 GB Host)
Inspect current settings:
```bash
psql "$DATABASE_URL" -c "SHOW max_connections; SHOW shared_buffers;"
```
- **Verified Safe Limits:** Current `max_connections = 100` easily covers `DB_POOL_MAX = 45` + admin/psql maintenance connections. Wait queue was `0` across all 300 and 400 concurrent stress tests.
- Ensure migration `004_performance_indexes.sql` is applied (`npm run migrate`).
- If deploying on a host with ≥8 GB RAM exclusively dedicated to the event, optionally tune PostgreSQL (`postgresql.conf`):
  - `shared_buffers = 512MB` (up from `128MB`)
  - `effective_cache_size = 2GB`
  - `work_mem = 8MB`

### 3.2 Environment Configuration (`.env` Production Hardening)
Ensure these production values are set in `.env` before launch:
- `NODE_ENV=production`
- `SESSION_SECRET=<64+ random hex chars>` *(backend refuses production boot with dev placeholder)*
- `FRONTEND_ORIGIN=http://<HOST_LAN_IP>:8080` *(or HTTPS domain via Caddy)*
- `DB_POOL_MAX=45`
- `UV_THREADPOOL_SIZE=8`
- **External AI Reliability Settings:**
  - Use **paid/high-quota Gemini or Groq key** OR pre-warm local **Ollama** (`llama3.2:3b`) for Round 2 heats (`<= 50` concurrent teams per heat).
  - Verify `IMAGE_AI_PROVIDER=local_gpu` endpoint latency before Round 1, or keep Super Admin `Manual Override / Upload` workflow ready if GPU worker is offline.

### 3.3 OS & Reverse Proxy Settings
- Connect the host server via **wired Gigabit Ethernet** (never leave the host on shared student Wi-Fi).
- Close heavy desktop background apps (IDE, Docker containers not in use, Chromium instances) so >=3.5 GiB RAM remains available.
- Confirm Linux open-file limits (`ulimit -n >= 4096`) to comfortably handle `300+` SSE connections + `45` DB sockets + HTTP keep-alive sockets (`MAX_SSE_CLIENTS` is hard-capped at `1200` in [eventRoutes.ts](file:///home/hars_ha31/Downloads/doomsday/backend/src/routes/eventRoutes.ts)).

---

## 4. Capacity & Scaling Matrix Summary

| Metric | Expected (150–200 Users) | Buffered Target (300 Users) | Peak Verified Ceiling (400 Users) |
|---|---|---|---|
| **Backend Process CPU / Event Loop** | Smooth (`login p95 <= 2.06s`) | Verified (`login p95 3.21s`) | Saturated Argon2 queue (`3.96s`, 0 errs) |
| **PostgreSQL Pool (`DB_POOL_MAX=45`)** | 0 waiting | 0 waiting (`46` conns total) | 0 waiting (`46` conns total) |
| **Backend RSS Memory** | ~335–382 MB | ~328–397 MB | ~422 MB |
| **Media Delivery (`/media/display/:id`)** | `13.8–15.8 ms` p95 | `41.3 ms` p95 (Single-NAT `63.7 ms`) | `35.8 ms` p95 (coalesced + cached) |
| **Submission Atomicity (R1 & R3 Lock)** | `0` lost (`100%` persisted) | `0` lost (`300/300` persisted) | `0` lost (`400/400` persisted) |
