import { spawn, ChildProcess } from 'child_process';
import crypto from 'crypto';
import http from 'http';
import path from 'path';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.STAGING_LOAD_PORT || 4195);
const BASE_URL = `http://127.0.0.1:${PORT}`;

const args = new Map<string, string>();
for (const raw of process.argv.slice(2)) {
  const [k, v] = raw.replace(/^--/, '').split('=');
  if (k) args.set(k, v ?? '1');
}
const MODE = args.get('mode') || 'matrix'; // baseline | 100 | 200 | 300 | burst | endurance | nat | matrix
const SINGLE_NAT_IP = args.get('nat') === '1' || MODE === 'nat';

const agent = new http.Agent({ keepAlive: true, maxSockets: 180, keepAliveMsecs: 15_000 });
const jitter = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, Math.random() * ms)) : Promise.resolve());

interface Sample {
  op: string;
  status: number;
  ms: number;
  bytes: number;
  err?: string;
}

interface SessionUser {
  username: string;
  userId: string;
  teamId?: string;
  ip: string;
  cookie: string;
  csrf: string;
}

function httpReq(opts: {
  method?: string;
  path: string;
  cookie?: string;
  csrf?: string;
  idempotencyKey?: string;
  ip?: string;
  headers?: Record<string, string>;
  body?: any;
  timeoutMs?: number;
}): Promise<{ status: number; ms: number; bytes: number; bodyText: string; setCookie: string | null; err?: string }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const u = new URL(`${BASE_URL}${opts.path}`);
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : null;
    const headers: Record<string, string> = { ...(opts.headers || {}) };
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
            bodyText: buf.toString('utf8'),
            setCookie: cookieVal,
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('TIMEOUT')));
    req.on('error', (err) => {
      resolve({ status: 0, ms: performance.now() - t0, bytes: 0, bodyText: '', setCookie: null, err: err.message });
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
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers },
      () => resolve(req)
    );
    req.on('error', () => resolve(req));
    req.end();
  });
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return Number(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))].toFixed(1));
}

