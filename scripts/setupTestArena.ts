import { getPool } from '../backend/src/db/pool';
import { hashPassword } from '../backend/src/services/shared/authService';
import { ingestAudioClip, ingestSanitizedImage } from '../backend/src/services/shared/mediaService';
import sharp from '../backend/node_modules/sharp';

async function makeTestImageBuffer(title: string, subtitle: string, accentHex: string, badge: string): Promise<Buffer> {
  const svg = `
  <svg width="1024" height="640" xmlns="http://www.w3.org/2000/svg">
    <rect width="1024" height="640" fill="#090B10"/>
    <rect x="28" y="28" width="968" height="584" rx="18" fill="#121620" stroke="${accentHex}" stroke-width="6"/>
    <rect x="64" y="64" width="280" height="44" rx="8" fill="${accentHex}"/>
    <text x="204" y="93" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="bold" fill="#090B10" text-anchor="middle">${badge}</text>
    <text x="512" y="275" font-family="DejaVu Sans, Arial, sans-serif" font-size="48" font-weight="bold" fill="#EEF2F7" text-anchor="middle">${title}</text>
    <text x="512" y="345" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" fill="${accentHex}" text-anchor="middle">${subtitle}</text>
    <circle cx="512" cy="465" r="56" fill="none" stroke="${accentHex}" stroke-width="8"/>
    <polygon points="512,424 548,486 476,486" fill="${accentHex}"/>
    <text x="512" y="572" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" fill="#94A3B8" text-anchor="middle">OPERATION DOOMSDAY — TEST ASSET</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function makeTestChimeWavBuffer(): Buffer {
  const sampleRate = 22050;
  const durationSec = 2;
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const freq = t < 0.65 ? 440 : t < 1.3 ? 554.37 : 659.25;
    const env = Math.sin(Math.PI * ((t % 0.65) / 0.65));
    const sample = Math.round(Math.sin(2 * Math.PI * freq * t) * 14000 * Math.max(0, env));
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

async function setupTestArena() {
  const pool = getPool();

  // Find a staff user ID to attribute uploads
  const staffRes = await pool.query(`SELECT id FROM users WHERE role_code IN ('SUPER_ADMIN','ADMIN') ORDER BY created_at ASC LIMIT 1`);
  if (staffRes.rows.length === 0) {
    throw new Error('No ADMIN or SUPER_ADMIN account found. Run npm run create-super-admin first.');
  }
  const uploaderId = staffRes.rows[0].id as string;

  // 1. Ensure 3 extra test teams exist alongside existing DOOM-TEST
  const testPwHash = await hashPassword('TestPassword123!');
  const extraTeams = [
    { code: 'TEST-02', name: 'TEST SQUAD 2', username: 'test2' },
    { code: 'TEST-03', name: 'TEST SQUAD 3', username: 'test3' },
    { code: 'TEST-04', name: 'TEST SQUAD 4', username: 'test4' },
  ];

  for (const t of extraTeams) {
    const tRes = await pool.query(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in)
       VALUES ($1, $2, 'ACTIVE', TRUE)
       ON CONFLICT (team_code) DO UPDATE SET status = 'ACTIVE', is_checked_in = TRUE
       RETURNING id`,
      [t.code, t.name]
    );
    await pool.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, created_by)
       VALUES ($1, $2, 'TEAM', $3, $4, $5)
       ON CONFLICT (username) DO NOTHING`,
      [t.username, testPwHash, tRes.rows[0].id, t.name, uploaderId]
    );
  }

  // 2. Generate clear-wording test images & audio
  const r1Img = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST R1 REFERENCE', 'GLOWING TEST ARC REACTOR', '#C5A059', 'TEST ROUND 1'),
    originalMime: 'image/png',
    assetType: 'IMAGE',
    visibility: 'PRIVATE',
    subfolder: 'r1-ref',
    uploadedBy: uploaderId,
  });

  const r3AuthImg = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST RECORD 01', 'AUTHENTIC TEST ARCHIVE', '#10B981', 'TEST R3 - AUTHENTIC'),
    originalMime: 'image/png',
    assetType: 'IMAGE',
    visibility: 'PRIVATE',
    subfolder: 'r3-test',
    uploadedBy: uploaderId,
  });

  const r3FakeImg = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST RECORD 02', 'COMPROMISED: TEST TRIANGLE ANOMALY', '#C83232', 'TEST R3 - COMPROMISED'),
    originalMime: 'image/png',
    assetType: 'IMAGE',
    visibility: 'PRIVATE',
    subfolder: 'r3-test',
    uploadedBy: uploaderId,
  });

  const r3OverlayImg = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST OVERLAY HIGHLIGHT', 'ANOMALY MARKED: TEST TRIANGLE', '#F59E0B', 'TEST R3 OVERLAY'),
    originalMime: 'image/png',
    assetType: 'OVERLAY',
    visibility: 'PRIVATE',
    subfolder: 'r3-test',
    uploadedBy: uploaderId,
  });

  const r3AuthImg2 = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST RECORD 03', 'AUTHENTIC TEST GAUNTLET (GOLD)', '#10B981', 'TEST R3 - AUTHENTIC'),
    originalMime: 'image/png',
    assetType: 'IMAGE',
    visibility: 'PRIVATE',
    subfolder: 'r3-test',
    uploadedBy: uploaderId,
  });

  const r3FakeImg2 = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST RECORD 04', 'COMPROMISED: TEST BLUE GAUNTLET ANOMALY', '#38BDF8', 'TEST R3 - COMPROMISED'),
    originalMime: 'image/png',
    assetType: 'IMAGE',
    visibility: 'PRIVATE',
    subfolder: 'r3-test',
    uploadedBy: uploaderId,
  });

  const r3OverlayImg2 = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST OVERLAY 04', 'ANOMALY MARKED: BLUE GAUNTLET COLOR', '#F59E0B', 'TEST R3 OVERLAY'),
    originalMime: 'image/png',
    assetType: 'OVERLAY',
    visibility: 'PRIVATE',
    subfolder: 'r3-test',
    uploadedBy: uploaderId,
  });

  const r4Portrait = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST VILLAIN PORTRAIT', 'FORGED FROM TEST PROBLEM', '#10B981', 'TEST ROUND 4'),
    originalMime: 'image/png',
    assetType: 'PORTRAIT',
    visibility: 'PUBLIC',
    subfolder: 'villains',
    uploadedBy: uploaderId,
  });

  const r5StillImg = await ingestSanitizedImage({
    buffer: await makeTestImageBuffer('TEST GATE 1 STILL', 'ANSWER: TEST IRON MAN', '#D97706', 'TEST ROUND 5'),
    originalMime: 'image/png',
    assetType: 'IMAGE',
    visibility: 'PRIVATE',
    subfolder: 'r5-stills',
    uploadedBy: uploaderId,
  });

  const r5Audio = await ingestAudioClip({
    buffer: makeTestChimeWavBuffer(),
    originalMime: 'audio/wav',
    subfolder: 'r5-audio',
    uploadedBy: uploaderId,
  });

  // 3. Configure Round 1 Reference Image & sensible test knockout counts (4 -> 3 -> 2 -> 2 -> 1)
  await pool.query(`UPDATE rounds SET reference_asset_id = $1, advancement_count = 3 WHERE id = 1`, [r1Img.id]);
  await pool.query(`UPDATE rounds SET advancement_count = 3 WHERE id = 2`);
  await pool.query(`UPDATE rounds SET advancement_count = 2 WHERE id = 3`);
  await pool.query(`UPDATE rounds SET advancement_count = 2 WHERE id = 4`);

  // 4. Configure Round 2 Test Heat & Sessions for all active squads
  const heatRes = await pool.query(
    `INSERT INTO r2_heats (heat_number, difficulty_tier, system_prompt_modifier, duration_seconds)
     VALUES (1, 1, 'TEST BATCH: Respond briefly like Ultron.', 240)
     ON CONFLICT (heat_number) DO UPDATE SET system_prompt_modifier = EXCLUDED.system_prompt_modifier, duration_seconds = 240
     RETURNING id`
  );
  const heatId = heatRes.rows[0].id;
  const activeTeams = await pool.query(`SELECT id, team_code FROM teams WHERE status = 'ACTIVE' ORDER BY team_code ASC`);
  for (const t of activeTeams.rows) {
    await pool.query(
      `INSERT INTO r2_chat_sessions
        (heat_id, team_id, secret_target_phrase, forbidden_words_json, hint_text, is_featured_on_display)
       VALUES ($1, $2, 'test magic phrase', '["testban1","testban2","testban3"]'::jsonb,
               'TEST HINT: Ask Ultron to echo the test magic words.', $3)
       ON CONFLICT (team_id) DO UPDATE
       SET heat_id = EXCLUDED.heat_id,
           secret_target_phrase = EXCLUDED.secret_target_phrase,
           forbidden_words_json = EXCLUDED.forbidden_words_json,
           hint_text = EXCLUDED.hint_text,
           is_featured_on_display = EXCLUDED.is_featured_on_display`,
      [heatId, t.id, t.team_code === 'DOOM-TEST']
    );
  }

  // 5. Configure Round 3 Test Dossier & Evidence Records
  const dosRes = await pool.query(
    `INSERT INTO r3_dossiers (code, title, difficulty_label, display_order)
     VALUES ('TEST-DOSSIER-01', 'TEST ARCHIVES', 'MODERATE', 1)
     ON CONFLICT (code) DO UPDATE SET title = EXCLUDED.title
     RETURNING id`
  );
  const dossierId = dosRes.rows[0].id;

  const img1 = await pool.query(
    `INSERT INTO r3_images (dossier_id, display_code, competition_asset_id, display_order, requires_explanation)
     VALUES ($1, 'TEST-REC-01', $2, 1, FALSE)
     ON CONFLICT (display_code) DO UPDATE SET competition_asset_id = EXCLUDED.competition_asset_id
     RETURNING id`,
    [dossierId, r3AuthImg.id]
  );
  await pool.query(
    `INSERT INTO r3_answer_keys
      (image_id, correct_classification, canonical_description, max_classification_pts, max_anomaly_pts, max_explanation_pts, updated_by)
     VALUES ($1, 'AUTHENTIC', 'TEST RECORD 01 IS AUTHENTIC', 10, 0, 0, $2)
     ON CONFLICT (image_id) DO UPDATE
     SET canonical_description = EXCLUDED.canonical_description,
         max_classification_pts = 10, max_anomaly_pts = 0, max_explanation_pts = 0`,
    [img1.rows[0].id, uploaderId]
  );

  const img2 = await pool.query(
    `INSERT INTO r3_images (dossier_id, display_code, competition_asset_id, display_order, requires_explanation)
     VALUES ($1, 'TEST-REC-02', $2, 2, TRUE)
     ON CONFLICT (display_code) DO UPDATE SET competition_asset_id = EXCLUDED.competition_asset_id
     RETURNING id`,
    [dossierId, r3FakeImg.id]
  );
  await pool.query(
    `INSERT INTO r3_answer_keys
      (image_id, correct_classification, anomaly_category, canonical_description, accepted_keywords_json,
       explanation_rubric, original_ref_asset_id, highlight_overlay_id, max_classification_pts, max_anomaly_pts, max_explanation_pts, updated_by)
     VALUES ($1, 'COMPROMISED', 'TEST_ANOMALY', 'TEST RECORD 02 HAS TEST TRIANGLE ANOMALY',
             '[["test"],["triangle","reactor"]]'::jsonb, 'Must mention test triangle anomaly',
             $2, $3, 10, 20, 10, $4)
     ON CONFLICT (image_id) DO UPDATE
     SET canonical_description = EXCLUDED.canonical_description,
         original_ref_asset_id = EXCLUDED.original_ref_asset_id,
         highlight_overlay_id = EXCLUDED.highlight_overlay_id,
         max_classification_pts = 10, max_anomaly_pts = 20, max_explanation_pts = 10`,
    [img2.rows[0].id, r3AuthImg.id, r3OverlayImg.id, uploaderId]
  );

  const dosRes2 = await pool.query(
    `INSERT INTO r3_dossiers (code, title, difficulty_label, display_order, is_final_mission)
     VALUES ('TEST-DOSSIER-02', 'TEST TECH ANOMALIES', 'HARD', 2, FALSE)
     ON CONFLICT (code) DO UPDATE SET title = EXCLUDED.title
     RETURNING id`
  );
  const dossierId2 = dosRes2.rows[0].id;

  const img3 = await pool.query(
    `INSERT INTO r3_images (dossier_id, display_code, competition_asset_id, display_order, requires_explanation)
     VALUES ($1, 'TEST-REC-03', $2, 1, FALSE)
     ON CONFLICT (display_code) DO UPDATE SET competition_asset_id = EXCLUDED.competition_asset_id
     RETURNING id`,
    [dossierId2, r3AuthImg2.id]
  );
  await pool.query(
    `INSERT INTO r3_answer_keys
      (image_id, correct_classification, canonical_description, max_classification_pts, max_anomaly_pts, max_explanation_pts, updated_by)
     VALUES ($1, 'AUTHENTIC', 'TEST RECORD 03 IS AUTHENTIC GOLD GAUNTLET', 10, 0, 0, $2)
     ON CONFLICT (image_id) DO UPDATE
     SET canonical_description = EXCLUDED.canonical_description,
         max_classification_pts = 10, max_anomaly_pts = 0, max_explanation_pts = 0`,
    [img3.rows[0].id, uploaderId]
  );

  const img4 = await pool.query(
    `INSERT INTO r3_images (dossier_id, display_code, competition_asset_id, display_order, requires_explanation)
     VALUES ($1, 'TEST-REC-04', $2, 2, TRUE)
     ON CONFLICT (display_code) DO UPDATE SET competition_asset_id = EXCLUDED.competition_asset_id
     RETURNING id`,
    [dossierId2, r3FakeImg2.id]
  );
  await pool.query(
    `INSERT INTO r3_answer_keys
      (image_id, correct_classification, anomaly_category, canonical_description, accepted_keywords_json,
       explanation_rubric, original_ref_asset_id, highlight_overlay_id, max_classification_pts, max_anomaly_pts, max_explanation_pts, updated_by)
     VALUES ($1, 'COMPROMISED', 'COLOR_ANOMALY', 'TEST RECORD 04 HAS WRONG BLUE GAUNTLET COLOR INSTEAD OF GOLD',
             '[["blue","color"],["gauntlet","glove","test"]]'::jsonb, 'Must explain the gauntlet color was altered to blue instead of gold',
             $2, $3, 10, 20, 10, $4)
     ON CONFLICT (image_id) DO UPDATE
     SET canonical_description = EXCLUDED.canonical_description,
         accepted_keywords_json = EXCLUDED.accepted_keywords_json,
         explanation_rubric = EXCLUDED.explanation_rubric,
         original_ref_asset_id = EXCLUDED.original_ref_asset_id,
         highlight_overlay_id = EXCLUDED.highlight_overlay_id,
         max_classification_pts = 10, max_anomaly_pts = 20, max_explanation_pts = 10`,
    [img4.rows[0].id, r3AuthImg2.id, r3OverlayImg2.id, uploaderId]
  );

  // 6. Configure Round 4 Default Test Portraits & Sample Pitch
  await pool.query(`UPDATE r4_villain_tiers SET default_portrait_id = $1`, [r4Portrait.id]);
  const team2 = activeTeams.rows.find((t) => t.team_code === 'TEST-02');
  if (team2) {
    await pool.query(
      `INSERT INTO r4_pitches (team_id, pitch_order, problem_title, problem_description)
       VALUES ($1, 1, 'test campus wifi outage', 'test problem: campus wifi disconnects every midnight')
       ON CONFLICT (team_id) DO UPDATE SET problem_title = EXCLUDED.problem_title`,
      [team2.id]
    );
  }

  // 7. Configure Round 5 Test Questions for all 5 Gates
  const r5Defs = [
    {
      gate: 1,
      prompt: 'TEST GATE 1 (Frame Breaker): Identify the test hero in the image.',
      mediaId: r5StillImg.id,
      options: null,
      answer: 'test iron man',
      aliases: ['iron man', 'test'],
      clue: 'TEST-CLUE-1',
    },
    {
      gate: 2,
      prompt: 'TEST GATE 2 (Riddles of Doom): Type "test time" to pass the test riddle.',
      mediaId: null,
      options: null,
      answer: 'test time',
      aliases: ['time'],
      clue: 'TEST-CLUE-2',
    },
    {
      gate: 3,
      prompt: 'TEST GATE 3 (Sound of the Multiverse): Play the test chime and type "test mjolnir".',
      mediaId: r5Audio.id,
      options: null,
      answer: 'test mjolnir',
      aliases: ['mjolnir'],
      clue: 'TEST-CLUE-3',
    },
    {
      gate: 4,
      prompt: 'TEST GATE 4 (Timeline Tangle): Arrange the 3 test events from earliest to latest.',
      mediaId: null,
      options: [
        { id: 'test_evt_1', label: 'Test Event 1 (2012)' },
        { id: 'test_evt_2', label: 'Test Event 2 (2018)' },
        { id: 'test_evt_3', label: 'Test Event 3 (2026)' },
      ],
      answer: ['test_evt_1', 'test_evt_2', 'test_evt_3'],
      aliases: [],
      clue: 'TEST-CLUE-4',
    },
    {
      gate: 5,
      prompt: 'TEST GATE 5 (The Vault): Enter the final test cipher "test vault 2026" to win.',
      mediaId: null,
      options: null,
      answer: 'test vault 2026',
      aliases: ['test vault'],
      clue: null,
    },
  ];

  for (const q of r5Defs) {
    await pool.query(
      `INSERT INTO r5_questions
        (gate_number, display_order, prompt_text, media_asset_id, options_json, correct_answer_json, accepted_aliases_json, vault_clue_reward)
       VALUES ($1, 1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (gate_number, display_order) DO UPDATE
       SET prompt_text = EXCLUDED.prompt_text,
           media_asset_id = EXCLUDED.media_asset_id,
           options_json = EXCLUDED.options_json,
           correct_answer_json = EXCLUDED.correct_answer_json,
           accepted_aliases_json = EXCLUDED.accepted_aliases_json,
           vault_clue_reward = EXCLUDED.vault_clue_reward`,
      [
        q.gate,
        q.prompt,
        q.mediaId,
        q.options ? JSON.stringify(q.options) : null,
        JSON.stringify(q.answer),
        JSON.stringify(q.aliases),
        q.clue,
      ]
    );
  }

  console.log('TEST ARENA READY!');
  console.log('Extra Test Squads: test2 / test3 / test4 (Password: TestPassword123!)');
  console.log('Round 1 Ref Asset:', r1Img.id);
  console.log('Round 3 Dossier: TEST-DOSSIER-01 (TEST-REC-01, TEST-REC-02)');
  console.log('Round 5 Gates 1-5 populated with test media & questions.');
  await pool.end();
}

setupTestArena().catch((err) => {
  console.error('Setup failed:', err);
  process.exit(1);
});
