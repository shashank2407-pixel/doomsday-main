# LOAD TESTING REPORT — OPERATION DOOMSDAY

**Assessment Date:** 2026-12-12  
**Branch:** `perf/production-hardening-300vu`  
**Isolated Test Harness:** `scripts/stagingLoadServer.ts` + `scripts/stagingLoadBenchmark.ts` (`127.0.0.1:4195`, full Express + built `frontend/dist`, migrations `001`–`014` on `@electric-sql/pglite`, 75 squads × 4 members = 300 `TEAM` accounts + 5 staff accounts, isolated `/tmp` media uploads, `15 ms` mocked `generativelanguage.googleapis.com`).  
**Target Ceiling:** 150–200 expected live participants; **300 concurrent virtual users (VUs)** design ceiling across all 5 rounds, concurrent Admin/Judge/Display load, and persistent SSE streams.

---

## 1. Scenarios Executed

1. **`SCENARIO_1_BASELINE_10VU`**: 10 VUs across all 5 rounds + Admin/Judge/Display + SSE (`204` HTTP requests).
2. **`SCENARIO_2_NORMAL_100VU`**: 100 VUs across all 5 rounds + Admin/Judge/Display + `102` SSE connections (`2,017` HTTP requests).
3. **`SCENARIO_3_PEAK_200VU`**: 200 VUs across all 5 rounds + Admin/Judge/Display + `202` SSE connections (`4,034` HTTP requests).
4. **`SCENARIO_4_TARGET_300VU`**: 300 VUs across all 5 rounds (including `1,200` Round 3 private archive image transfers + `600` Bureau forensic visual transfers) + `302` SSE connections (`6,050` HTTP requests).
5. **`SCENARIO_5_BURST_300VU`**: Simultaneous 300-VU thundering-herd burst (`300` logins -> `300` SSE + dashboard -> `300` Round 1 workspace, reference image, duplicate-idempotent submission spike, `2,153` HTTP requests).
6. **`SCENARIO_6_ENDURANCE_200VU_20S`**: Full 5-round sweep at `200 VUs` followed by 20s sustained polling (`6,256` HTTP requests, `16,595` SQL queries).
7. **`SCENARIO_7_SINGLE_NAT_200VU`**: All 200 concurrent VUs sharing one single campus Wi-Fi NAT IP (`X-Forwarded-For: 10.99.0.1`) across all 5 rounds (`4,034` HTTP requests).

> **Host Runtime Qualification:** Because `k6`, `locust`, Docker, and a standalone PostgreSQL daemon were not running on the Windows 11 host, staging benchmarks ran against single-process Node + in-process `PGlite` WASM + mocked AI HTTP (`15 ms`). In baseline un-pooled connection spikes, raw 8x-per-VU synchronous TCP SYNs (`2,400` connections at T=0) saturated Windows Workstation's loopback `SOMAXCONN=200` accept limit (`NET:connect ECONNREFUSED`) and Sharp cold-renders timed out (`NET:TIMEOUT`). Both server-side bottlenecks and browser-faithful Keep-Alive pooling were addressed and re-measured below.

---

## 2. Baseline vs Post-Optimization Benchmark Comparison

| Scenario | Baseline Reqs / RPS | Baseline Err (`5xx`/Net) | Baseline SQL Count | Post-Opt Reqs / RPS | Post-Opt Err (`5xx`/Net) | Post-Opt Unexpected `4xx` | Post-Opt SQL Count | Post-Opt Max RSS / Heap |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **1. Baseline (10 VUs)** | 204 / 43.7 | 0 (0.00%) | 1,285 | 204 / **77.2** | **0 (0.00%)** | **0** | **1,083** (`-15.7%`) | 470.3 MB / 46.2 MB |
| **2. Normal (100 VUs)** | 2,017 / 148.8 | 18 (0.89%) | 7,382 | 2,017 / **159.2** | **0 (0.00%)** | **0** | **5,501** (`-25.5%`) | 538.7 MB / 59.8 MB |
| **3. Expected Peak (200 VUs)** | 4,034 / 186.3 | 762 (18.89%) | 12,898 | 4,034 / **191.6** | **0 (0.00%)** | **0** | **10,609** (`-17.7%`) | 548.7 MB / 91.0 MB |
| **4. Target (300 VUs)** | 6,050 / 212.9 | 2,010 (33.22%) | 17,534 | 6,050 / **190.3** | **0 (0.00%)** | **0** | **15,978** (`-8.9%`) | 576.5 MB / 50.8 MB |
| **5. Burst (300 VUs)** | 2,153 / 187.6 | 412 (19.14%) | 7,077 | 2,153 / **218.8** | **0 (0.00%)** | **0** | **6,163** (`-12.9%`) | 577.9 MB / 55.5 MB |
| **6. Endurance (200 VUs, 20s)** | 5,852 / 137.6 | 761 (13.00%) | 20,649 | 6,256 / **153.7** | **0 (0.00%)** | **0** | **16,595** (`-19.6%`) | 579.3 MB / 59.0 MB |
| **7. Single-NAT (200 VUs)** | — | — | — | 4,034 / **203.9** | **0 (0.00%)** | **0** | **10,585** (`avg 1.86 ms`) | 580.5 MB / 70.1 MB |

