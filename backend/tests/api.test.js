const http = require('http');
const app = require('../server');
const { pool } = require('../config/db');
const { runGuardrailTests } = require('./aiGuardrails.test');
const { encryptToken, generateScanToken } = require('../services/tokenService');
const {
  analyzeCv,
  clearAnalysisCache,
  computeCvContentHash,
  calculateAtsScore,
} = require('../services/aiAnalysisService');
const { splitSentences, matchJobDescription } = require('../services/aiJdService');
const {
  generateInterviewQuestions,
  evaluateInterviewAnswer,
} = require('../services/aiInterviewService');

const SAMPLE_PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 210 >> stream
BT
/F1 12 Tf
72 712 Td
(Budi Santoso - Backend Engineer. Email: budi@test.com. Phone: +62812345678. Professional experience in Node.js, Express, MySQL, Docker, and REST API development. Responsible for system monitoring.) Tj
ET
endstream
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000224 00000 n 
0000000295 00000 n 
trailer << /Size 6 /Root 1 0 R >>
startxref
558
%%EOF`;

const SAMPLE_CV_TEXT = `
Budi Santoso
Software Engineer - Backend & Mobile
Email: budi.santoso@example.com | Phone: +62 812 3456 7890
TTL: Jakarta, 15 Juli 2000 (Usia: 25 Tahun)
Agama: Islam | Status: Belum Menikah
Foto: Pas foto 4x6 terlampir

Ringkasan:
Pekerja keras (hard-working team player) yang berdedikasi tinggi dan mampu bekerja di bawah tekanan (able to work under pressure).

Pengalaman Kerja:
PT Solusi Teknologi Indonesia (Jan 2023 - Sekarang)
Software Engineer
- Bertanggung jawab mengelola dan memelihara sistem database MySQL dan server Node.js Express.
- Bertanggung jawab melakukan integrasi API payment gateway.
- Membantu tim frontend dalam penyambungan endpoint REST API.

Pendidikan:
S1 Sistem Informasi - Universitas Indonesia (2018 - 2022)

