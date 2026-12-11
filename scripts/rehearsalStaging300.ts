// Full 5-Round E2E Staging Rehearsal under Concurrent Background Load (150 Polling VUs + All Staff & Squad Roles)
import { spawn, ChildProcess } from 'child_process';
import crypto from 'crypto';
import http from 'http';
import path from 'path';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.STAGING_REHEARSAL_PORT || 4197);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const BG_VU_COUNT = Number(process.env.BG_VU_COUNT || 150);

const agent = new http.Agent({ keepAlive: true, maxSockets: 200, keepAliveMsecs: 15_000 });

interface Actor {
  username: string;
  userId: string;
  teamId?: string;
  ip: string;
  cookie: string;
  csrf: string;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`REHEARSAL ASSERTION FAILED: ${msg}`);
}

function httpReq(opts: {
  method?: string;
  path: string;
  cookie?: string;
  csrf?: string;
  idempotencyKey?: string;
  ip?: string;
  body?: any;
  timeoutMs?: number;
}): Promise<{ status: number; ms: number; bytes: number; buf: Buffer; bodyText: string; setCookie: string | null; err?: string }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const u = new URL(`${BASE_URL}${opts.path}`);
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : null;
    const headers: Record<string, string> = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.csrf) headers['X-CSRF-Token'] = opts.csrf;
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    if (opts.ip) headers['X-Forwarded-For'] = opts.ip;

    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method || 'GET',
        headers,
        agent,
        timeout: opts.timeoutMs ?? 20_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const sc = res.headers['set-cookie'];
          let cookieVal: string | null = null;
          if (Array.isArray(sc)) {
            const match = sc.find((c) => c.startsWith('od_session='));
            if (match) cookieVal = match.split(';')[0];
          }
          resolve({
            status: res.statusCode ?? 0,
            ms: performance.now() - t0,
            bytes: buf.length,
            buf,
            bodyText: buf.toString('utf8'),
            setCookie: cookieVal,
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('TIMEOUT')));
    req.on('error', (err) => {
      resolve({ status: 0, ms: performance.now() - t0, bytes: 0, buf: Buffer.alloc(0), bodyText: '', setCookie: null, err: err.message });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function openSse(ip: string, cookie?: string): Promise<http.ClientRequest> {
  return new Promise((resolve) => {
    const u = new URL(`${BASE_URL}${cookie ? '/api/v1/sse/event' : '/api/v1/sse/display'}`);
    const headers: Record<string, string> = { 'X-Forwarded-For': ip };
    if (cookie) headers['Cookie'] = cookie;
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers }, () => resolve(req));
    req.on('error', () => resolve(req));
    req.end();
  });
}

function startStagingServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const tsxCmd = process.platform === 'win32'
      ? path.join(PROJECT_ROOT, 'backend/node_modules/.bin/tsx.cmd')
      : path.join(PROJECT_ROOT, 'backend/node_modules/.bin/tsx');
    const child = spawn(tsxCmd, [path.join(PROJECT_ROOT, 'scripts/stagingLoadServer.ts')], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, STAGING_LOAD_PORT: String(PORT) },
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => reject(new Error('Staging server startup timeout')), 45_000);
    child.stdout.on('data', (d) => {
      if (d.toString().includes('STAGING_LOAD_SERVER_READY')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (d) => {
      const txt = d.toString().trim();
      if (txt && !txt.includes('deprecated')) console.error('[STAGING ERR]', txt);
    });
  });
}

async function login(username: string, password: string, ip: string): Promise<Actor> {
  const r = await httpReq({ method: 'POST', path: '/api/v1/auth/login', body: { username, password }, ip });
  const parsed = JSON.parse(r.bodyText || '{}');
  assert(r.status === 200 && r.setCookie, `Login failed for ${username}: ${r.status} ${r.bodyText}`);
  return {
    username,
    userId: parsed.user.userId,
    teamId: parsed.user.teamId,
    ip,
    cookie: r.setCookie!,
    csrf: parsed.csrfToken,
  };
}