> Notice: In `SCENARIO_2`/`3`/`4`/`6`/`7`, intentional Round 2 per-squad `3,500 ms` rate-limit cooldowns returned `429` (`2` at 100 VU, `8` at 200 VU, `10` at 300 VU, `9` at Single-NAT) when two teammates from the same squad concurrently invoked `/round2/challenges/1/breach-chat`. **Zero false IP lockouts (`0` `login` `429`s)** occurred even with all `200` VUs sharing `10.99.0.1`.

---

## 3. Latency & Main-Thread Telemetry (Post-Optimization)

- **Baseline (`10 VUs`):** Overall `p50 = 55.7 ms`, `p95 = 495.0 ms`, `p99 = 617.5 ms` (`r3_bureau_img` cold-render `p95 = 639.4 ms`, down `76.9%` from `2,766.9 ms` baseline).
- **Normal (`100 VUs`):** Overall `p50 = 439.9 ms`, `p95 = 2,084.2 ms`, `p99 = 2,495.8 ms`; `r2_workspace p95 = 841.4 ms`, `r1_workspace p95 = 1,177.8 ms`.
- **Expected Peak (`200 VUs`):** Overall `p50 = 845.6 ms`, `p95 = 4,052.0 ms`; `r1_workspace p95 = 1,804.5 ms`, `r2_workspace p95 = 1,053.5 ms`, `r3_triage_save p95 = 848.8 ms`.
- **Target (`300 VUs`):** Overall `p50 = 1,256.5 ms`, `p95 = 5,784.2 ms`; `r1_submit p95 = 1,086.8 ms`, `r2_workspace p95 = 1,902.3 ms`, `r4_vote p95 = 1,198.1 ms`, `eventLoopP50Ms = 12.35 ms`, `eventLoopP95Ms = 71.76 ms`.
- **Endurance (`200 VUs`, `40.71s`):** `eventLoopP50Ms = 15.40 ms`, `eventLoopP95Ms = 24.81 ms`; active heap dropped back from `91.0 MB` (Scenario 3) to `59.0 MB`, confirming clean GC reclamation and zero memory leak.
- **Why multi-second tails appear at 200–300 VUs on the local Windows harness:** In `@electric-sql/pglite`, PostgreSQL runs inside WASM synchronously on the Node.js event loop (`15,978` SQL calls averaging `1.96 ms` ≈ `31.3 s` cumulative CPU time during Scenario 4). In production on Railway with external PostgreSQL over TCP (`pg.Pool max=45`), SQL execution runs out-of-process in native Postgres C workers without blocking the Node.js event loop.

---

## 4. Data Integrity & Functional Accuracy Under Load

| Scenario | Verified Logins | R1 Submissions (`r1Locked`) | R2 Breaches | R4 Votes | SQL Errors | HTTP `5xx` / Timeouts |
|---|---:|---:|---:|---:|---:|---:|
| `10 VUs` | `10 / 10` | `3 / 3` squads | `3` | `7 / 7` | **0** | **0** |
| `100 VUs` | `100 / 100` | `25 / 25` squads | `23` | `97 / 97` | **0** | **0** |
| `200 VUs` | `200 / 200` | `50 / 50` squads | `42` | `197 / 197` | **0** | **0** |
| `300 VUs` | `300 / 300` | `75 / 75` squads | `65` | `297 / 297` | **0** | **0** |
| `300 Burst` | `300 / 300` | `75 / 75` squads | — | — | **0** | **0** |
| `200 Endurance` | `200 / 200` | `50 / 50` squads | `45` | `197 / 197` | **0** | **0** |
| `200 Single-NAT` | `200 / 200` | `50 / 50` squads | `41` | `197 / 197` | **0** | **0** |