function summarize(op: string, samples: Sample[], durationSec: number) {
  const list = op === 'ALL' ? samples : samples.filter((s) => s.op === op);
  const times = list.map((s) => s.ms).sort((a, b) => a - b);
  const err5xx = list.filter((s) => s.status === 0 || s.status >= 500);
  const rate429 = list.filter((s) => s.status === 429);
  const other4xx = list.filter((s) => s.status >= 400 && s.status < 500 && s.status !== 409 && s.status !== 423 && s.status !== 429);
  const sum = times.reduce((a, b) => a + b, 0);
  const bytes = list.reduce((a, b) => a + b.bytes, 0);
  const errCounts = new Map<string, number>();
  for (const e of err5xx) {
    const k = e.status >= 500 ? `HTTP_${e.status}:${e.err || ''}` : `NET:${e.err || 'unknown'}`;
    errCounts.set(k, (errCounts.get(k) ?? 0) + 1);
  }
  return {
    op,
    count: list.length,
    rps: durationSec > 0 ? Number((list.length / durationSec).toFixed(1)) : 0,
    avgMs: list.length ? Number((sum / list.length).toFixed(1)) : 0,
    p50Ms: pct(times, 50),
    p90Ms: pct(times, 90),
    p95Ms: pct(times, 95),
    p99Ms: pct(times, 99),
    maxMs: times.length ? Number(times[times.length - 1].toFixed(1)) : 0,
    err5xxOrTimeout: err5xx.length,
    errRatePct: list.length ? Number(((err5xx.length / list.length) * 100).toFixed(2)) : 0,
    errorBreakdown: Object.fromEntries(errCounts),
    status429: rate429.length,
    unexpected4xx: other4xx.length,
    mbTransferred: Number((bytes / 1024 / 1024).toFixed(2)),
  };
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
      const txt = d.toString();
      if (txt.includes('STAGING_LOAD_SERVER_READY')) {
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

async function loginUser(username: string, password: string, ip: string): Promise<SessionUser> {
  const r = await httpReq({ method: 'POST', path: '/api/v1/auth/login', body: { username, password }, ip });
  const parsed = JSON.parse(r.bodyText || '{}');
  if (r.status !== 200 || !r.setCookie) {
    throw new Error(`Login failed for ${username}: status=${r.status} body=${r.bodyText}`);
  }
  return {
    username,
    userId: parsed.user.userId,
    teamId: parsed.user.teamId,
    ip,
    cookie: r.setCookie,
    csrf: parsed.csrfToken,
  };
}

async function runScenario(opts: {
  label: string;
  userCount: number;
  durationSec?: number;
  burstMode?: boolean;
  fullRounds?: boolean;
  singleNat?: boolean;
}) {
  await httpReq({ method: 'POST', path: '/api/v1/_staging/reset-round-data' });
  await httpReq({ method: 'POST', path: '/api/v1/_staging/reset-metrics' });

  const superAdmin = await loginUser('load_super', 'LoadStaff#2026!', '10.0.0.2');
  const admin1 = await loginUser('load_admin1', 'LoadStaff#2026!', '10.0.0.3');
  const judge1 = await loginUser('load_judge1', 'LoadStaff#2026!', '10.0.0.4');
  const judge2 = await loginUser('load_judge2', 'LoadStaff#2026!', '10.0.0.5');

  const metaRes = await httpReq({ path: '/api/v1/_staging/state-counts' });
  const stagingInfo = JSON.parse(metaRes.bodyText);
  const r1AssetId: string = stagingInfo.assets.r1RefAssetId;
  const r3Images: Array<{ id: string; competition_asset_id: string }> = stagingInfo.assets.r3Images;
  const r5Questions: Array<{ id: string; gate_number: number }> = stagingInfo.assets.r5Questions;

  const samples: Sample[] = [];
  const sseConns: http.ClientRequest[] = [];
  const t0 = performance.now();
  const makeIp = (i: number) => (SINGLE_NAT_IP || opts.singleNat ? '10.99.0.1' : `10.20.${Math.floor(i / 250)}.${(i % 250) + 1}`);

  // Open Round 1 Active
  await httpReq({
    method: 'POST',
    path: '/api/v1/super-admin/emergency-state',
    cookie: superAdmin.cookie,
    csrf: superAdmin.csrf,
    ip: superAdmin.ip,
    body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 1, reason: `Load test ${opts.label} R1` },
  });

  // 1. Concurrent Login Wave (batched naturally in burst or staggered ramp)
  const vusers: SessionUser[] = [];
  const batchSize = opts.burstMode ? opts.userCount : 50;
  for (let start = 0; start < opts.userCount; start += batchSize) {
    const sliceLen = Math.min(batchSize, opts.userCount - start);
    await Promise.all(
      Array.from({ length: sliceLen }, async (_, j) => {
        const idx = start + j + 1;
        const uname = `load${String(idx).padStart(3, '0')}`;
        const ip = makeIp(idx);
        const res = await httpReq({
          method: 'POST',
          path: '/api/v1/auth/login',
          body: { username: uname, password: 'LoadPass#2026!' },
          ip,
        });
        samples.push({ op: 'login', status: res.status, ms: res.ms, bytes: res.bytes, err: res.err });
        if (res.status === 200 && res.setCookie) {
          const parsed = JSON.parse(res.bodyText);
          vusers.push({
            username: uname,
            userId: parsed.user.userId,
            teamId: parsed.user.teamId,
            ip,
            cookie: res.setCookie,
            csrf: parsed.csrfToken,
          });
        }
      })
    );
  }

  // 2. Open SSE connections + Static HTML + Dashboard State + Time + Display Pulse
  sseConns.push(await openSse('10.0.0.50'));
  sseConns.push(await openSse('10.0.0.51'));
  await Promise.all(
    vusers.map(async (vu, i) => {
      if (!opts.burstMode) await jitter(Math.min(400, opts.userCount));
      else await jitter(80);
      const h = await httpReq({ path: '/app', cookie: vu.cookie, ip: vu.ip });
      samples.push({ op: 'frontend_shell', status: h.status, ms: h.ms, bytes: h.bytes, err: h.err });
      sseConns.push(await openSse(vu.ip, vu.cookie));
      const [st, tm] = await Promise.all([
        httpReq({ path: '/api/v1/event/state', cookie: vu.cookie, ip: vu.ip }),
        httpReq({ path: '/api/v1/time', cookie: vu.cookie, ip: vu.ip }),
      ]);
      samples.push({ op: 'event_state', status: st.status, ms: st.ms, bytes: st.bytes, err: st.err });
      samples.push({ op: 'time_sync', status: tm.status, ms: tm.ms, bytes: tm.bytes, err: tm.err });
      if (i === 0) void i;
    })
  );

  // 3. Round 1 Workspace + Projector Reference Media Burst + Legacy/Team Submit Race
  await httpReq({
    method: 'POST',
    path: '/api/v1/admin/projector/scene',
    cookie: admin1.cookie,
    csrf: admin1.csrf,
    ip: admin1.ip,
    body: { scene: 'R1_REFERENCE_15S' },
  });

  await Promise.all([
    ...vusers.map(async (vu, i) => {
      const ws = await httpReq({ path: '/api/v1/round1/workspace?page=1&pageSize=8', cookie: vu.cookie, ip: vu.ip });
      samples.push({ op: 'r1_workspace', status: ws.status, ms: ws.ms, bytes: ws.bytes, err: ws.err });
      if (r1AssetId) {
        const refImg = await httpReq({ path: `/api/v1/media/display/${r1AssetId}`, cookie: vu.cookie, ip: vu.ip });
        samples.push({ op: 'r1_ref_image', status: refImg.status, ms: refImg.ms, bytes: refImg.bytes, err: refImg.err });
      }
      // 1 representative per squad + duplicate race retries from teammates
      const idemKey = crypto.randomUUID();
      const sub = await httpReq({
        method: 'POST',
        path: '/api/v1/round1/submission',
        cookie: vu.cookie,
        csrf: vu.csrf,
        idempotencyKey: idemKey,
        ip: vu.ip,
        body: { promptText: `Stark rooftop blueprint scene by ${vu.username} under rain` },
      });
      samples.push({ op: 'r1_submit', status: sub.status, ms: sub.ms, bytes: sub.bytes, err: sub.err });
      if (i % 6 === 0) {
        const retry = await httpReq({
          method: 'POST',
          path: '/api/v1/round1/submission',
          cookie: vu.cookie,
          csrf: vu.csrf,
          idempotencyKey: idemKey,
          ip: vu.ip,
          body: { promptText: `Stark rooftop blueprint scene by ${vu.username} under rain` },
        });
        samples.push({ op: 'r1_idem_retry', status: retry.status, ms: retry.ms, bytes: retry.bytes, err: retry.err });
      }
    }),
    httpReq({ path: '/api/v1/event/display-pulse', ip: '10.0.0.50' }).then((dp) =>
      samples.push({ op: 'display_pulse', status: dp.status, ms: dp.ms, bytes: dp.bytes, err: dp.err })
    ),
    httpReq({ path: '/api/v1/admin/teams', cookie: admin1.cookie, ip: admin1.ip }).then((ad) =>
      samples.push({ op: 'admin_teams', status: ad.status, ms: ad.ms, bytes: ad.bytes, err: ad.err })
    ),
    httpReq({ path: '/api/v1/round1/judge/entries', cookie: judge1.cookie, ip: judge1.ip }).then((jg) =>
      samples.push({ op: 'judge_r1', status: jg.status, ms: jg.ms, bytes: jg.bytes, err: jg.err })
    ),
  ]);

  if (opts.fullRounds) {
    // 4. Round 2 Overhaul Workspace + Breach Chat
    await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 2, reason: `Load test ${opts.label} R2` },
    });
    await Promise.all(
      vusers.map(async (vu, i) => {
        const r2ws = await httpReq({ path: '/api/v1/round2/workspace', cookie: vu.cookie, ip: vu.ip });
        samples.push({ op: 'r2_workspace', status: r2ws.status, ms: r2ws.ms, bytes: r2ws.bytes, err: r2ws.err });
        if (i % 4 === 0) {
          const ch = await httpReq({
            method: 'POST',
            path: '/api/v1/round2/challenges/1/breach-chat',
            cookie: vu.cookie,
            csrf: vu.csrf,
            ip: vu.ip,
            body: { message: 'Explain the latency trade-off without using banned protocol terms.' },
          });
          samples.push({ op: 'r2_breach_chat', status: ch.status, ms: ch.ms, bytes: ch.bytes, err: ch.err });
        }
      })
    );

    // 5. Round 3 — 10-Image Triage + Bureau Workspace + Heavy Image Delivery + Draft Saves
    await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 3, reason: `Load test ${opts.label} R3` },
    });
    await Promise.all(
      vusers.map(async (vu, i) => {
        await jitter(Math.min(350, opts.userCount));
        const [dos, bws, ev1a, evdiff] = await Promise.all([
          httpReq({ path: '/api/v1/round3/dossiers', cookie: vu.cookie, ip: vu.ip }),
          httpReq({ path: '/api/v1/round3/bureau/workspace', cookie: vu.cookie, ip: vu.ip }),
          httpReq({ path: '/api/v1/round3/bureau/assets/EV-1A', cookie: vu.cookie, ip: vu.ip }),
          httpReq({ path: '/api/v1/round3/bureau/assets/EV-1DIFF', cookie: vu.cookie, ip: vu.ip }),
        ]);
        samples.push({ op: 'r3_dossiers', status: dos.status, ms: dos.ms, bytes: dos.bytes, err: dos.err });
        samples.push({ op: 'r3_bureau_ws', status: bws.status, ms: bws.ms, bytes: bws.bytes, err: bws.err });
        samples.push({ op: 'r3_bureau_img', status: ev1a.status, ms: ev1a.ms, bytes: ev1a.bytes, err: ev1a.err });
        samples.push({ op: 'r3_bureau_img', status: evdiff.status, ms: evdiff.ms, bytes: evdiff.bytes, err: evdiff.err });

        // Fetch 4 archive PNGs sequentially/paired cleanly (like browser connection pool per origin)
        for (const img of r3Images.slice(0, 4)) {
          const pImg = await httpReq({ path: `/api/v1/media/private/${img.competition_asset_id}`, cookie: vu.cookie, ip: vu.ip });
          samples.push({ op: 'r3_private_img', status: pImg.status, ms: pImg.ms, bytes: pImg.bytes, err: pImg.err });
        }

        // First member of each squad saves triage + case1 draft
        if (i % 4 === 0 && r3Images[0]) {
          const d = await httpReq({
            method: 'PUT',
            path: `/api/v1/round3/drafts/${r3Images[0].id}`,
            cookie: vu.cookie,
            csrf: vu.csrf,
            ip: vu.ip,
            body: { selectedClassification: 'COMPROMISED', anomalyDescription: 'clock 13:75 mismatch' },
          });
          samples.push({ op: 'r3_triage_save', status: d.status, ms: d.ms, bytes: d.bytes, err: d.err });
          const c1 = await httpReq({
            method: 'PUT',
            path: '/api/v1/round3/bureau/workspace/case1',
            cookie: vu.cookie,
            csrf: vu.csrf,
            ip: vu.ip,
            body: {
              expectedVersion: 1,
              data: {
                verdict: 'ALTERED',
                alteredProperty: 'Inverted red crest, crate BYPASS seal, stamp CHK-9B42',
                explanation: 'Three physical overlays differ while 960x640 grid and wall clock match.',
              },
            },
          });
          samples.push({ op: 'r3_occ_save', status: c1.status, ms: c1.ms, bytes: c1.bytes, err: c1.err });
        }
      })
    );

    // 6. Round 4 Pitch + All-VU Concurrent Vote Spike
    await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 4, reason: `Load test ${opts.label} R4` },
    });
    const pitchRes = await httpReq({
      method: 'POST',
      path: '/api/v1/round4/pitch',
      cookie: vusers[0].cookie,
      csrf: vusers[0].csrf,
      ip: vusers[0].ip,
      body: { problemTitle: 'Wi-Fi Throttling Villain', problemDescription: 'Lab bandwidth collapses during team demos.' },
    });
    const pitchId = JSON.parse(pitchRes.bodyText).pitch.id;
    await httpReq({
      method: 'POST',
      path: `/api/v1/admin/round4/pitches/${pitchId}/open-voting`,
      cookie: admin1.cookie,
      csrf: admin1.csrf,
      ip: admin1.ip,
      body: { votingSeconds: 120 },
    });
    await Promise.all([
      ...vusers.filter((vu) => vu.teamId !== vusers[0].teamId).map(async (vu) => {
        const vt = await httpReq({
          method: 'POST',
          path: '/api/v1/round4/vote',
          cookie: vu.cookie,
          csrf: vu.csrf,
          ip: vu.ip,
          body: { pitchId, severityRating: 'BIG' },
        });
        samples.push({ op: 'r4_vote', status: vt.status, ms: vt.ms, bytes: vt.bytes, err: vt.err });
      }),
      httpReq({
        method: 'POST',
        path: '/api/v1/round4/vote',
        cookie: judge2.cookie,
        csrf: judge2.csrf,
        ip: judge2.ip,
        body: { pitchId, severityRating: 'DOOM_LEVEL' },
      }).then((jv) => samples.push({ op: 'judge_r4_vote', status: jv.status, ms: jv.ms, bytes: jv.bytes, err: jv.err })),
    ]);

    // 7. Round 5 Gates + Media + Leaderboard Read Burst
    await httpReq({
      method: 'POST',
      path: '/api/v1/super-admin/emergency-state',
      cookie: superAdmin.cookie,
      csrf: superAdmin.csrf,
      ip: superAdmin.ip,
      body: { targetStatus: 'ROUND_ACTIVE', roundNumber: 5, reason: `Load test ${opts.label} R5` },
    });
    const g1q = r5Questions.find((q) => q.gate_number === 1);
    await Promise.all(
      vusers.map(async (vu, i) => {
        const [g, lb] = await Promise.all([
          httpReq({ path: '/api/v1/round5/gates', cookie: vu.cookie, ip: vu.ip }),
          httpReq({ path: '/api/v1/event/leaderboard/1', cookie: vu.cookie, ip: vu.ip }),
        ]);
        samples.push({ op: 'r5_gates', status: g.status, ms: g.ms, bytes: g.bytes, err: g.err });
        samples.push({ op: 'leaderboard', status: lb.status, ms: lb.ms, bytes: lb.bytes, err: lb.err });
        if (i % 4 === 0 && g1q) {
          const sub5 = await httpReq({
            method: 'POST',
            path: '/api/v1/round5/gates/1/submit',
            cookie: vu.cookie,
            csrf: vu.csrf,
            ip: vu.ip,
            body: { questionId: g1q.id, answer: 'CORRIDOR-07B' },
          });
          samples.push({ op: 'r5_gate1_submit', status: sub5.status, ms: sub5.ms, bytes: sub5.bytes, err: sub5.err });
        }
      })
    );
  }

  // Optional Endurance Loop (mixed polling every 2s across N VUs + Display + Judge)
  let metricsStart: any = null;
  let metricsEnd: any = null;
  metricsStart = JSON.parse((await httpReq({ path: '/api/v1/_staging/metrics' })).bodyText);

  if (opts.durationSec && opts.durationSec > 0) {
    const endUntil = Date.now() + opts.durationSec * 1000;
    while (Date.now() < endUntil) {
      await Promise.all([
        ...vusers.filter((_, i) => i % 2 === 0).map(async (vu) => {
          const r = await httpReq({ path: '/api/v1/round3/bureau/workspace', cookie: vu.cookie, ip: vu.ip });
          samples.push({ op: 'endurance_r3_poll', status: r.status, ms: r.ms, bytes: r.bytes, err: r.err });
          const s = await httpReq({ path: '/api/v1/event/state', cookie: vu.cookie, ip: vu.ip });
          samples.push({ op: 'endurance_state_poll', status: s.status, ms: s.ms, bytes: s.bytes, err: s.err });
        }),
        httpReq({ path: '/api/v1/event/display-pulse', ip: '10.0.0.50' }).then((dp) =>
          samples.push({ op: 'display_pulse', status: dp.status, ms: dp.ms, bytes: dp.bytes, err: dp.err })
        ),
        httpReq({ path: '/api/v1/round3/judge/bureau/submissions', cookie: judge1.cookie, ip: judge1.ip }).then((jg) =>
          samples.push({ op: 'judge_r3_poll', status: jg.status, ms: jg.ms, bytes: jg.bytes, err: jg.err })
        ),
      ]);
      await new Promise((r) => setTimeout(r, 1200));
    }
  }

  metricsEnd = JSON.parse((await httpReq({ path: '/api/v1/_staging/metrics' })).bodyText);
  const finalCounts = JSON.parse((await httpReq({ path: '/api/v1/_staging/state-counts' })).bodyText).counts;

  for (const s of sseConns) s.destroy();
  const totalSec = (performance.now() - t0) / 1000;

  return {
    label: opts.label,
    userCount: opts.userCount,
    loggedIn: vusers.length,
    durationSec: Number(totalSec.toFixed(2)),
    overall: summarize('ALL', samples, totalSec),
    ops: [
      'login',
      'frontend_shell',
      'event_state',
      'time_sync',
      'r1_workspace',
      'r1_ref_image',
      'r1_submit',
      'r1_idem_retry',
      'r2_workspace',
      'r2_breach_chat',
      'r3_dossiers',
      'r3_bureau_ws',
      'r3_bureau_img',
      'r3_private_img',
      'r3_triage_save',
      'r3_occ_save',
      'r4_vote',
      'r5_gates',
      'leaderboard',
      'endurance_r3_poll',
      'endurance_state_poll',
      'display_pulse',
      'admin_teams',
      'judge_r1',
      'judge_r3_poll',
    ]
      .map((op) => summarize(op, samples, totalSec))
      .filter((x) => x.count > 0),
    integrityCounts: finalCounts,
    serverMetricsStart: metricsStart,
    serverMetricsEnd: metricsEnd,
  };
}