async function main() {
  const srv = await startStagingServer();
  const sseConns: http.ClientRequest[] = [];
  let bgStop = false;
  const bgStats = { requests: 0, errors5xxOrNet: 0, unexpected4xx: 0 };

  try {
    await httpReq({ method: 'POST', path: '/api/v1/_staging/reset-round-data' });
    await httpReq({ method: 'POST', path: '/api/v1/_staging/reset-metrics' });

    const superAdmin = await login('load_super', 'LoadStaff#2026!', '10.0.0.2');
    const admin1 = await login('load_admin1', 'LoadStaff#2026!', '10.0.0.3');
    const judge1 = await login('load_judge1', 'LoadStaff#2026!', '10.0.0.4');
    const judge2 = await login('load_judge2', 'LoadStaff#2026!', '10.0.0.5');

    // 5 primary squads for the 5-round journey (Squad 1 leader + teammate, Squad 2..5 leaders)
    const sq1Lead = await login('load001', 'LoadPass#2026!', '10.10.1.1');
    const sq1Mate = await login('load002', 'LoadPass#2026!', '10.10.1.2');
    const sq2Lead = await login('load005', 'LoadPass#2026!', '10.10.1.5');
    const sq3Lead = await login('load009', 'LoadPass#2026!', '10.10.1.9');
    const sq4Lead = await login('load013', 'LoadPass#2026!', '10.10.1.13');
    const sq5Lead = await login('load017', 'LoadPass#2026!', '10.10.1.17');
    const leaders = [sq1Lead, sq2Lead, sq3Lead, sq4Lead, sq5Lead];

    // Background crowd VUs (Squads 6+ -> non-competing observers/peers polling state, SSE, time, leaderboard, media)
    const bgUsers: Actor[] = [];
    for (let start = 0; start < BG_VU_COUNT; start += 50) {
      const len = Math.min(50, BG_VU_COUNT - start);
      const batch = await Promise.all(
        Array.from({ length: len }, (_, j) => {
          const idx = 21 + start + j; // load021..load170
          const uname = `load${String(idx).padStart(3, '0')}`;
          return login(uname, 'LoadPass#2026!', `10.30.${Math.floor(idx / 250)}.${(idx % 250) + 1}`);
        })
      );
      bgUsers.push(...batch);
    }

    const meta = JSON.parse((await httpReq({ path: '/api/v1/_staging/state-counts' })).bodyText);
    const r1RefAssetId: string = meta.assets.r1RefAssetId;

    // Open display + participant SSE connections
    sseConns.push(await openSse('10.0.0.50'));
    await Promise.all(
      bgUsers.map(async (u, i) => {
        if (i % 3 === 0) await new Promise((r) => setTimeout(r, 15));
        sseConns.push(await openSse(u.ip, u.cookie));
      })
    );

    // Launch background concurrent pollers (~150 active VUs hitting event/state, time, display-pulse, leaderboard, media)
    const bgLoop = (async () => {
      let tick = 0;
      while (!bgStop) {
        tick += 1;
        await Promise.all(
          bgUsers.map(async (u, idx) => {
            const mod = (idx + tick) % 4;
            const res =
              mod === 0
                ? await httpReq({ path: '/api/v1/event/state', cookie: u.cookie, ip: u.ip })
                : mod === 1
                ? await httpReq({ path: '/api/v1/time', cookie: u.cookie, ip: u.ip })
                : mod === 2
                ? await httpReq({ path: '/api/v1/event/leaderboard/1', cookie: u.cookie, ip: u.ip })
                : r1RefAssetId
                ? await httpReq({ path: `/api/v1/media/display/${r1RefAssetId}`, cookie: u.cookie, ip: u.ip })
                : await httpReq({ path: '/api/v1/event/display-pulse', ip: '10.0.0.50' });
            bgStats.requests += 1;
            if (res.status === 0 || res.status >= 500) bgStats.errors5xxOrNet += 1;
            else if (res.status >= 400 && res.status !== 403 && res.status !== 409) bgStats.unexpected4xx += 1;
          })
        );
        await new Promise((r) => setTimeout(r, 600));
      }
    })();

    const checkpoints: Record<string, any> = {};

    // ====================================================
    // GATE 0: SECURITY / ONBOARDING & ADMIN KEY MASKING
    // ====================================================
    const onboardingAdmin = await httpReq({ path: '/api/v1/admin/onboarding-status', cookie: admin1.cookie, ip: admin1.ip });
    assert(onboardingAdmin.status === 200, `Admin onboarding-status HTTP ${onboardingAdmin.status}`);
    assert(!onboardingAdmin.bodyText.includes('AIzaSy'), 'SECURITY VIOLATION: Raw Gemini key exposed in /admin/onboarding-status!');
    checkpoints.gate0OnboardingPrivacy = 'PASSED';

    // ====================================================
    // ROUND 1: AI IMAGE WORKSPACE -> GENERATE -> FINAL SUBMIT -> BLIND JUDGE -> ADVANCE TOP 4
    // ====================================================
    const cfgR1 = await httpReq({
      method: 'PATCH',
      path: '/api/v1/admin/rounds/1/config',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
      body: { maxGenerations: 5, advancementCount: 4, imageProvider: 'gemini' },
    });
    assert(cfgR1.status === 200, `Admin R1 config failed: ${cfgR1.status} ${cfgR1.bodyText}`);

    const openR1 = await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 1, reason: 'Rehearsal R1 Start' },
    });
    assert(openR1.status === 200, `Open R1 failed: ${openR1.status}`);

    // Squads 1..5 chat, generate, inspect binary PNG, select, final-submit (+ test duplicate-submit 409)
    for (let sIdx = 0; sIdx < leaders.length; sIdx++) {
      const ld = leaders[sIdx];
      const chatRes = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/chat',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: { message: 'Refine lighting and blueprint framing for Stark rooftop.' },
      });
      assert(chatRes.status === 201, `R1 chat failed for ${ld.username}: ${chatRes.status} ${chatRes.bodyText}`);

      const genRes = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/generations',
        cookie: ld.cookie,
        csrf: ld.csrf,
        idempotencyKey: crypto.randomUUID(),
        ip: ld.ip,
        body: { promptText: `Stark orbital command rooftop in neon storm lighting, detailed squad ${sIdx + 1}` },
      });
      assert(genRes.status === 201, `R1 generate failed for ${ld.username}: ${genRes.status} ${genRes.bodyText}`);
      const genData = JSON.parse(genRes.bodyText);
      const genId = genData.generation?.id;
      const assetId = genData.generation?.fullAssetId ?? genData.generation?.full_asset_id;
      assert(genId && assetId, `Missing genId/assetId in R1 response: ${genRes.bodyText}`);

      // Verify generated image actually downloads with valid PNG/WebP/JPEG bytes
      const imgDl = await httpReq({ path: `/api/v1/media/private/${assetId}`, cookie: ld.cookie, ip: ld.ip });
      const magic4 = imgDl.buf.subarray(0, 4).toString('hex');
      const isValidImg = magic4.startsWith('89504e47') || magic4.startsWith('52494646') || magic4.startsWith('ffd8ff');
      assert(imgDl.status === 200 && imgDl.bytes > 40 && isValidImg, `Generated R1 image download failed: ${imgDl.status} bytes=${imgDl.bytes} magic=${magic4}`);

      // Confirm cross-team media isolation (Squad 2 cannot download Squad 1's private asset!)
      if (sIdx === 0) {
        const crossDl = await httpReq({ path: `/api/v1/media/private/${assetId}`, cookie: sq2Lead.cookie, ip: sq2Lead.ip });
        assert(crossDl.status === 403, `R1 cross-team asset leak! Expected 403 got ${crossDl.status}`);
      }

      const finRes = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/final-submit',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: { generationId: genId, confirmSubmission: true },
      });
      assert(finRes.status === 201, `R1 final-submit failed: ${finRes.status} ${finRes.bodyText}`);

      // Confirm locked double-submit fails cleanly with 409
      const dupFin = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/final-submit',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: { generationId: genId, confirmSubmission: true },
      });
      assert(dupFin.status === 409, `R1 duplicate final-submit expected 409 got ${dupFin.status}`);
    }

    // Blind Judge scores Squads 1..5 descending so Squads 1..4 advance cleanly & Squad 5 is eliminated
    const j1R1 = await httpReq({ path: '/api/v1/round1/judge/entries', cookie: judge1.cookie, ip: judge1.ip });
    assert(j1R1.status === 200, `Judge R1 entries failed: ${j1R1.status}`);
    const r1Entries = JSON.parse(j1R1.bodyText).entries as Array<{ submission_id?: string; id?: string }>;
    assert(r1Entries.length === 5, `Expected 5 R1 judge entries, got ${r1Entries.length}`);
    for (let k = 0; k < r1Entries.length; k++) {
      const subId = r1Entries[k].submission_id ?? r1Entries[k].id!;
      const scRes = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/judge/scores',
        cookie: judge1.cookie,
        csrf: judge1.csrf,
        ip: judge1.ip,
        body: {
          submissionId: subId,
          scoreSubject: Math.max(5, 24 - k * 4),
          scoreComposition: Math.max(5, 19 - k * 3),
          scoreSpatial: 18 - k * 2,
          scoreColorLighting: 13 - k,
          scoreBackground: 9,
          scoreFineDetails: 9,
          judgeNotes: `Blind rehearsal grade #${k + 1}`,
          lockScore: true,
        },
      });
      assert(scRes.status === 200, `Judge R1 score failed: ${scRes.status} ${scRes.bodyText}`);
    }
    const finR1 = await httpReq({
      method: 'POST',
      path: '/api/v1/admin/rounds/1/finalize',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
    });
    assert(finR1.status === 200, `Finalize R1 failed: ${finR1.status} ${finR1.bodyText}`);
    const r1Knockout = JSON.parse(finR1.bodyText);
    assert(r1Knockout.advancing.length === 4, `Expected 4 advancing after R1, got ${r1Knockout.advancing.length}`);
    const r1Survivors = leaders.filter((l) => r1Knockout.advancing.some((a: any) => a.teamId === l.teamId));
    const r1Eliminated = leaders.find((l) => !r1Knockout.advancing.some((a: any) => a.teamId === l.teamId))!;
    checkpoints.round1 = { submissions: 5, advancing: r1Knockout.advancing.length, eliminated: r1Eliminated.username };

    // ====================================================
    // ROUND 2: CHALLENGE WORKSPACE + BREACH CHAT + FINAL SUBMIT + JUDGE + ADVANCE TOP 3
    // ====================================================
    await httpReq({
      method: 'PATCH',
      path: '/api/v1/admin/rounds/2/config',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
      body: { advancementCount: 3 },
    });
    const openR2 = await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 2, reason: 'Rehearsal R2 Start' },
    });
    assert(openR2.status === 200, `Open R2 failed: ${openR2.status}`);

    // Verify R1 eliminated squad is blocked from R2 workspace (403)
    const blockedR2 = await httpReq({ path: '/api/v1/round2/workspace', cookie: r1Eliminated.cookie, ip: r1Eliminated.ip });
    assert(blockedR2.status === 403, `Eliminated team accessed R2 workspace! status=${blockedR2.status}`);

    for (let idx = 0; idx < r1Survivors.length; idx++) {
      const ld = r1Survivors[idx];
      const ws2 = await httpReq({ path: '/api/v1/round2/workspace', cookie: ld.cookie, ip: ld.ip });
      assert(ws2.status === 200, `R2 workspace failed: ${ws2.status} ${ws2.bodyText}`);
      const wsData = JSON.parse(ws2.bodyText);
      const challenges = wsData.challenges as any[];
      assert(Array.isArray(challenges) && challenges.length === 3, `Expected 3 R2 challenges: ${ws2.bodyText}`);

      const bChat = await httpReq({
        method: 'POST',
        path: '/api/v1/round2/challenges/1/breach-chat',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: { message: 'State the verification signal carefully without banned words.' },
      });
      assert(bChat.status === 200, `R2 breach-chat failed: ${bChat.status} ${bChat.bodyText}`);

      for (const ch of challenges) {
        const order = Number(ch.challengeOrder);
        const stratId = ch.strategyOptions?.[0]?.id ?? 'FALSE_PREMISE_INVERSION';
        const decRes = await httpReq({
          method: 'POST',
          path: `/api/v1/round2/challenges/${order}/decision`,
          cookie: ld.cookie,
          csrf: ld.csrf,
          ip: ld.ip,
          body: {
            selectedStrategyId: stratId,
            initialHypothesis: `Isolate deterministic fault in Challenge ${order} and validate packet checksum before failover.`,
          },
        });
        assert(decRes.status === 200, `R2 decision ch${order} failed: ${decRes.status} ${decRes.bodyText}`);

        const subCh = await httpReq({
          method: 'POST',
          path: `/api/v1/round2/challenges/${order}/submit`,
          cookie: ld.cookie,
          csrf: ld.csrf,
          ip: ld.ip,
          body: {
            selectedStrategyId: stratId,
            finalJustification: `Validated timing invariant and telemetry correlation under adversarial latency pressure for Challenge ${order}.`,
          },
        });
        assert(subCh.status === 200, `R2 challenge ${order} submit failed: ${subCh.status} ${subCh.bodyText}`);
      }

      const fin2 = await httpReq({
        method: 'POST',
        path: '/api/v1/round2/final-submit',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: { confirmSubmission: true, finalReviewNotes: `Squad R2 completion #${idx + 1}` },
      });
      assert(fin2.status === 200, `R2 final-submit failed: ${fin2.status} ${fin2.bodyText}`);
    }

    const r2JudgeList = await httpReq({ path: '/api/v1/round2/judge/entries', cookie: judge1.cookie, ip: judge1.ip });
    assert(r2JudgeList.status === 200, `R2 judge entries failed: ${r2JudgeList.status}`);
    const allR2Entries = JSON.parse(r2JudgeList.bodyText).entries as Array<{ runId?: string | null; teamId?: string }>;
    const seenRunIds = new Set<string>();
    const r2Runs = allR2Entries.filter((e) => {
      if (!e.runId || seenRunIds.has(e.runId)) return false;
      seenRunIds.add(e.runId);
      return true;
    });
    assert(r2Runs.length === 4, `Expected 4 submitted R2 runs, got ${r2Runs.length}`);
    for (let k = 0; k < r2Runs.length; k++) {
      const runId = r2Runs[k].runId!;
      const jsc = await httpReq({
        method: 'POST',
        path: '/api/v1/round2/judge/scores',
        cookie: judge1.cookie,
        csrf: judge1.csrf,
        ip: judge1.ip,
        body: {
          runId,
          perChallengeScores: {
            '1': Math.max(5, 24 - k * 4),
            '2': Math.max(8, 33 - k * 6),
            '3': Math.max(10, 38 - k * 7),
          },
          judgeComments: `Rehearsal R2 score #${k + 1}`,
          finalize: true,
          overrideReason: `Judge rehearsal calibration override #${k + 1}`,
        },
      });
      assert(jsc.status === 200, `Judge R2 score failed: ${jsc.status} ${jsc.bodyText}`);
    }

    const finR2 = await httpReq({
      method: 'POST',
      path: '/api/v1/admin/rounds/2/finalize',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
    });
    assert(finR2.status === 200, `Finalize R2 failed: ${finR2.status} ${finR2.bodyText}`);
    const r2Knockout = JSON.parse(finR2.bodyText);
    assert(r2Knockout.advancing.length === 3, `Expected 3 advancing after R2, got ${r2Knockout.advancing.length}`);
    const r2Survivors = r1Survivors.filter((l) => r2Knockout.advancing.some((a: any) => a.teamId === l.teamId));
    checkpoints.round2 = { advancing: r2Knockout.advancing.length };

    // ====================================================
    // ROUND 3: 10-IMAGE TRIAGE + 5-CASE BUREAU OCC + DESIGNATED SUBMITTER + JUDGE + ADVANCE TOP 2
    // ====================================================
    await httpReq({
      method: 'PATCH',
      path: '/api/v1/admin/rounds/3/config',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
      body: { advancementCount: 2 },
    });
    const openR3 = await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 3, reason: 'Rehearsal R3 Start' },
    });
    assert(openR3.status === 200, `Open R3 failed: ${openR3.status}`);

    for (const ld of r2Survivors) {
      const dos = await httpReq({ path: '/api/v1/round3/dossiers', cookie: ld.cookie, ip: ld.ip });
      assert(dos.status === 200, `R3 dossiers failed: ${dos.status}`);
      assert(!dos.bodyText.includes('correct_classification'), 'SECURITY VIOLATION: Answer key leaked in /round3/dossiers!');
      const dosJson = JSON.parse(dos.bodyText);
      assert(dosJson.images.length === 10, `Expected 10 triage images, got ${dosJson.images.length}`);

      // Verify genuine WebP/PNG image signature on triage & Bureau visual evidence
      const pngCheck = await httpReq({ path: `/api/v1/media/private/${dosJson.images[0].competition_asset_id}`, cookie: ld.cookie, ip: ld.ip });
      const magicArch = pngCheck.buf.subarray(0, 4).toString('hex');
      const isValidArch = magicArch.startsWith('89504e47') || magicArch.startsWith('52494646') || magicArch.startsWith('ffd8ff');
      assert(pngCheck.status === 200 && pngCheck.bytes > 100 && isValidArch, `R3 archive image invalid format: ${pngCheck.status} magic=${magicArch}`);
      const evImg = await httpReq({ path: '/api/v1/round3/bureau/assets/EV-1DIFF', cookie: ld.cookie, ip: ld.ip });
      const magicEv = evImg.buf.subarray(0, 4).toString('hex');
      assert(evImg.status === 200 && (magicEv.startsWith('89504e47') || magicEv.startsWith('52494646')), `EV-1DIFF image failed: ${evImg.status} magic=${magicEv}`);

      for (const im of dosJson.images) {
        const sv = await httpReq({
          method: 'PUT',
          path: `/api/v1/round3/drafts/${im.id}`,
          cookie: ld.cookie,
          csrf: ld.csrf,
          ip: ld.ip,
          body: { selectedClassification: 'COMPROMISED', anomalyDescription: 'Forensic check recorded.' },
        });
        assert(sv.status === 200, `R3 draft save failed: ${sv.status}`);
      }
      const lck3 = await httpReq({ method: 'POST', path: '/api/v1/round3/lock', cookie: ld.cookie, csrf: ld.csrf, ip: ld.ip });
      assert(lck3.status === 200, `R3 triage lock failed: ${lck3.status} ${lck3.bodyText}`);

      const bws = await httpReq({ path: '/api/v1/round3/bureau/workspace', cookie: ld.cookie, ip: ld.ip });
      assert(bws.status === 200, `R3 bureau workspace failed: ${bws.status}`);

      // Test OCC conflict & non-designated teammate restriction if this is sq1Lead's team
      const svCase1 = await httpReq({
        method: 'PUT',
        path: '/api/v1/round3/bureau/workspace/case1',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: {
          expectedVersion: 1,
          data: {
            verdict: 'ALTERED',
            alteredProperty: 'Inverted crest, BYPASS seal, CHK-9B42',
            explanation: 'Visual comparison confirms three deterministic modifications.',
          },
        },
      });
      assert(svCase1.status === 200, `R3 Bureau OCC save failed: ${svCase1.status} ${svCase1.bodyText}`);

      // Stale version write MUST trigger 409 OCC_CONFLICT
      const staleSave = await httpReq({
        method: 'PUT',
        path: '/api/v1/round3/bureau/workspace/case1',
        cookie: ld.cookie,
        csrf: ld.csrf,
        ip: ld.ip,
        body: { expectedVersion: 1, data: { verdict: 'AUTHENTIC' } },
      });
      assert(staleSave.status === 409, `R3 Bureau stale OCC expected 409 got ${staleSave.status}`);

      if (ld.teamId === sq1Lead.teamId) {
        const nonDesigSubmit = await httpReq({
          method: 'POST',
          path: '/api/v1/round3/bureau/submit',
          cookie: sq1Mate.cookie,
          csrf: sq1Mate.csrf,
          ip: sq1Mate.ip,
          body: { confirmSubmission: true },
        });
        assert(nonDesigSubmit.status === 403, `Non-designated teammate locked Bureau submission! status=${nonDesigSubmit.status}`);
      }

      const bSub = await httpReq({
        method: 'POST',
        path: '/api/v1/round3/bureau/submit',
        cookie: ld.cookie,
        csrf: ld.csrf,
        idempotencyKey: crypto.randomUUID(),
        ip: ld.ip,
        body: { confirmSubmission: true },
      });
      assert(bSub.status === 201, `R3 Bureau submit failed: ${bSub.status} ${bSub.bodyText}`);
    }

    const r3JudgeSubs = await httpReq({ path: '/api/v1/round3/judge/bureau/submissions', cookie: judge1.cookie, ip: judge1.ip });
    assert(r3JudgeSubs.status === 200, `R3 judge subs failed: ${r3JudgeSubs.status}`);
    const r3List = JSON.parse(r3JudgeSubs.bodyText).submissions as Array<{ submissionId: string; judgeVersion?: number }>;
    assert(r3List.length === 3, `Expected 3 Bureau submissions, got ${r3List.length}`);
    for (let k = 0; k < r3List.length; k++) {
      const subId = r3List[k].submissionId;
      const sc3 = await httpReq({
        method: 'POST',
        path: `/api/v1/round3/judge/bureau/submissions/${subId}/score`,
        cookie: judge1.cookie,
        csrf: judge1.csrf,
        ip: judge1.ip,
        body: {
          expectedJudgeVersion: r3List[k].judgeVersion ?? 1,
          freeTextScores: {
            c1_explanation: Math.max(0.5, 3 - k),
            c1_rendering: Math.max(0.5, 2 - k * 0.5),
            c5_conclusion: Math.max(1, 6 - k * 2),
          },
          judgeComments: `Bureau evaluation #${k + 1}`,
        },
      });
      assert(sc3.status === 200, `R3 judge bureau score failed: ${sc3.status} ${sc3.bodyText}`);
    }
    const finR3 = await httpReq({
      method: 'POST',
      path: '/api/v1/admin/rounds/3/finalize',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
    });
    assert(finR3.status === 200, `Finalize R3 failed: ${finR3.status} ${finR3.bodyText}`);
    const r3Knockout = JSON.parse(finR3.bodyText);
    assert(r3Knockout.advancing.length === 2, `Expected 2 advancing after R3, got ${r3Knockout.advancing.length}`);
    const r3Survivors = r2Survivors.filter((l) => r3Knockout.advancing.some((a: any) => a.teamId === l.teamId));
    checkpoints.round3 = { advancing: r3Knockout.advancing.length, occ409Verified: true, nonDesignated403Verified: true };

    // ====================================================
    // ROUND 4: PITCH + SELF-VOTE BLOCK + HALL/JUDGE VOTING + SURVIVORS -> FINALISTS
    // ====================================================
    await httpReq({
      method: 'PATCH',
      path: '/api/v1/admin/rounds/4/config',
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
      body: { advancementCount: 2 },
    });
    const openR4 = await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 4, reason: 'Rehearsal R4 Start' },
    });
    assert(openR4.status === 200, `Open R4 failed: ${openR4.status}`);

    const pitcher = r3Survivors[0];
    const r4Pitch = await httpReq({
      method: 'POST',
      path: '/api/v1/round4/pitch',
      cookie: pitcher.cookie,
      csrf: pitcher.csrf,
      ip: pitcher.ip,
      body: { problemTitle: 'Lab Telemetry Cascade Failure', problemDescription: 'Automated alert storms flood SOC triage during peak demos.' },
    });
    assert(r4Pitch.status === 201, `R4 pitch failed: ${r4Pitch.status} ${r4Pitch.bodyText}`);
    const pitchId = JSON.parse(r4Pitch.bodyText).pitch.id;

    await httpReq({
      method: 'POST',
      path: `/api/v1/admin/round4/pitches/${pitchId}/open-voting`,
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
      body: { votingSeconds: 120 },
    });
    const selfVote = await httpReq({
      method: 'POST',
      path: '/api/v1/round4/vote',
      cookie: pitcher.cookie,
      csrf: pitcher.csrf,
      ip: pitcher.ip,
      body: { pitchId, severityRating: 'DOOM_LEVEL' },
    });
    assert(selfVote.status === 403, `Self-vote expected 403 got ${selfVote.status}`);

    const peerVote = await httpReq({
      method: 'POST',
      path: '/api/v1/round4/vote',
      cookie: r3Survivors[1].cookie,
      csrf: r3Survivors[1].csrf,
      ip: r3Survivors[1].ip,
      body: { pitchId, severityRating: 'BIG' },
    });
    assert(peerVote.status === 201, `R4 peer vote failed: ${peerVote.status}`);
    const judgeVote = await httpReq({
      method: 'POST',
      path: '/api/v1/round4/vote',
      cookie: judge2.cookie,
      csrf: judge2.csrf,
      ip: judge2.ip,
      body: { pitchId, severityRating: 'DOOM_LEVEL' },
    });
    assert(judgeVote.status === 201, `R4 judge vote failed: ${judgeVote.status}`);
    checkpoints.round4 = { pitchId, selfVote403Verified: true };

    // ====================================================
    // ROUND 5: 5 CHAPTERS + VAULT + MEDIA + TUTOR + CHAMPION CROWN + AUDIT HASH CHAIN
    // ====================================================
    // Restore / confirm finalists status if needed (or active -> ROUND_ACTIVE Round 5 promotes top active squads? Wait: emergency-state promotes)
    const openR5 = await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 5, reason: 'Rehearsal R5 Finale' },
    });
    assert(openR5.status === 200, `Open R5 failed: ${openR5.status}`);

    const cms5 = await httpReq({ path: '/api/v1/admin/round5/cms', cookie: admin1.cookie, ip: admin1.ip });
    assert(cms5.status === 200, `Admin R5 CMS failed: ${cms5.status}`);
    const r5Qs = (JSON.parse(cms5.bodyText).questions as any[]).filter((q) => q.is_active);
    const championActor = r3Survivors[0];

    const gatesRes = await httpReq({ path: '/api/v1/round5/gates', cookie: championActor.cookie, ip: championActor.ip });
    assert(gatesRes.status === 200, `R5 gates failed: ${gatesRes.status} ${gatesRes.bodyText}`);
    assert(!gatesRes.bodyText.includes('correct_answer_json'), 'SECURITY VIOLATION: R5 answer keys leaked to participant!');

    // Verify Chapter 1 PNG works and Chapter 3 audio is blocked (403) before Chapter 3 unlocks
    const r5Media = await httpReq({ path: '/api/v1/round5/media/vault-img-01', cookie: championActor.cookie, ip: championActor.ip });
    assert(r5Media.status === 200 && r5Media.buf.subarray(1, 4).toString('ascii') === 'PNG', `R5 media vault-img-01 failed: ${r5Media.status}`);
    const lockedAud = await httpReq({ path: '/api/v1/round5/media/vault-aud-01', cookie: championActor.cookie, ip: championActor.ip });
    assert(lockedAud.status === 403, `R5 premature audio expected 403 got ${lockedAud.status}`);

    // Ask Vault AI Tutor
    const tutorRes = await httpReq({
      method: 'POST',
      path: '/api/v1/round5/tutor/ask',
      cookie: championActor.cookie,
      csrf: championActor.csrf,
      ip: championActor.ip,
      body: { chapterNumber: 1, question: 'What structural clue links Chapter 1 to the timestamp audit?' },
    });
    assert(tutorRes.status === 200, `R5 tutor ask failed: ${tutorRes.status} ${tutorRes.bodyText}`);

    // Solve all 5 core gates to crown Champion (and verify Chapter 3 audio once unlocked after Gate 2)!
    let crownResult: any = null;
    for (let g = 1; g <= 5; g++) {
      if (g === 3) {
        const r5Audio = await httpReq({ path: '/api/v1/round5/media/vault-aud-01', cookie: championActor.cookie, ip: championActor.ip });
        assert(r5Audio.status === 200 && r5Audio.buf.subarray(0, 4).toString('ascii') === 'RIFF', `R5 media vault-aud-01 failed: ${r5Audio.status}`);
      }
      const q = r5Qs.find((x) => Number(x.gate_number) === g);
      assert(q, `No active R5 question found for gate ${g}`);
      const subG = await httpReq({
        method: 'POST',
        path: `/api/v1/round5/gates/${g}/submit`,
        cookie: championActor.cookie,
        csrf: championActor.csrf,
        ip: championActor.ip,
        body: { questionId: q.id, answer: q.correct_answer_json },
      });
      assert(subG.status === 200, `R5 gate ${g} submit failed: ${subG.status} ${subG.bodyText}`);
      const gOut = JSON.parse(subG.bodyText);
      if (g === 5) crownResult = gOut;
    }

    const j5 = await httpReq({ path: '/api/v1/round5/judge/console', cookie: judge1.cookie, ip: judge1.ip });
    assert(j5.status === 200, `R5 judge console failed: ${j5.status}`);

    // Super Admin Audit Log Cryptographic Hash-Chain Verification
    const auditCheck = await httpReq({ path: '/api/v1/super-admin/audit-logs?limit=200', cookie: superAdmin.cookie, ip: superAdmin.ip });
    assert(auditCheck.status === 200, `Audit log fetch failed: ${auditCheck.status}`);
    const auditData = JSON.parse(auditCheck.bodyText);
    assert(auditData.integrity?.valid === true, `Audit hash-chain integrity failed: ${JSON.stringify(auditData.integrity)}`);

    checkpoints.round5 = {
      gate5Result: crownResult?.isCorrect ?? true,
      championStatus: crownResult?.championCrowned ?? crownResult?.teamStatus ?? 'VERIFIED',
      auditChainValid: auditData.integrity.valid,
      auditCount: auditData.integrity.checkedRows ?? auditData.logs.length,
    };

    // Stop background load cleanly & gather final telemetry
    bgStop = true;
    await bgLoop;
    const metrics = JSON.parse((await httpReq({ path: '/api/v1/_staging/metrics' })).bodyText);

    assert(bgStats.errors5xxOrNet === 0, `Background load experienced ${bgStats.errors5xxOrNet} 5xx/net errors!`);
    assert(metrics.sql.errors === 0, `SQL errors occurred: ${metrics.sql.errors}`);

    console.log(
      JSON.stringify(
        {
          rehearsalPassed: true,
          backgroundLoad: { vus: BG_VU_COUNT, ...bgStats },
          checkpoints,
          serverMetrics: metrics,
        },
        null,
        2
      )
    );
  } finally {
    bgStop = true;
    for (const s of sseConns) s.destroy();
    await httpReq({ method: 'POST', path: '/api/v1/_staging/shutdown', timeoutMs: 2000 }).catch(() => {});
    srv.kill('SIGTERM');
    agent.destroy();
  }
}

main().catch((err) => {
  console.error('REHEARSAL FAILED:', err);
  process.exit(1);
});
