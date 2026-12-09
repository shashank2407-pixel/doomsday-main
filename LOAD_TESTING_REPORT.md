# LOAD TESTING REPORT — OPERATION DOOMSDAY

**Test Harness:** `scripts/loadSuite.ts` + `scripts/loadServerRunner.ts` (isolated `staging_load` PostgreSQL 18.6 schema, ephemeral `/tmp/doomsday_load_uploads` WebP storage)  
**Target Ceiling:** 150–200 expected participants, engineered and validated up to **300 concurrent virtual users (VUs)** with simultaneous persistent SSE connections (`event:auth` + `event:display`), Admin/Judge traffic, and all 5 competition rounds.  
**Acceptance Criteria:** `< 1%` HTTP 5xx/timeouts, ordinary API `P95 < 1000 ms`, `0` lost submissions, `0` DB pool exhaustion, `0` unintended duplicate writes.

---

## 1. Test Scenarios Executed

1. **Baseline (`10 VUs`)** — Full 5-round warm-up & integrity check.
2. **Normal Load (`100 VUs`)** — Typical early-round concurrency across all 5 rounds.
3. **Expected Peak (`200 VUs`)** — Maximum expected live event attendance across all 5 rounds.
4. **Engineering Target (`300 VUs`)** — 1.5x–2.0x headroom target across all 5 rounds + concurrent Admin/Judge/Display load.
5. **Burst Spike (`300 VUs`)** — Instant thundering-herd burst across login, display image fetch, submission locks, and Round 5 race.
6. **Endurance (`200 VUs`, 25s sustained)** — All 5 rounds plus 1,700 sustained `/event/state` polls & display pulses.
7. **Single-NAT Wi-Fi Simulation (`200 VUs`, `SINGLE_NAT=1`)** — All 200 concurrent users behind one shared college Wi-Fi NAT IP (`10.99.0.1`).

> **Scope note:** All load benchmarks measure Node + PostgreSQL + WebP media + SSE mechanics with `TEXT_AI_PRIMARY=simulation` and `IMAGE_AI_PROVIDER=manual`.

---

## 2. Pre-Optimisation vs Post-Optimisation Summary

| Scenario | Pre-Fix `5xx/Timeout` | Post-Fix `5xx/Timeout` | Pre-Fix `P95 (All)` | Post-Fix `P95 (All)` | Post-Fix `RPS` | `429` Blocks | Lost R1 | R5 Champ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **1. Baseline (10 VUs)** | 10 (4.65%) | **0 (0.00%)** | 135.3 ms | **52.9 ms** | 196.8 | 0 | 0 | 1 |
| **2. Normal Load (100 VUs)** | 100 (5.85%) | **0 (0.00%)** | 8,050.2 ms | **268.7 ms** | 604.3 | 0 | 0 | 1 |
| **3. Expected Peak (200 VUs)** | 200 (6.02%) | **0 (0.00%)** | 8,070.0 ms | **582.2 ms** | 723.6 | 0 | 0 | 1 |
| **4. Engineering Target (300 VUs)** | 340 (6.89%) | **0 (0.00%)** | 10,023.1 ms | **806.3 ms** | 737.0 | 0 | 0 | 1 |
| **5. Burst Spike (300 VUs)** | 336 (6.81%) | **0 (0.00%)** | 10,025.2 ms | **802.9 ms** | 675.6 | 0 | 0 | 1 |
| **6. Endurance (200 VUs, 25s)** | 200 (3.97%) | **0 (0.00%)** | 1,754.8 ms | **471.5 ms** | 163.5 | 0 | 0 | 1 |
| **7. Single-NAT (`200 VUs`, R1+R3)** | — | **0 (0.00%)** | — | **1,167.6 ms\*** | 579.0 | 0 | 0 | — |

*\*Single-NAT overall P95 reflects the synchronous 200-way Argon2id `login` spike (`P95=2,560.7 ms`); every authenticated API and media operation remained `< 410 ms` P95.*