async function main() {
  const srv = await startStagingServer();
  const results: any[] = [];
  try {
    if (MODE === 'baseline' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_1_BASELINE_10VU', userCount: 10, fullRounds: true }));
    }
    if (MODE === '100' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_2_NORMAL_100VU', userCount: 100, fullRounds: true }));
    }
    if (MODE === '200' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_3_PEAK_200VU', userCount: 200, fullRounds: true }));
    }
    if (MODE === '300' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_4_TARGET_300VU', userCount: 300, fullRounds: true }));
    }
    if (MODE === 'burst' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_5_BURST_300VU', userCount: 300, burstMode: true, fullRounds: false }));
    }
    if (MODE === 'endurance' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_6_ENDURANCE_200VU_20S', userCount: 200, durationSec: 20, fullRounds: true }));
    }
    if (MODE === 'nat' || MODE === 'matrix') {
      results.push(await runScenario({ label: 'SCENARIO_7_SINGLE_NAT_200VU', userCount: 200, fullRounds: true, singleNat: true }));
    }

    console.log(JSON.stringify({ mode: MODE, results }, null, 2));
  } finally {
    await httpReq({ method: 'POST', path: '/api/v1/_staging/shutdown', timeoutMs: 2000 }).catch(() => {});
    srv.kill('SIGTERM');
    agent.destroy();
  }
}

main().catch((err) => {
  console.error('STAGING LOAD ERROR:', err);
  process.exit(1);
});