Keahlian:
Node.js, Express, MySQL, JavaScript, Git, Docker, REST API
`;

async function makeRequest(port, path, method, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            resolve({ status: res.statusCode, headers: res.headers, body: parsed });
          } catch {
            resolve({ status: res.statusCode, headers: res.headers, body: data });
          }
        });
      }
    );

    req.on('error', reject);

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

async function runTests() {
  console.log('🧪 ===============================================');
  console.log('🧪 Starting LeveledUp Backend Automated Test Suite');
  console.log('🧪 ===============================================\n');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(5099, '127.0.0.1', resolve));
  const port = 5099;
  console.log(`🌐 Test server listening on http://127.0.0.1:${port}\n`);

  let passedCount = 0;
  let failedCount = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passedCount++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failedCount++;
    }
  }

  try {
    // -----------------------------------------------------------------
    // TEST 1: Health Check (GET /api/health)
    // -----------------------------------------------------------------
    console.log('🔹 Test 1: GET /api/health');
    const healthRes = await makeRequest(port, '/api/health', 'GET', {});
    assert(healthRes.status === 200, `Returns HTTP 200 (Got ${healthRes.status})`);
    assert(healthRes.body.status === 'ok', 'Status is "ok"');
    assert(healthRes.body.service.includes('LeveledUp'), 'Service name is present');
    assert(healthRes.body.defaultPromoCode === 'LEVELEDUPVIP2026', 'Default promo code configured');

    // -----------------------------------------------------------------
    // TEST 2: PDF Parsing (POST /api/parse)
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 2: POST /api/parse');
    
    // 2a. Missing file
    const noFileRes = await makeRequest(
      port,
      '/api/parse',
      'POST',
      { 'Content-Type': 'multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW' },
      '------WebKitFormBoundary7MA4YWxkTrZu0gW--\r\n'
    );
    assert(noFileRes.status === 400, `Missing file returns HTTP 400 (Got ${noFileRes.status})`);
    assert(noFileRes.body.code === 'FILE_MISSING', 'Error code is FILE_MISSING');

    // 2b. Valid PDF upload via multipart
    const boundary = '----BoundaryTest7MA4YWxkTrZu0gW';
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample_cv.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      Buffer.from(SAMPLE_PDF),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const parseRes = await makeRequest(
      port,
      '/api/parse',
      'POST',
      {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': multipartBody.length,
      },
      multipartBody
    );
    assert(parseRes.status === 200, `Valid PDF returns HTTP 200 (Got ${parseRes.status})`);
    assert(typeof parseRes.body.text === 'string' && parseRes.body.text.length > 50, 'Extracted text is non-empty string');
    assert(parseRes.body.numPages >= 1, `numPages is >= 1 (Got ${parseRes.body.numPages})`);
    assert(parseRes.body.fileName === 'sample_cv.pdf', 'fileName matches upload');

    // -----------------------------------------------------------------
    // TEST 3: ATS Analysis (POST /api/analyze)
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 3: POST /api/analyze');

    // 3a. Short text rejection
    const shortTextRes = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ text: 'Too short text' })
    );
    assert(shortTextRes.status === 400, `Short text returns HTTP 400 (Got ${shortTextRes.status})`);
    assert(shortTextRes.body.code === 'TEXT_TOO_SHORT', 'Error code is TEXT_TOO_SHORT');

    // 3b. Full CV analysis
    const testDeviceId = `device-test-${Date.now()}`;
    const analyzeBody = JSON.stringify({
      text: SAMPLE_CV_TEXT,
      fileName: 'Resume_Budi.pdf',
      deviceId: testDeviceId,
    });
    const analyzeRes = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json' },
      analyzeBody
    );
    assert(analyzeRes.status === 200, `Valid analysis returns HTTP 200 (Got ${analyzeRes.status})`);
    assert(typeof analyzeRes.body.scanToken === 'string' && analyzeRes.body.scanToken.startsWith('scn_'), 'scanToken generated properly');
    assert(typeof analyzeRes.body.token === 'string' && analyzeRes.body.token.length > 20, 'Encrypted AES-256 token generated');
    
    const result = analyzeRes.body.result;
    assert(typeof result.overallScore === 'number', `Overall score is number (${result.overallScore})`);
    assert(result.overallScore <= 60, 'Indonesian bias habits penalized accurately (score <= 60)');
    assert(Array.isArray(result.issues) && result.issues.length >= 3, `Issues found: ${result.issues.length}`);

    // Gating check: Ensure FREE tier does NOT leak paid fields
    const hasLeakedDetail = result.issues.some((i) => i.detail !== undefined || i.fix !== undefined || i.rewrite !== undefined);
    assert(!hasLeakedDetail, 'Free preview correctly gates detail, fix, and rewrite');
    assert(result.keywordMatch && result.keywordMatch.missing === undefined, 'Free preview correctly gates missing keywords list');
    assert(typeof result.keywordMatch.missingCount === 'number', 'Free preview includes missingCount');

    // -----------------------------------------------------------------
    // TEST 4: Unlock Premium Content (POST /api/unlock)
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 4: POST /api/unlock');

    // 4a. Invalid access code
    const invalidUnlockRes = await makeRequest(
      port,
      '/api/unlock',
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({
        scanToken: analyzeRes.body.scanToken,
        token: analyzeRes.body.token,
        code: 'WRONGCODE999',
      })
    );
    assert(invalidUnlockRes.status === 402, `Invalid access code returns HTTP 402 (Got ${invalidUnlockRes.status})`);

    // 4b. Valid access code (LEVELEDUPVIP2026)
    const validUnlockRes = await makeRequest(
      port,
      '/api/unlock',
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({
        scanToken: analyzeRes.body.scanToken,
        token: analyzeRes.body.token,
        code: 'LEVELEDUPVIP2026',
      })
    );
    assert(validUnlockRes.status === 200, `Valid access code returns HTTP 200 (Got ${validUnlockRes.status})`);
    const unlocked = validUnlockRes.body;
    assert(Array.isArray(unlocked.issues) && unlocked.issues.length > 0, 'Unlocked issues list returned');
    assert(unlocked.issues.some((i) => typeof i.detail === 'string' && i.detail.length > 0), 'Unlocked issues contain full detail explanations');
    assert(unlocked.issues.some((i) => typeof i.fix === 'string' && i.fix.length > 0), 'Unlocked issues contain concrete fixes');
    assert(unlocked.issues.some((i) => i.rewrite && i.rewrite.before && i.rewrite.after), 'Unlocked issues contain Before vs After rewrites');
    assert(Array.isArray(unlocked.keywordMatch.missing), 'Unlocked keywordMatch contains full missing keywords list');

    // -----------------------------------------------------------------
    // TEST 5: AI Resume Rewrite (POST /api/rewrite)
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 5: POST /api/rewrite');

    // 5a. Unauthorized request (no code)
    const unauthRewriteRes = await makeRequest(
      port,
      '/api/rewrite',
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({
        scanToken: 'scn_unauthorized',
        text: SAMPLE_CV_TEXT,
      })
    );
    assert(unauthRewriteRes.status === 402, `Unauthorized rewrite returns HTTP 402 (Got ${unauthRewriteRes.status})`);

    // 5b. Authorized rewrite with VIP code
    const authRewriteRes = await makeRequest(
      port,
      '/api/rewrite',
      'POST',
      { 'Content-Type': 'application/json' },
      JSON.stringify({
        scanToken: analyzeRes.body.scanToken,
        text: SAMPLE_CV_TEXT,
        code: 'LEVELEDUPVIP2026',
      })
    );
    assert(authRewriteRes.status === 200, `Authorized rewrite returns HTTP 200 (Got ${authRewriteRes.status})`);
    assert(authRewriteRes.body.cv && typeof authRewriteRes.body.cv.name === 'string', 'Rewritten CV contains applicant name');
    assert(Array.isArray(authRewriteRes.body.cv.contact), 'Rewritten CV contains cleaned contact lines');
    assert(Array.isArray(authRewriteRes.body.cv.sections) && authRewriteRes.body.cv.sections.length >= 2, 'Rewritten CV contains professional sections');
    assert(Array.isArray(authRewriteRes.body.cv.changes), 'Rewritten CV contains changes documentation');
    
    // Check Anti-Fabrication compliance: ensure square bracket placeholders exist
    const bulletsText = JSON.stringify(authRewriteRes.body.cv.sections);
    const hasPlaceholders = bulletsText.includes('[') && bulletsText.includes(']');
    assert(hasPlaceholders, 'Anti-Fabrication / Zero-Hallucination placeholders [placeholder] correctly applied');

    // -----------------------------------------------------------------
    // TEST 6: Brag Doc / Work Wins -> Living CV (POST & GET /api/wins)
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 6: Brag Doc / Work Wins (/api/wins)');

    // 6a. Log a win without metrics -> must enforce Zero-Hallucination [placeholder]
    const winNoMetricRes = await makeRequest(
      port,
      '/api/wins',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({
        title: 'Redesigned onboarding data pipeline for weekly KPI reporting',
        impactMetric: '',
        category: 'process_quality',
        language: 'en',
      })
    );
    assert(winNoMetricRes.status === 201, `POST /api/wins returns HTTP 201 (Got ${winNoMetricRes.status})`);
    assert(
      winNoMetricRes.body.win &&
        winNoMetricRes.body.win.starBullet.includes('[') &&
        winNoMetricRes.body.win.starBullet.includes(']'),
      'Zero-Hallucination placeholder inserted when win has no metric'
    );
    assert(Boolean(winNoMetricRes.body.badgeUnlocked), 'First logged win unlocks celebratory badge');

    // 6b. Log a bilingual Indonesian win with an explicit metric
    const winIdMetricRes = await makeRequest(
      port,
      '/api/wins',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({
        title: 'Mengoptimalkan kampanye SEO dan konten digital marketing',
        impactMetric: 'meningkatkan leads organik sebesar 35%',
        category: 'metrics_growth',
        language: 'id',
      })
    );
    assert(winIdMetricRes.status === 201, `Indonesian win returns HTTP 201 (Got ${winIdMetricRes.status})`);
    assert(winIdMetricRes.body.win.language === 'id', 'Indonesian win language preserved');
    assert(winIdMetricRes.body.win.starBullet.includes('35%'), 'Provided metric (35%) preserved in STAR bullet');

    // 6c. GET /api/wins with quarterly reminder check
    const getWinsRes = await makeRequest(
      port,
      '/api/wins?simulateReminder=true',
      'GET',
      { 'x-device-id': testDeviceId }
    );
    assert(getWinsRes.status === 200, `GET /api/wins returns HTTP 200 (Got ${getWinsRes.status})`);
    assert(Array.isArray(getWinsRes.body.wins) && getWinsRes.body.wins.length === 2, 'Returns 2 persisted wins for device');
    assert(getWinsRes.body.needsQuarterlyReminder === true, 'Quarterly 3-month living-CV reminder flag works');

    // 6d. POST /api/wins/merge-cv ("Add to my CV")
    const mergeCvRes = await makeRequest(
      port,
      '/api/wins/merge-cv',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({
        winIds: [winNoMetricRes.body.win.id, winIdMetricRes.body.win.id],
        scanToken: analyzeRes.body.scanToken,
      })
    );
    assert(mergeCvRes.status === 200, `POST /api/wins/merge-cv returns HTTP 200 (Got ${mergeCvRes.status})`);
    assert(mergeCvRes.body.mergedCount === 2, `Merged 2 wins into living CV (Got ${mergeCvRes.body.mergedCount})`);
    assert(
      mergeCvRes.body.cv &&
        Array.isArray(mergeCvRes.body.cv.sections) &&
        JSON.stringify(mergeCvRes.body.cv.sections).includes('35%'),
      'Living CV sections contain merged Brag Doc STAR bullets'
    );
    assert(
      mergeCvRes.body.scanToken === analyzeRes.body.scanToken &&
        mergeCvRes.body.targetFileName === 'Resume_Budi.pdf',
      `POST /api/wins/merge-cv targets explicitly chosen scanned CV (file=${mergeCvRes.body?.targetFileName})`
    );

    // -----------------------------------------------------------------
    // TEST 7: Score History, Verified Quests & Skill Gap (/api/progress)
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 7: Progress, Score History, Scan-Verified Quests & Skill Gap (/api/progress)');

    // 7a. Perform a second, improved CV scan for the same device (bias removed, metrics added)
    const improvedCvText = `
Budi Santoso
Backend & Mobile Software Engineer
Email: budi.santoso@example.com | Phone: +62 812 3456 7890 | Jakarta, Indonesia
linkedin.com/in/budisantoso | github.com/budisantoso

Ringkasan:
Software Engineer dengan spesialisasi layanan backend Node.js, Express, MySQL, dan aplikasi mobile Flutter.

Pengalaman Kerja:
PT Solusi Teknologi Indonesia (Jan 2023 - Sekarang)
Software Engineer
- Mengoptimalkan arsitektur database MySQL dan layanan REST API Node.js Express, meningkatkan kecepatan query sebesar 42% untuk 15000+ pengguna aktif.
- Merancang dan mengintegrasikan modul autentikasi serta payment gateway menggunakan Docker dan CI/CD dengan tingkat uptime 99.9%.
- Mengembangkan modul aplikasi mobile lintas platform dengan pendekatan Unit Testing dan Microservices, mempercepat rilis fitur sebesar 30%.

Pendidikan:
S1 Sistem Informasi - Universitas Indonesia (2018 - 2022)

Keahlian:
Node.js, Express, MySQL, JavaScript, Git, Docker, REST API, CI/CD, Unit Testing, Microservices, System Architecture, Agile/Scrum
`;

    const secondAnalyzeRes = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({
        text: improvedCvText,
        fileName: 'Resume_Budi_v2.pdf',
        deviceId: testDeviceId,
      })
    );
    assert(secondAnalyzeRes.status === 200, `Second CV scan returns HTTP 200 (Got ${secondAnalyzeRes.status})`);

    // 7b. GET /api/progress -> verify score timeline, fixed issues diff, scan-verified quests, and Skill Gap
    const progressRes = await makeRequest(
      port,
      '/api/progress',
      'GET',
      { 'x-device-id': testDeviceId }
    );
    assert(progressRes.status === 200, `GET /api/progress returns HTTP 200 (Got ${progressRes.status})`);
    assert(
      Array.isArray(progressRes.body.scoreHistory) && progressRes.body.scoreHistory.length === 2,
      `Score history tracks 2 chronological scans (Got ${progressRes.body.scoreHistory?.length})`
    );
    assert(
      progressRes.body.timelineLabel.includes('->') &&
        progressRes.body.scoreHistory[1].scoreDelta > 0,
      `Score timeline shows positive progression (${progressRes.body.timelineLabel})`
    );
    assert(
      Array.isArray(progressRes.body.scoreHistory[1].fixedIssues) &&
        progressRes.body.scoreHistory[1].fixedIssues.length >= 3,
      `Score history diff records fixed issues between versions (${progressRes.body.scoreHistory[1].fixedIssues.length} fixed)`
    );

    const quests = progressRes.body.quests || [];
    const firstScanQuest = quests.find((q) => q.questKey === 'q_first_scan');
    const purgeBiasQuest = quests.find((q) => q.questKey === 'q_purge_bias');
    const fixMetricsQuest = quests.find((q) => q.questKey === 'q_fix_no_metrics');
    assert(
      firstScanQuest && firstScanQuest.isCompleted === true && firstScanQuest.verificationType === 'scan_verified',
      'q_first_scan is automatically verified from scan data'
    );
    assert(
      purgeBiasQuest && purgeBiasQuest.isCompleted === true && purgeBiasQuest.verificationType === 'scan_verified',
      'q_purge_bias is automatically verified when bias issues are eliminated'
    );
    assert(
      fixMetricsQuest && fixMetricsQuest.isCompleted === true,
      'Auto-generated issue quest (q_fix_no_metrics) marked complete after re-scan confirms issue is gone'
    );
    assert(
      progressRes.body.checklistSummary &&
        /\d+ of \d+ done/.test(progressRes.body.checklistSummary.progressLabel),
      `Checklist summary reports plain progress (${progressRes.body.checklistSummary?.progressLabel})`
    );
    assert(
      progressRes.body.skillGap &&
        typeof progressRes.body.skillGap.jobTitle === 'string' &&
        Array.isArray(progressRes.body.skillGap.gaps),
      'Skill Gap structure returned from scan keywords'
    );

    // 7c. Verify scan_verified quests reject manual toggling
    const illegalToggleRes = await makeRequest(
      port,
      '/api/progress/quest-toggle',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({ questKey: 'q_first_scan' })
    );
    assert(
      illegalToggleRes.status === 400 && illegalToggleRes.body.code === 'QUEST_NOT_MANUAL',
      'Scan-verified quest rejects manual toggle with HTTP 400 QUEST_NOT_MANUAL'
    );

    // 7d. Verify self_reported quests allow manual toggling
    const validToggleRes = await makeRequest(
      port,
      '/api/progress/quest-toggle',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({ questKey: 'q_self_linkedin' })
    );
    assert(validToggleRes.status === 200, `Self-reported quest toggle returns HTTP 200 (Got ${validToggleRes.status})`);
    const toggledLinkedin = (validToggleRes.body.quests || []).find((q) => q.questKey === 'q_self_linkedin');
    assert(toggledLinkedin && toggledLinkedin.isCompleted === true, 'Self-reported quest state persisted in MySQL');

    // 7e. Switch to Hired mode ("I got the job") -> First 90 Days checklist
    const hiredModeRes = await makeRequest(
      port,
      '/api/progress/mode',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      JSON.stringify({ mode: 'hired' })
    );
    assert(hiredModeRes.status === 200, `POST /api/progress/mode returns HTTP 200 (Got ${hiredModeRes.status})`);
    assert(hiredModeRes.body.profile.careerMode === 'hired', 'Profile mode switched to hired');
    assert(hiredModeRes.body.checklistSummary.mode === 'hired', 'Checklist switched to First 90 Days mode');
    const hiredFirstWinQuest = (hiredModeRes.body.quests || []).find((q) => q.questKey === 'hired_log_first_win');
    const hiredMergeWinQuest = (hiredModeRes.body.quests || []).find((q) => q.questKey === 'hired_merge_win_cv');
    assert(
      hiredFirstWinQuest && hiredFirstWinQuest.isCompleted === true &&
        hiredMergeWinQuest && hiredMergeWinQuest.isCompleted === true,
      'First 90 Days win-verified quests are automatically verified from Brag Doc & Living CV actions'
    );

    // -----------------------------------------------------------------
    // TESTS 8-10: AI Guardrails, Schema Compliance & Bilingual Parity
    // -----------------------------------------------------------------
    await runGuardrailTests(assert);

    // -----------------------------------------------------------------
    // TEST 11: Deterministic ATS Scoring, Gemini Temp=0 & SHA-256 Anchor
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 11: Deterministic ATS Scoring, Gemini Sampling Lock & Exact-Content Anchor');

    clearAnalysisCache();

    const STRONG_EN_CV = `
Alex Pratama
Senior Backend Engineer
Email: alex.pratama@example.com | Jakarta, Indonesia | github.com/alexpratama | linkedin.com/in/alexpratama

Summary:
Backend Engineer with 4+ years building high-throughput Node.js, Express, MySQL, Redis, and Docker microservices.

Experience:
PT Nusantara Cloud (2022 - Present)
Senior Backend Engineer
- Architected Node.js and Express REST APIs serving 120,000+ daily active users with 99.95% uptime.
- Optimized MySQL database indexing and Redis caching layers, cutting p95 API latency by 48%.
- Built CI/CD pipelines and automated unit testing with Docker, reducing deployment rollbacks by 65%.

Education:
B.S. in Computer Science - Universitas Indonesia (2021)

Skills:
Node.js, Express, MySQL, PostgreSQL, Docker, REST API, Redis, Microservices, Authentication, Database Indexing, Git, CI/CD
`;

    // 11a. Verify Gemini config locks temperature=0 and topP=0.1, and ignores raw LLM score
    let capturedConfig = null;
    let mockCalls = 0;
    const noisyMockClient = {
      models: {
        generateContent: async ({ config }) => {
          mockCalls++;
          capturedConfig = config;
          if (mockCalls === 1) {
            return {
              text: JSON.stringify({
                mode: 'global',
                language: 'en',
                overallScore: 76, // Intentionally inconsistent raw LLM score
                summary: 'This CV stands out due to its exceptional use of quantified engineering metrics.',
                issues: [
                  {
                    id: 'minor_polish_1',
                    category: 'language_quality',
                    severity: 'suggestion',
                    title: 'Tighten summary sentence',
                    detail: 'Optional polish.',
                    fix: 'Trim 3 words.',
                    rewrite: { before: 'Backend Engineer', after: 'Senior Backend Engineer' },
                  },
                  {
                    id: 'minor_polish_2',
                    category: 'language_quality',
                    severity: 'suggestion',
                    title: 'Add GitHub link to project bullets',
                    detail: 'Optional polish.',
                    fix: 'Link key repository.',
                    rewrite: { before: 'Built CI/CD pipelines', after: 'Built CI/CD pipelines (github.com/alexpratama)' },
                  },
                ],
                keywordMatch: {
                  jobTitle: 'Backend Engineer',
                  matched: ['Node.js', 'Express', 'MySQL', 'Docker', 'REST API', 'Redis', 'Microservices'],
                  missing: [],
                  missingCount: 0,
                },
              }),
            };
          }
          // Second call (if cache were broken) would return wildly different score/issues
          return {
            text: JSON.stringify({
              mode: 'global',
              language: 'en',
              overallScore: 55,
              summary: 'Drifted response that must never override anchored evaluation.',
              issues: [
                {
                  id: 'drifted_issue',
                  category: 'achievements',
                  severity: 'critical',
                  title: 'Drifted issue',
                  detail: 'Should never be returned.',
                  fix: 'N/A',
                  rewrite: { before: 'a', after: 'b' },
                },
              ],
              keywordMatch: { jobTitle: 'Backend Engineer', matched: ['Node.js'], missing: ['Docker'], missingCount: 1 },
            }),
          };
        },
      },
    };

    const detRun1 = await analyzeCv(STRONG_EN_CV, 'Alex_CV.pdf', {
      hasPhoto: false,
      mode: 'global',
      _aiClient: noisyMockClient,
    });
    // Re-upload identical content with CRLF / extra trailing spaces
    const detRun2 = await analyzeCv(STRONG_EN_CV.replace(/\n/g, '\r\n') + '   ', 'Alex_CV_reupload.pdf', {
      hasPhoto: false,
      mode: 'global',
      _aiClient: noisyMockClient,
    });

    assert(
      capturedConfig && capturedConfig.temperature === 0 && capturedConfig.topP === 0.1,
      `Gemini analysis locks deterministic sampling (temperature=${capturedConfig?.temperature}, topP=${capturedConfig?.topP})`
    );
    assert(
      detRun1.overallScore === 94,
      `calculateAtsScore overrides inconsistent LLM raw score (76) with deterministic math (Expected 94, Got ${detRun1.overallScore})`
    );
    assert(
      mockCalls === 1 &&
        detRun2.overallScore === detRun1.overallScore &&
        detRun2.meta.cachedAnchor === true &&
        detRun2.meta.contentHash === detRun1.meta.contentHash,
      'Exact same normalized CV re-upload hits SHA-256 anchor with identical score and zero drift'
    );

    // 11b. Verify SHA-256 hash sensitivity to hasPhoto and region/mode
    const hashGlobalNoPhoto = computeCvContentHash({ text: STRONG_EN_CV, mode: 'global', hasPhoto: false });
    const hashGlobalPhoto = computeCvContentHash({ text: STRONG_EN_CV, mode: 'global', hasPhoto: true });
    const hashIdNoPhoto = computeCvContentHash({ text: STRONG_EN_CV, mode: 'id', hasPhoto: false });
    assert(
      hashGlobalNoPhoto !== hashGlobalPhoto && hashGlobalNoPhoto !== hashIdNoPhoto,
      'SHA-256 contentHash changes cleanly when hasPhoto or market/region changes'
    );

    // 11c. Verify shared calculateAtsScore caps cumulative suggestion penalties at -12
    const sixSuggestionsScore = calculateAtsScore({
      issues: Array.from({ length: 6 }, (_, idx) => ({
        id: `tip_${idx}`,
        category: 'language_quality',
        severity: 'suggestion',
      })),
      matchedKeywords: ['Node.js', 'MySQL', 'Docker'],
      missingKeywords: ['Redis'],
      hasPhoto: false,
    });
    assert(
      sixSuggestionsScore === 88,
      `calculateAtsScore caps minor suggestion deductions at -12 (Expected 88, Got ${sixSuggestionsScore})`
    );

    // 11d. End-to-end HTTP POST /api/analyze determinism across hot cache AND simulated server restart (DB anchor)
    clearAnalysisCache();
    const detDeviceId = `device-det-${Date.now()}`;
    const httpScan1 = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': detDeviceId },
      JSON.stringify({
        text: STRONG_EN_CV,
        fileName: 'Alex_CV.pdf',
        deviceId: detDeviceId,
        hasPhoto: false,
        mode: 'global',
      })
    );
    const httpScan2 = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': detDeviceId },
      JSON.stringify({
        text: STRONG_EN_CV,
        fileName: 'Alex_CV.pdf',
        deviceId: detDeviceId,
        hasPhoto: false,
        mode: 'global',
      })
    );
    // Simulate server restart by clearing in-memory cache; route must still anchor via MySQL
    clearAnalysisCache();
    const httpScan3AfterRestart = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': detDeviceId },
      JSON.stringify({
        text: STRONG_EN_CV,
        fileName: 'Alex_CV.pdf',
        deviceId: detDeviceId,
        hasPhoto: false,
        mode: 'global',
      })
    );

    assert(
      httpScan1.status === 200 &&
        httpScan2.status === 200 &&
        httpScan3AfterRestart.status === 200 &&
        httpScan1.body.result.overallScore === httpScan2.body.result.overallScore &&
        httpScan2.body.result.overallScore === httpScan3AfterRestart.body.result.overallScore,
      `Back-to-back POST /api/analyze scans of identical CV return identical score (${httpScan1.body.result?.overallScore} -> ${httpScan2.body.result?.overallScore} -> ${httpScan3AfterRestart.body.result?.overallScore})`
    );
    assert(
      httpScan1.body.result.meta.contentHash === httpScan3AfterRestart.body.result.meta.contentHash &&
        httpScan3AfterRestart.body.result.meta.cachedAnchor === true,
      'Cold-restart POST /api/analyze anchors via MySQL SHA-256 contentHash with zero score drift'
    );

    // 11e. Anti-poisoning & cross-device consistency: a newer rule-based fallback scan must NEVER
    // override an earlier authoritative Gemini scan for the same CV file (even on a new deviceId)
    clearAnalysisCache();
    const anchorTestCv = `${STRONG_EN_CV}\nUnique-Anchor-Run: ${Date.now()}`;
    const anchorHash = computeCvContentHash({ text: anchorTestCv, mode: 'global', hasPhoto: false });
    const oldDeviceId = `device-gemini-orig-${Date.now()}`;
    const newDeviceId = `device-gemini-fresh-${Date.now()}`;
    const geminiScanToken = generateScanToken();
    const poisonedRuleScanToken = generateScanToken();

    const geminiSeedPayload = {
      scanToken: geminiScanToken,
      contentHash: anchorHash,
      language: 'en',
      issues: [
        { id: 'polish_1', category: 'achievements', severity: 'suggestion', title: 'Tighten summary phrasing' },
        { id: 'polish_2', category: 'keyword_match', severity: 'suggestion', title: 'Add observability tooling' },
        { id: 'polish_3', category: 'language_quality', severity: 'suggestion', title: 'Standardize bullet tense' },
      ],
      missingKeywords: ['Kubernetes', 'GraphQL'],
      overallScore: 91,
      summary: 'Strong CV with minor polish opportunities.',
      jobTitle: 'Backend Engineer',
      matchedKeywords: ['Node.js', 'MySQL', 'Docker', 'REST API'],
      fileName: 'Authoritative_CV.pdf',
      engine: 'gemini',
    };
    const poisonedRulePayload = {
      scanToken: poisonedRuleScanToken,
      contentHash: anchorHash,
      language: 'en',
      issues: [],
      missingKeywords: [],
      overallScore: 100,
      summary: 'Rule-based fallback with zero regex flaws.',
      jobTitle: 'Backend Engineer',
      matchedKeywords: ['Node.js', 'MySQL', 'Docker', 'REST API'],
      fileName: 'Authoritative_CV.pdf',
      engine: 'rule-based',
    };

    await pool.execute(
      `INSERT INTO scans (scan_token, device_id, file_name, num_pages, num_chars, overall_score, summary, mode, engine, is_unlocked, encrypted_token)
       VALUES (?, ?, ?, 1, ?, 91, ?, 'global', 'gemini', false, ?)`,
      [geminiScanToken, oldDeviceId, 'Authoritative_CV.pdf', anchorTestCv.length, geminiSeedPayload.summary, encryptToken(geminiSeedPayload)]
    );
    await pool.execute(
      `INSERT INTO scans (scan_token, device_id, file_name, num_pages, num_chars, overall_score, summary, mode, engine, is_unlocked, encrypted_token)
       VALUES (?, ?, ?, 1, ?, 100, ?, 'global', 'rule-based', false, ?)`,
      [poisonedRuleScanToken, newDeviceId, 'Authoritative_CV.pdf', anchorTestCv.length, poisonedRulePayload.summary, encryptToken(poisonedRulePayload)]
    );

    const crossDeviceScan = await makeRequest(
      port,
      '/api/analyze',
      'POST',
      { 'Content-Type': 'application/json', 'x-device-id': newDeviceId },
      JSON.stringify({
        text: anchorTestCv,
        fileName: 'Authoritative_CV.pdf',
        deviceId: newDeviceId,
        hasPhoto: false,
        mode: 'global',
      })
    );

    // Clean up synthetic test seed rows from MySQL
    await pool.execute(
      'DELETE FROM scans WHERE scan_token IN (?, ?, ?)',
      [geminiScanToken, poisonedRuleScanToken, crossDeviceScan.body?.scanToken || '']
    );

    assert(
      crossDeviceScan.status === 200 &&
        crossDeviceScan.body.result.overallScore === 91 &&
        crossDeviceScan.body.result.issues.length === 3 &&
        crossDeviceScan.body.result.meta.engine === 'gemini' &&
        crossDeviceScan.body.result.meta.cachedAnchor === true,
      `Authoritative Gemini anchor (91/100, 3 issues) overrides newer rule-based fallback across devices (Got ${crossDeviceScan.body.result?.overallScore}, issues=${crossDeviceScan.body.result?.issues?.length}, engine=${crossDeviceScan.body.result?.meta?.engine})`
    );

    // -----------------------------------------------------------------
    // TEST 12: JD Matcher, Application Tracker & Auto-Verified Quest
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 12: JD Matcher, Application Tracker & App-Verified Quest (/api/applications)');

    const appTestDeviceId = `device-app-test-${Date.now()}`;

    try {
      // 12a. Validation 400 on short JD / missing companyName
      const badMatchRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Tokopedia',
          roleTitle: 'Backend Engineer',
          jdText: 'Too short JD',
        })
      );
      assert(
        badMatchRes.status === 400 &&
          typeof badMatchRes.body.errorEn === 'string' &&
          typeof badMatchRes.body.errorId === 'string' &&
          badMatchRes.body.code === 'JD_TEXT_TOO_SHORT',
        `Short JD returns HTTP 400 bilingual validation error (Got ${badMatchRes.status}, code=${badMatchRes.body?.code})`
      );

      // 12b. English JD Match with deterministic matchScore, placeholders & 2-sentence outreachNote
      const enJdText =
        'We are hiring a Backend Engineer to build scalable REST API services using Node.js, Express, MySQL, Docker, Redis, and Microservices with CI/CD pipelines.';
      const samplePlainCv =
        'Backend Engineer experienced with Node.js, Express, MySQL, and REST API development for internal web platforms.';

      const enMatchRes1 = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Nusantara Cloud',
          roleTitle: 'Backend Engineer',
          jdText: enJdText,
          cvText: samplePlainCv,
        })
      );
      const enMatchRes2 = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Nusantara Cloud',
          roleTitle: 'Backend Engineer',
          jdText: enJdText,
          cvText: samplePlainCv,
        })
      );

      const enBody = enMatchRes1.body || {};
      const enSentences = splitSentences(enBody.outreachNote || '');
      const enTipsHavePlaceholder =
        Array.isArray(enBody.tailoringTips) &&
        enBody.tailoringTips.length >= 2 &&
        enBody.tailoringTips.length <= 3 &&
        enBody.tailoringTips.every((tip) => /\[[^\[\]]+\]/.test(tip));

      assert(
        enMatchRes1.status === 200 && enBody.language === 'en',
        `English JD match returns HTTP 200 with language="en" (Got ${enMatchRes1.status}, lang=${enBody.language})`
      );
      assert(
        Number.isInteger(enBody.matchScore) &&
          enBody.matchScore > 0 &&
          enBody.matchScore < 100 &&
          enBody.matchScore === enMatchRes2.body?.matchScore,
        `English JD matchScore is deterministic across repeated calls (${enBody.matchScore} === ${enMatchRes2.body?.matchScore})`
      );
      assert(
        Array.isArray(enBody.matchedKeywords) &&
          enBody.matchedKeywords.length >= 3 &&
          Array.isArray(enBody.missingKeywords) &&
          enBody.missingKeywords.includes('Redis') &&
          enBody.usedLatestScanFallback === false,
        `English JD keyword overlap accurate (matched=${enBody.matchedKeywords?.length}, missing includes Redis)`
      );
      assert(
        enTipsHavePlaceholder,
        `English tailoringTips (count=${enBody.tailoringTips?.length}) enforce Zero-Hallucination [placeholder] tags`
      );
      assert(
        enSentences.length === 2 &&
          enBody.outreachNote.includes('Nusantara Cloud') &&
          enBody.outreachNote.includes('Backend Engineer'),
        `English outreachNote is 2 sentences referencing company & role (sentences=${enSentences.length})`
      );

      // 12c. Indonesian JD Match with bilingual parity
      const idJdText =
        'Kami mencari Backend Engineer yang berpengalaman membangun REST API menggunakan Node.js, Express, MySQL, Docker, dan Redis untuk perusahaan fintech di Indonesia.';
      const idMatchRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'PT FinTech Nusantara',
          roleTitle: 'Backend Engineer',
          jdText: idJdText,
          cvText: samplePlainCv,
        })
      );
      const idBody = idMatchRes.body || {};
      const idSentences = splitSentences(idBody.outreachNote || '');
      const idTipsHavePlaceholder =
        Array.isArray(idBody.tailoringTips) &&
        idBody.tailoringTips.length >= 2 &&
        idBody.tailoringTips.every((tip) => /\[[^\[\]]+\]/.test(tip));

      assert(
        idMatchRes.status === 200 && idBody.language === 'id',
        `Indonesian JD match returns HTTP 200 with language="id" (Got ${idMatchRes.status}, lang=${idBody.language})`
      );
      assert(
        Number.isInteger(idBody.matchScore) && idBody.matchScore > 0 && idTipsHavePlaceholder,
        `Indonesian JD matchScore (${idBody.matchScore}) & placeholder-compliant tailoringTips verified`
      );
      assert(
        idSentences.length === 2 && idBody.outreachNote.includes('PT FinTech Nusantara'),
        `Indonesian outreachNote is 2 sentences referencing company (sentences=${idSentences.length})`
      );

      // 12d. Latest scan fallback when cvText is omitted (using testDeviceId from Tests 3 & 5)
      const fallbackMatchRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
        JSON.stringify({
          companyName: 'GoTo Financial',
          roleTitle: 'Backend Engineer',
          jdText: enJdText,
        })
      );
      assert(
        fallbackMatchRes.status === 200 &&
          fallbackMatchRes.body.usedLatestScanFallback === true &&
          fallbackMatchRes.body.matchScore > 0,
        `Omitting cvText falls back to latest device scan (usedLatestScanFallback=${fallbackMatchRes.body?.usedLatestScanFallback}, score=${fallbackMatchRes.body?.matchScore})`
      );

      // 12d-2. Explicit scanToken selection matches chosen scanned CV and rejects unknown scanToken
      const chosenScanRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
        JSON.stringify({
          companyName: 'GoTo Financial',
          roleTitle: 'Backend Engineer',
          jdText: enJdText,
          scanToken: secondAnalyzeRes.body.scanToken,
        })
      );
      assert(
        chosenScanRes.status === 200 &&
          chosenScanRes.body.usedLatestScanFallback === false &&
          chosenScanRes.body.matchedScanToken === secondAnalyzeRes.body.scanToken &&
          chosenScanRes.body.matchedCvName === 'Resume_Budi_v2.pdf' &&
          chosenScanRes.body.matchScore > 0,
        `Explicit scanToken matches selected scanned CV (file=${chosenScanRes.body?.matchedCvName}, score=${chosenScanRes.body?.matchScore})`
      );

      const unknownScanRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
        JSON.stringify({
          companyName: 'GoTo Financial',
          roleTitle: 'Backend Engineer',
          jdText: enJdText,
          scanToken: 'scn_nonexistent_token_999',
        })
      );
      assert(
        unknownScanRes.status === 404 && unknownScanRes.body.code === 'SCAN_NOT_FOUND',
        `Unknown scanToken returns HTTP 404 SCAN_NOT_FOUND (Got ${unknownScanRes.status}, code=${unknownScanRes.body?.code})`
      );

      // 12d-3. OR-Group / Equivalent Tool Resolution & Core vs Nice-to-Have Weighting
      const orGroupJd = `
Requirements:
- Strong proficiency in SQL and Python for business analytics.
- Hands-on experience building dashboards with Power BI, Tableau, or Looker Studio.
- Experience querying PostgreSQL / BigQuery data stores.

Nice to Have:
- Familiarity with Airflow is a plus.
- Experience with dbt or Spark is preferred.
`;
      const biCandidateCv = `
Data Analyst with 2 years of experience in SQL, Python, Power BI, and PostgreSQL.
Built executive Power BI dashboards and automated PostgreSQL reporting pipelines.
`;

      const orMatchRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Nusantara Data Corp',
          roleTitle: 'Data Analyst',
          jdText: orGroupJd,
          cvText: biCandidateCv,
        })
      );
      const orBody = orMatchRes.body || {};
      const orMissingLower = (orBody.missingKeywords || []).map((k) => k.toLowerCase());
      const hasPenalizedSibling =
        orMissingLower.some((k) => k.includes('tableau')) ||
        orMissingLower.some((k) => k.includes('looker')) ||
        orMissingLower.some((k) => k.includes('bigquery'));

      assert(
        orMatchRes.status === 200 &&
          (orBody.matchedKeywords || []).includes('Power BI') &&
          (orBody.matchedKeywords || []).includes('PostgreSQL') &&
          !hasPenalizedSibling,
        `OR-group slots satisfy Power BI & PostgreSQL without penalizing Tableau, Looker Studio, or BigQuery (matched=${(orBody.matchedKeywords || []).join(', ')}, missing=${(orBody.missingKeywords || []).join(', ')})`
      );
      assert(
        orBody.matchScore >= 85,
        `Core-satisfied candidate with only nice-to-have gaps scores high (Expected >= 85, Got ${orBody.matchScore})`
      );

      // Unsatisfied OR-group should collapse into ONE concise BI Tool item instead of 3 separate missing items
      const noBiCandidateCv = 'Data Analyst experienced in SQL, Python, and PostgreSQL.';
      const noBiRes = await makeRequest(
        port,
        '/api/applications/match',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Nusantara Data Corp',
          roleTitle: 'Data Analyst',
          jdText: orGroupJd,
          cvText: noBiCandidateCv,
        })
      );
      const noBiMissing = noBiRes.body?.missingKeywords || [];
      const biMissingItems = noBiMissing.filter((k) => /power bi|tableau|looker/i.test(k));
      assert(
        noBiRes.status === 200 &&
          biMissingItems.length === 1 &&
          /BI Tool\s*\(/i.test(biMissingItems[0]),
        `Unsatisfied BI OR-group emits ONE concise missing label instead of 3 separate tools (Got: ${biMissingItems.join(', ')})`
      );

      // Indonesian nice-to-have ("nilai tambah / diutamakan") + Gemini requirementSlots deterministic evaluation
      const idOrJd = `
Kualifikasi:
- Menguasai SQL dan Python untuk analisis data.
- Berpengalaman membuat dashboard menggunakan Power BI, Tableau, atau Looker Studio.
- Terbiasa menggunakan PostgreSQL / BigQuery.
- Pengalaman dengan Airflow atau GCP menjadi nilai tambah dan sangat diutamakan.
`;
      let capturedJdGeminiConfig = null;
      const jdMockClient = {
        models: {
          generateContent: async ({ config }) => {
            capturedJdGeminiConfig = config;
            return {
              text: JSON.stringify({
                requirementSlots: [
                  { label: null, alternatives: ['SQL'], priority: 'core' },
                  { label: null, alternatives: ['Python'], priority: 'core' },
                  { label: 'BI Tool', alternatives: ['Power BI', 'Tableau', 'Looker Studio'], priority: 'core' },
                  { label: 'SQL Database', alternatives: ['PostgreSQL', 'BigQuery'], priority: 'core' },
                  { label: null, alternatives: ['Airflow'], priority: 'nice_to_have' },
                  { label: null, alternatives: ['GCP'], priority: 'nice_to_have' },
                  { label: null, alternatives: ['HallucinatedToolXYZ'], priority: 'core' },
                ],
                tailoringTips: [
                  'Tonjolkan proyek dashboard Power BI dan kueri PostgreSQL Anda dengan dampak efisiensi [X]% pada [jumlah] tim bisnis.',
                  'Jika memiliki pengalaman dasar Airflow, tambahkan satu poin proyek mini untuk meningkatkan kecepatan pipeline sebesar [X]%.',
                ],
                outreachNote:
                  'Halo Tim Rekrutmen PT Analitik Nusantara, saya melamar posisi Data Analyst dengan pengalaman langsung di SQL, Python, Power BI, dan PostgreSQL. Saya antusias mendiskusikan kontribusi saya untuk kebutuhan analitik PT Analitik Nusantara.',
              }),
            };
          },
        },
      };

      const geminiSlotResult = await matchJobDescription({
        companyName: 'PT Analitik Nusantara',
        roleTitle: 'Data Analyst',
        jdText: idOrJd,
        cvText: biCandidateCv,
        _aiClient: jdMockClient,
      });
      const geminiMissingLower = geminiSlotResult.missingKeywords.map((k) => k.toLowerCase());
      assert(
        capturedJdGeminiConfig &&
          capturedJdGeminiConfig.temperature === 0 &&
          geminiSlotResult.engine === 'gemini' &&
          geminiSlotResult.language === 'id' &&
          geminiSlotResult.matchScore === 89 &&
          !geminiMissingLower.some((k) => /tableau|looker|bigquery|hallucinatedtoolxyz/.test(k)),
        `Gemini requirementSlots locks temp=0, drops hallucinated tools, weights core vs nilai tambah accurately (score=${geminiSlotResult.matchScore}, missing=${geminiSlotResult.missingKeywords.join(', ')})`
      );

      // 12e. CRUD: POST, GET, PATCH (valid + invalid 400), DELETE (200 + 404 repeat)
      const createApp1 = await makeRequest(
        port,
        '/api/applications',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Nusantara Cloud',
          roleTitle: 'Backend Engineer',
          jdText: enJdText,
          matchScore: enBody.matchScore,
          matchedKeywords: enBody.matchedKeywords,
          missingKeywords: enBody.missingKeywords,
          tailoringTips: enBody.tailoringTips,
        })
      );
      const createApp2 = await makeRequest(
        port,
        '/api/applications',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'PT FinTech Nusantara',
          roleTitle: 'Backend Engineer',
          jdText: idJdText,
          matchScore: idBody.matchScore,
          matchedKeywords: idBody.matchedKeywords,
          missingKeywords: idBody.missingKeywords,
          tailoringTips: idBody.tailoringTips,
        })
      );

      assert(
        createApp1.status === 201 &&
          createApp1.body.application?.status === 'applied' &&
          createApp2.status === 201 &&
          createApp2.body.totalCount === 2,
        `POST /api/applications saves rows with default status="applied" and totalCount=2`
      );

      const listAppsRes = await makeRequest(
        port,
        '/api/applications',
        'GET',
        { 'x-device-id': appTestDeviceId }
      );
      assert(
        listAppsRes.status === 200 &&
          listAppsRes.body.totalCount === 2 &&
          Array.isArray(listAppsRes.body.applications) &&
          listAppsRes.body.applications.length === 2,
        `GET /api/applications returns 2 saved applications for device`
      );

      const app1Id = createApp1.body.application.id;
      const app2Id = createApp2.body.application.id;

      const badPatchRes = await makeRequest(
        port,
        `/api/applications/${app1Id}/status`,
        'PATCH',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({ status: 'not_a_real_status' })
      );
      assert(
        badPatchRes.status === 400 && badPatchRes.body.code === 'INVALID_APPLICATION_STATUS',
        `PATCH /api/applications/:id/status rejects invalid status with HTTP 400`
      );

      const goodPatchRes = await makeRequest(
        port,
        `/api/applications/${app1Id}/status`,
        'PATCH',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({ status: 'hr_interview' })
      );
      assert(
        goodPatchRes.status === 200 && goodPatchRes.body.application?.status === 'hr_interview',
        `PATCH /api/applications/:id/status updates status to hr_interview`
      );

      const deleteOnceRes = await makeRequest(
        port,
        `/api/applications/${app2Id}`,
        'DELETE',
        { 'x-device-id': appTestDeviceId }
      );
      const deleteTwiceRes = await makeRequest(
        port,
        `/api/applications/${app2Id}`,
        'DELETE',
        { 'x-device-id': appTestDeviceId }
      );
      assert(
        deleteOnceRes.status === 200 &&
          deleteOnceRes.body.deletedId === String(app2Id) &&
          deleteOnceRes.body.totalCount === 1 &&
          deleteTwiceRes.status === 404,
        `DELETE /api/applications/:id returns 200 with remaining count=1, and 404 on repeat`
      );

      // 12f. Auto-verified quest (q_self_applications) on GET /api/progress
      // Add 1 more application so count = 2/5
      await makeRequest(
        port,
        '/api/applications',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({
          companyName: 'Garuda Digital',
          roleTitle: 'API Engineer',
          jdText: enJdText,
          matchScore: 70,
          matchedKeywords: ['Node.js'],
          missingKeywords: ['Redis'],
          tailoringTips: enBody.tailoringTips,
        })
      );

      const progress2Res = await makeRequest(
        port,
        '/api/progress',
        'GET',
        { 'x-device-id': appTestDeviceId }
      );
      const appQuest2 = (progress2Res.body.quests || []).find(
        (q) => q.questKey === 'q_self_applications'
      );
      assert(
        progress2Res.status === 200 &&
          progress2Res.body.applicationCount === 2 &&
          appQuest2 &&
          appQuest2.verificationType === 'app_verified' &&
          appQuest2.verificationLabel === 'Auto · Tracked' &&
          appQuest2.progressLabel === '2/5' &&
          appQuest2.isCompleted === false,
        `GET /api/progress reports q_self_applications as app_verified "Auto · Tracked" (2/5, incomplete)`
      );

      // Reject manual toggle on app_verified quest
      const toggleAppQuestRes = await makeRequest(
        port,
        '/api/progress/quest-toggle',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
        JSON.stringify({ questKey: 'q_self_applications' })
      );
      assert(
        toggleAppQuestRes.status === 400 && toggleAppQuestRes.body.code === 'QUEST_NOT_MANUAL',
        `q_self_applications rejects manual toggle with HTTP 400 QUEST_NOT_MANUAL`
      );

      // Save 3 more applications to hit 5/5 -> auto-complete
      for (let i = 3; i <= 5; i++) {
        await makeRequest(
          port,
          '/api/applications',
          'POST',
          { 'Content-Type': 'application/json', 'x-device-id': appTestDeviceId },
          JSON.stringify({
            companyName: `Target Corp ${i}`,
            roleTitle: 'Software Engineer',
            jdText: enJdText,
            matchScore: 75,
            matchedKeywords: ['Node.js', 'MySQL'],
            missingKeywords: ['Docker'],
            tailoringTips: enBody.tailoringTips,
          })
        );
      }

      const progress5Res = await makeRequest(
        port,
        '/api/progress',
        'GET',
        { 'x-device-id': appTestDeviceId }
      );
      const appQuest5 = (progress5Res.body.quests || []).find(
        (q) => q.questKey === 'q_self_applications'
      );
      assert(
        progress5Res.status === 200 &&
          progress5Res.body.applicationCount === 5 &&
          appQuest5 &&
          appQuest5.isCompleted === true &&
          appQuest5.progressLabel === '5/5',
        `q_self_applications auto-completes (isCompleted=true, progressLabel="5/5") at 5 saved applications`
      );
    } finally {
      await pool.execute('DELETE FROM job_applications WHERE device_id = ?', [appTestDeviceId]);
      await pool.execute('DELETE FROM career_quests WHERE device_id = ?', [appTestDeviceId]);
      await pool.execute('DELETE FROM career_profiles WHERE device_id = ?', [appTestDeviceId]);
    }

    // -----------------------------------------------------------------
    // TEST 13: CV-Based AI Mock Interview Simulator & Interview-Verified Quest
    // -----------------------------------------------------------------
    console.log('\n🔹 Test 13: CV-Based AI Mock Interview Simulator & Interview-Verified Quest (/api/interview)');

    const interviewTestDeviceId = `device-interview-test-${Date.now()}`;
    const interviewScanToken = generateScanToken();

    try {
      // Seed a realistic CV scan, keywords, rewrite, and Work Win for this device
      const [scanIns] = await pool.execute(
        `INSERT INTO scans (scan_token, device_id, file_name, num_pages, num_chars, overall_score, summary, mode, engine, is_unlocked)
         VALUES (?, ?, 'Backend_Engineer_CV.pdf', 1, 900, 84, 'Backend Engineer experienced in Node.js, Express, MySQL, and Docker.', 'global', 'rule-based', true)`,
        [interviewScanToken, interviewTestDeviceId]
      );
      const seededScanId = scanIns.insertId;

      await pool.execute(
        `INSERT INTO scan_keywords (scan_id, job_title, matched_keywords, missing_keywords)
         VALUES (?, 'Backend Engineer', ?, ?)`,
        [
          seededScanId,
          JSON.stringify(['Node.js', 'Express', 'MySQL', 'Docker', 'REST API']),
          JSON.stringify(['Redis', 'Microservices']),
        ]
      );

      await pool.execute(
        `INSERT INTO scan_rewrites (scan_id, applicant_name, applicant_title, contact_lines, summary, sections, changes)
         VALUES (?, 'Raka Pratama', 'Backend Engineer', ?, ?, ?, ?)`,
        [
          seededScanId,
          JSON.stringify(['raka@example.com', 'Jakarta']),
          'Backend Engineer specializing in Node.js, Express, and MySQL API architecture.',
          JSON.stringify([
            {
              heading: 'Experience',
              type: 'experience',
              entries: [
                {
                  title: 'Backend Engineer — Nusantara Pay',
                  date: '2023 - Present',
                  bullets: [
                    'Engineered payment webhook API endpoints with Node.js and MySQL for merchant settlement.',
                    'Containerized core REST services with Docker to stabilize staging deployments.',
                  ],
                },
              ],
            },
          ]),
          JSON.stringify(['Structured into STAR format']),
        ]
      );

      await pool.execute(
        `INSERT INTO work_wins (device_id, title, impact_metric, category, language, star_bullet)
         VALUES (?, 'Automated nightly MySQL backup verification', 'Cut recovery check time by 40%', 'process_quality', 'en', 'Automated nightly MySQL backup verification scripts, cutting recovery check time by 40%.')`,
        [interviewTestDeviceId]
      );

      // 13a. Pre-drill GET /api/progress verifies q_mock_interview (Auto · Drill, incomplete) & rejects manual toggle
      const preInterviewProgress = await makeRequest(
        port,
        '/api/progress',
        'GET',
        { 'x-device-id': interviewTestDeviceId }
      );
      const preInterviewQuest = (preInterviewProgress.body.quests || []).find(
        (q) => q.questKey === 'q_mock_interview'
      );
      assert(
        preInterviewProgress.status === 200 &&
          preInterviewProgress.body.completedInterviewCount === 0 &&
          preInterviewQuest &&
          preInterviewQuest.verificationType === 'interview_verified' &&
          preInterviewQuest.verificationLabel === 'Auto · Drill' &&
          preInterviewQuest.isCompleted === false,
        `GET /api/progress reports q_mock_interview as interview_verified "Auto · Drill" (incomplete, completedInterviewCount=0)`
      );

      const toggleInterviewQuest = await makeRequest(
        port,
        '/api/progress/quest-toggle',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({ questKey: 'q_mock_interview' })
      );
      assert(
        toggleInterviewQuest.status === 400 && toggleInterviewQuest.body.code === 'QUEST_NOT_MANUAL',
        `q_mock_interview rejects manual toggle with HTTP 400 QUEST_NOT_MANUAL`
      );

      // 13b. POST /api/interview/start validation 400 on bad interviewType
      const badTypeRes = await makeRequest(
        port,
        '/api/interview/start',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({ interviewType: 'invalid_mode', language: 'en' })
      );
      assert(
        badTypeRes.status === 400 &&
          badTypeRes.body.code === 'INVALID_INTERVIEW_TYPE' &&
          typeof badTypeRes.body.errorEn === 'string' &&
          typeof badTypeRes.body.errorId === 'string',
        `POST /api/interview/start rejects invalid interviewType with bilingual HTTP 400`
      );

      // 13c. POST /api/interview/start in HR (EN) and User (ID) modes grounded in CV + Work Wins
      const hrStartRes = await makeRequest(
        port,
        '/api/interview/start',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({ interviewType: 'hr', language: 'en', scanToken: interviewScanToken })
      );
      const hrBody = hrStartRes.body || {};
      assert(
        hrStartRes.status === 201 &&
          typeof hrBody.sessionId === 'string' &&
          hrBody.interviewType === 'hr' &&
          hrBody.language === 'en' &&
          hrBody.usedCvContext === true &&
          Array.isArray(hrBody.questions) &&
          hrBody.questions.length === 3 &&
          hrBody.questions.every(
            (q, i) =>
              q.index === i &&
              typeof q.question === 'string' &&
              q.question.length >= 15 &&
              typeof q.contextTag === 'string' &&
              typeof q.focusArea === 'string'
          ),
        `POST /api/interview/start (HR, EN) returns 201 with 3 CV/Win-grounded questions (sessionId=${hrBody.sessionId})`
      );

      const userIdStartRes = await makeRequest(
        port,
        '/api/interview/start',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({ interviewType: 'user', language: 'id' })
      );
      const userIdBody = userIdStartRes.body || {};
      assert(
        userIdStartRes.status === 201 &&
          userIdBody.interviewType === 'user' &&
          userIdBody.language === 'id' &&
          userIdBody.usedCvContext === true &&
          Array.isArray(userIdBody.questions) &&
          userIdBody.questions.length === 3,
        `POST /api/interview/start (User, ID) returns 201 with 3 Indonesian questions`
      );

      // 13d. Gemini mock locks temperature=0.2 (start) & temperature=0 (evaluate) + anti-fabrication rewrite
      let capturedStartConfig = null;
      const startMockClient = {
        models: {
          generateContent: async ({ config }) => {
            capturedStartConfig = config;
            return {
              text: JSON.stringify({
                questions: [
                  {
                    index: 0,
                    question: 'Tell me about your payment webhook API work using Node.js and MySQL.',
                    contextTag: 'Based on your CV',
                    focusArea: 'Technical Ownership',
                  },
                  {
                    index: 1,
                    question: 'How did you design the automated nightly MySQL backup verification?',
                    contextTag: 'From your Work Wins',
                    focusArea: 'Impact & Reliability',
                  },
                  {
                    index: 2,
                    question: 'Tell me about a time you collaborated across teams under a tight deadline.',
                    contextTag: 'Behavioral',
                    focusArea: 'Collaboration',
                  },
                ],
              }),
            };
          },
        },
      };
      const geminiStartOut = await generateInterviewQuestions({
        interviewType: 'hr',
        language: 'en',
        roleTitle: 'Backend Engineer',
        cvContext: { skills: ['Node.js', 'MySQL'], experiences: ['Built payment webhook API'] },
        workWins: [{ title: 'Automated nightly MySQL backup verification' }],
        _aiClient: startMockClient,
      });
      assert(
        capturedStartConfig &&
          capturedStartConfig.temperature === 0.2 &&
          capturedStartConfig.topP === 0.85 &&
          geminiStartOut.engine === 'gemini' &&
          geminiStartOut.questions.length === 3,
        `generateInterviewQuestions Gemini mock locks temperature=0.2, topP=0.85 and returns 3 questions`
      );

      let capturedEvalConfig = null;
      const evalMockClient = {
        models: {
          generateContent: async ({ config }) => {
            capturedEvalConfig = config;
            return {
              text: JSON.stringify({
                starBreakdown: { situation: true, task: true, action: true, result: false },
                strength: 'You clearly described the Node.js implementation steps you owned.',
                improvement: 'Add a concrete metric to demonstrate the impact on settlement reliability.',
                sampleRewrite:
                  'When merchant callbacks timed out, my task was to stabilize our Node.js webhook API. I refactored retry handling and improved throughput by 45% for 500 users.',
              }),
            };
          },
        },
      };
      const geminiEvalOut = await evaluateInterviewAnswer({
        question: 'Walk me through your payment webhook API work.',
        userAnswer:
          'When merchant callbacks timed out on our staging server, my task was to fix the Node.js webhook handler so I refactored the retry queue.',
        roleTitle: 'Backend Engineer',
        interviewType: 'user',
        language: 'en',
        _aiClient: evalMockClient,
      });
      assert(
        capturedEvalConfig &&
          capturedEvalConfig.temperature === 0 &&
          capturedEvalConfig.topP === 0.1 &&
          geminiEvalOut.engine === 'gemini' &&
          !geminiEvalOut.sampleRewrite.includes('45%') &&
          !geminiEvalOut.sampleRewrite.includes('500 users') &&
          /\[X\]%/.test(geminiEvalOut.sampleRewrite) &&
          /\[number\]/.test(geminiEvalOut.sampleRewrite),
        `evaluateInterviewAnswer Gemini mock locks temperature=0, topP=0.1 and strips fabricated metrics into [X]% / [number]`
      );

      // 13e. POST /api/interview/evaluate validation 400 (short answer) & 404 (wrong sessionId)
      const shortAnswerRes = await makeRequest(
        port,
        '/api/interview/evaluate',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({
          sessionId: hrBody.sessionId,
          questionIndex: 0,
          question: hrBody.questions[0].question,
          userAnswer: 'Too short',
        })
      );
      assert(
        shortAnswerRes.status === 400 && shortAnswerRes.body.code === 'ANSWER_TOO_SHORT',
        `POST /api/interview/evaluate rejects short answer (<15 chars) with HTTP 400 ANSWER_TOO_SHORT`
      );

      const missingSessionRes = await makeRequest(
        port,
        '/api/interview/evaluate',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({
          sessionId: '999999999',
          questionIndex: 0,
          question: 'Tell me about yourself.',
          userAnswer: 'I built backend APIs using Node.js and MySQL during my internship.',
        })
      );
      assert(
        missingSessionRes.status === 404 && missingSessionRes.body.code === 'SESSION_NOT_FOUND',
        `POST /api/interview/evaluate returns HTTP 404 SESSION_NOT_FOUND for unknown session`
      );

      // 13f. Evaluate all 3 questions in the HR session -> sessionCompleted=true & numeric overallScore
      const eval0 = await makeRequest(
        port,
        '/api/interview/evaluate',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({
          sessionId: hrBody.sessionId,
          questionIndex: 0,
          question: hrBody.questions[0].question,
          userAnswer:
            'During our payment gateway rollout, I had to build reliable webhook endpoints in Node.js and MySQL so merchant settlements would not drop.',
        })
      );
      const e0 = eval0.body || {};
      assert(
        eval0.status === 200 &&
          Number.isInteger(e0.score) &&
          e0.score >= 0 &&
          e0.score <= 100 &&
          typeof e0.starBreakdown?.situation === 'boolean' &&
          typeof e0.starBreakdown?.task === 'boolean' &&
          typeof e0.starBreakdown?.action === 'boolean' &&
          typeof e0.starBreakdown?.result === 'boolean' &&
          /\[[^\[\]]+\]/.test(e0.sampleRewrite || '') &&
          e0.sessionCompleted === false &&
          e0.overallScore === null &&
          e0.completedCount === 1,
        `Evaluate Q0 returns STAR breakdown, [placeholder] sampleRewrite, completedCount=1, sessionCompleted=false (score=${e0.score})`
      );

      const eval1 = await makeRequest(
        port,
        '/api/interview/evaluate',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({
          sessionId: hrBody.sessionId,
          questionIndex: 1,
          question: hrBody.questions[1].question,
          userAnswer:
            'When our staging database had manual backup checks, my goal was to automate verification. I wrote a scheduled Node.js script that cut recovery check time by 40%.',
        })
      );
      assert(
        eval1.status === 200 &&
          eval1.body.completedCount === 2 &&
          eval1.body.sessionCompleted === false,
        `Evaluate Q1 increments completedCount=2 with sessionCompleted=false`
      );

      const eval2 = await makeRequest(
        port,
        '/api/interview/evaluate',
        'POST',
        { 'Content-Type': 'application/json', 'x-device-id': interviewTestDeviceId },
        JSON.stringify({
          sessionId: hrBody.sessionId,
          questionIndex: 2,
          question: hrBody.questions[2].question,
          userAnswer:
            'During a sprint review, a teammate flagged slow API latency. My goal was to address the feedback quickly, so I profiled our SQL queries and added indexes which reduced response delays noticeably.',
        })
      );
      const expectedOverall = Math.round((e0.score + eval1.body.score + eval2.body.score) / 3);
      assert(
        eval2.status === 200 &&
          eval2.body.completedCount === 3 &&
          eval2.body.sessionCompleted === true &&
          Number.isInteger(eval2.body.overallScore) &&
          eval2.body.overallScore === expectedOverall,
        `Evaluate Q2 completes session (sessionCompleted=true, overallScore=${eval2.body?.overallScore})`
      );

      // 13g. GET /api/interview/history returns the completed session
      const historyRes = await makeRequest(
        port,
        '/api/interview/history',
        'GET',
        { 'x-device-id': interviewTestDeviceId }
      );
      assert(
        historyRes.status === 200 &&
          historyRes.body.totalCompleted === 1 &&
          Array.isArray(historyRes.body.sessions) &&
          historyRes.body.sessions.length === 1 &&
          historyRes.body.sessions[0].sessionId === hrBody.sessionId &&
          historyRes.body.sessions[0].overallScore === expectedOverall &&
          historyRes.body.sessions[0].evaluations.length === 3,
        `GET /api/interview/history returns 1 completed session with 3 evaluations & overallScore=${expectedOverall}`
      );

      // 13h. GET /api/progress now marks q_mock_interview as completed!
      const postInterviewProgress = await makeRequest(
        port,
        '/api/progress',
        'GET',
        { 'x-device-id': interviewTestDeviceId }
      );
      const postInterviewQuest = (postInterviewProgress.body.quests || []).find(
        (q) => q.questKey === 'q_mock_interview'
      );
      assert(
        postInterviewProgress.status === 200 &&
          postInterviewProgress.body.completedInterviewCount === 1 &&
          postInterviewQuest &&
          postInterviewQuest.isCompleted === true,
        `q_mock_interview auto-completes (isCompleted=true, completedInterviewCount=1) after finishing 3-question drill`
      );
    } finally {
      await pool.execute('DELETE FROM interview_sessions WHERE device_id = ?', [interviewTestDeviceId]);
      await pool.execute('DELETE FROM work_wins WHERE device_id = ?', [interviewTestDeviceId]);
      await pool.execute('DELETE FROM scans WHERE device_id = ?', [interviewTestDeviceId]);
      await pool.execute('DELETE FROM career_quests WHERE device_id = ?', [interviewTestDeviceId]);
      await pool.execute('DELETE FROM career_profiles WHERE device_id = ?', [interviewTestDeviceId]);
    }

  } finally {
    server.close();
    await pool.end();
  }

  console.log('\n📊 ===============================================');
  console.log(`📊 Test Results: ${passedCount} PASSED, ${failedCount} FAILED`);
  console.log('📊 ===============================================\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});