---

## 3. Per-Operation Latency Breakdown at 300 VUs (Engineering Target & Burst)

| Operation | Requests (`n`) | Baseline `P95` (Err) | Post-Fix `300 VUs P95` | Post-Fix `300 Burst P95` | Post-Fix Errors |
|---|---:|---:|---:|---:|---:|
| `dashboard_state` | 300 | 130.2 ms (0) | **74.0 ms** | **86.2 ms** | 0 |
| `r1_ref_image` | 300 | 28.4 ms (0) | **26.5 ms** | **47.6 ms** | 0 |
| `r1_submit_spike` | 300 | 457.9 ms (0) | **430.8 ms** | **473.4 ms** | 0 |
| `r2_chat` | 50 | 164.8 ms (0) | **229.6 ms** | **243.8 ms** | 0 (`5` expected `423` buzzers) |
| `r3_dossiers` | 300 | 229.7 ms (0) | **209.4 ms** | **172.2 ms** | 0 |
| `r3_image_fetch` | 1,200 | **1,088.6 ms** (0) | **372.2 ms** | **599.4 ms** | 0 |
| `r3_draft_save` | 300 | 118.0 ms (0) | **134.3 ms** | **205.8 ms** | 0 |
| `r3_lock_spike` | 300 | 240.6 ms (0) | **233.4 ms** | **396.9 ms** | 0 |
| `r4_vote_spike` | 299 | 139.8 ms (0) | **125.1 ms** | **152.2 ms** | 0 |
| `r5_gates_read` | 300 | **10,497.3 ms** (25) | **736.8 ms** | **794.7 ms** | 0 |
| `r5_gate1_image` | 300 | **10,031.5 ms** (16) | **232.5 ms** | **189.5 ms** | 0 |
| `r5_gate1_submit` | 300 | **15,000.6 ms** (299) | **811.2 ms** | **808.4 ms** | 0 |
| `r5_vault_race` | 40 | 10.4 ms (0) | **53.0 ms** | **45.6 ms** | 0 (`31` expected checkpoint lockouts) |
| `admin_ops` | 1 | 418.1 ms (0) | **393.1 ms** | **430.3 ms** | 0 |
| `judge_ops` | 2 | 147.3 ms (0) | **131.2 ms** | **158.9 ms** | 0 |
| `display_pulse` | 1 | 10.8 ms (0) | **8.5 ms** | **8.9 ms** | 0 |
| `login` (Argon2id burst) | 300 | 3,232.1 ms (0) | **2,998.0 ms** | **3,092.2 ms** | 0 |

---

## 4. Endurance, Pool Health & Data Integrity

- **Endurance (`200 VUs`, 25s, 1,700 polls + full 5-round workload):**
  - `endurance_poll`: `avg=12.9 ms`, `p95=33.0 ms`, `p99=37.2 ms`, `max=39.4 ms`, `0` errors.
  - Process RSS memory: `328.9 MB -> 332.8 MB` (`heapUsedMb: 24.5 MB`) — no memory leak.
  - DB Pool: `poolTotal: 45`, `poolWaiting: 0`, `pgTotalConns: 55` — zero pool exhaustion or queued waiters at any stage.
- **Data Integrity Verified Across Every Stage:**
  - `r1AcceptedHttp == r1PersistedDb` (`10/10`, `100/100`, `200/200`, `300/300`) → **`r1LostSubmissions = 0`**.
  - Duplicate overwrites rejected cleanly: `30/30` (`409 Conflict`).
  - `r2SolvedCount`: `9/10`, `45/50` (`5/50` forbidden-word `423` buzzers enforced).
  - `r3PersistedDb`: `300/300` (`100%`).
  - `r4VotesAccepted`: `299/299` (`100%`, pitch author self-vote excluded).
  - `r5ChampionsCount`: strictly `1` Champion at every stage (`10`, `100`, `200`, `300`, `Burst 300`, `Endurance`).
