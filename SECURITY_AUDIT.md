# SECURITY AUDIT — OPERATION DOOMSDAY

**Audit Date:** 2026-12-12  
**Branch:** `perf/production-hardening-300vu`  
**Scope:** Authentication, session management, Gemini API vault encryption, RBAC, CSRF, NAT-safe rate limiting, media/spoiler isolation, OCC/concurrencies, cryptographic audit hash chain, and dependency CVE posture (`npm audit --omit=dev`).

---

## 1. Authentication, Sessions & CSRF Controls

- **Password Hashing (`backend/src/services/shared/authService.ts`):** `argon2.argon2id` (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`) executes CPU verification outside DB transactions (`UV_THREADPOOL_SIZE=8`), avoiding Postgres connection starvation under 300-VU login waves.
- **Lockout & Epoch Revocation:** Failed login throttling sets `locked_until` (`423 ACCOUNT_LOCKED`); disabled accounts return `403`; session validation checks `s.session_epoch === event_state.session_epoch` for immediate global revocation.
- **Session Storage & Cookies:** Cookie `od_session` sets `httpOnly: true`, `sameSite: 'lax'`, `secure` in HTTPS production; DB stores SHA-256 `token_hash` only. Short-lived `sessionCache` (5s TTL, max 4000) explicitly flushes on logout, delete/disable, knockout elimination (`knockoutService.ts`), reset (`resetService.ts`), Gemini onboarding verification, and Round 5 `FINALIST` promotion (`stateMachineService.ts`).
- **CSRF & Origin Enforcement (`csrfMiddleware.ts`):** State-mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) verify `Origin` and compare header `x-csrf-token` against session `csrfToken` (`403 CSRF_INVALID`).

---

## 2. Gemini 2.5 API Key Vault & Onboarding Gate Isolation

- **Mandatory Onboarding Gate (`onboardingRoutes.ts`, `rbacMiddleware.ts`):** Unverified `TEAM` participants are blocked at middleware (`requireActiveTeam`, `requireApiOnboarding`, `requireRound1ImageCapability`) across protected event routes until server-side live verification succeeds.
- **Encrypted Zero-Exposure Storage (`cryptoVault.ts`, `participant_gemini_keys`):** Keys are encrypted at rest with **AES-256-GCM** using `GEMINI_KEY_ENCRYPTION_SECRET`, stored in a table separate from ordinary profile rows, and never echoed in participant/admin/judge JSON responses or frontend storage (`rehearsalStaging300.ts` + `geminiOnboarding.test.ts` verified zero `AIzaSy` leakage on `/api/v1/admin/onboarding-status`).

---

## 3. Authorization, Spoiler Isolation & Concurrency Controls

- **Role Enforcements & Self-Lockout Guard:** Strict `TEAM`, `JUDGE`, `ADMIN`, `SUPER_ADMIN` boundaries plus Super Admin self-delete protection (`QA-AUTH-01..06`, `QA-RESET-01`, `fullPlatformSecurity.test.ts`).
- **Round 1 Cross-Team Media Isolation:** Verified in staging rehearsal (`rehearsalStaging300.ts`): `SQ-002` attempting `GET /api/v1/media/private/:assetId` for `SQ-001`'s generated Round 1 image receives `403`.
- **Round 2 & 3 Answer-Key / Prompt-Injection Isolation:**
  - `getRound3ParticipantDossiers()` omits `r3_answer_keys`; `/api/v1/round3/dossiers` and `/api/v1/round3/bureau/workspace` omit answer keys (`rehearsalStaging300.ts` assertion + `round3Bureau.test.ts`).
  - `round3_bureau` enforces per-`user_id` private AI conversation isolation and two-tier (user + team) AI rate limits, while `round2Overhaul.test.ts` passes all 14 adversarial prompt-injection and exfiltration tests.
- **Round 3 Designated Submitter & OCC Enforcement (`round3BureauService.ts`):**
  - Stale `expectedVersion` writes return `409` without overwriting teammate work (`occ409Verified: true` in staging rehearsal).
  - Non-designated squadmates calling `POST /api/v1/round3/bureau/submit` are rejected (`403`, `nonDesignated403Verified: true`).
- **Round 5 Anti-Spoiler Audio/Chapter Gate (`round5Routes.ts`):** Requesting Chapter 3 audio (`/api/v1/round5/media/vault-aud-01`) prior to unlocking Gate 3 returns `403 CHAPTER_LOCKED`, and unlocks (`200 OK` RIFF WAV) only after solving Gate 2 (`rehearsalStaging300.ts`).
- **Cryptographic Hash-Chained Audit Ledger (`auditService.ts`):** Uses canonical JSON SHA-256 hash chaining (`prev_hash` -> `entry_hash`). Verified intact (`auditChainValid: true` across `200` checked entries in `rehearsalStaging300.ts`).
- **NAT-Safe Bounded Rate Limiting (`rateLimitMiddleware.ts`):** Bounded `Map <= 10,000` entries; authenticated flood limiters key by user/team; Single-NAT benchmark (`200 VUs` on `10.99.0.1`) had `0` false `login` lockouts.

---

## 4. Production Dependency Audit (`npm audit --omit=dev`)

| Workspace | Finding Summary | Advisories / Scope | Risk Posture & Mitigation |
|---|---|---|---|
| **backend** | `2 high` (`sharp <=0.35.5-rc.1`, `zod <4.6.6`) | `libvips`/`libheif`/`librsvg` (`sharp`); Zod validation DoS (`zod`). Both fixes require breaking major upgrades. | **Mitigated:** Arbitrary image uploads are restricted to authenticated `ADMIN`/`SUPER_ADMIN` or decoded AI outputs; `express.json({ limit: '64kb' })` + `.max(...)` string/array bounds cap Zod input sizes. |
| **frontend** | `1 moderate`, `1 high` (`react-router` / `react-router-dom 6.x–7.17.0`) | Open redirect / ReDoS / SSR advisories (fix requires breaking upgrade to `7.18.7`). | **Mitigated:** App runs strictly as a client-side Vite SPA (SSR N/A) with fixed static route paths and no user-supplied external redirect URLs. |
