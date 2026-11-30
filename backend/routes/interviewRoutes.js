const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const {
  generateInterviewQuestions,
  evaluateInterviewAnswer,
  VALID_INTERVIEW_TYPES,
} = require('../services/aiInterviewService');
const {
  normalizeLanguage,
  resolveRequestLanguage,
} = require('../services/bilingualValidation');
const { resolveDeviceId, parseJsonSafe } = require('../utils/routeHelpers');

function buildBilingualError(code, lang, errorEn, errorId) {
  const normalizedLang = normalizeLanguage(lang);
  return {
    error: normalizedLang === 'id' ? errorId : errorEn,
    errorEn,
    errorId,
    language: normalizedLang,
    code,
  };
}

function dedupeStrings(arr) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function extractRewriteContext(rw) {
  const skills = [];
  const experiences = [];
  const rawParts = [];

  if (!rw || typeof rw !== 'object') {
    return { roleTitle: '', summary: '', skills, experiences, rawParts };
  }

  const roleTitle = typeof rw.applicant_title === 'string' ? rw.applicant_title.trim() : '';
  const summary = typeof rw.summary === 'string' ? rw.summary.trim() : '';

  if (rw.applicant_name) rawParts.push(rw.applicant_name);
  if (roleTitle) rawParts.push(roleTitle);
  if (summary) rawParts.push(summary);

  const sections = parseJsonSafe(rw.sections, []);
  if (Array.isArray(sections)) {
    for (const sec of sections) {
      if (!sec || typeof sec !== 'object') continue;
      const heading = String(sec.heading || '').trim();
      const secType = String(sec.type || '').trim().toLowerCase();
      const isSkillSection =
        secType === 'skills' || /skill|keahlian|kemampuan|tools|tech/i.test(heading);
      const isExpSection =
        secType === 'experience' ||
        secType === 'projects' ||
        /experience|pengalaman|project|proyek|work|kerja|magang|internship/i.test(heading);

      if (heading) rawParts.push(heading);

      if (Array.isArray(sec.entries)) {
        for (const entry of sec.entries) {
          if (!entry || typeof entry !== 'object') continue;
          const title = typeof entry.title === 'string' ? entry.title.trim() : '';
          const subtitle = typeof entry.subtitle === 'string' ? entry.subtitle.trim() : '';
          if (title) rawParts.push(title);
          if (subtitle) rawParts.push(subtitle);
          if (Array.isArray(entry.bullets)) {
            for (const b of entry.bullets) {
              if (typeof b === 'string' && b.trim()) {
                rawParts.push(b.trim());
                if (isExpSection || !isSkillSection) {
                  experiences.push(b.trim());
                }
              }
            }
          } else if (isExpSection && title) {
            experiences.push(subtitle ? `${title} — ${subtitle}` : title);
          }
        }
      }

      if (Array.isArray(sec.skillGroups)) {
        for (const g of sec.skillGroups) {
          if (!g || typeof g !== 'object') continue;
          if (g.category) rawParts.push(g.category);
          if (typeof g.items === 'string' && g.items.trim()) {
            rawParts.push(g.items);
            const splitSkills = g.items
              .split(/[,;|•]/)
              .map((s) => s.trim())
              .filter((s) => s.length >= 2 && s.length <= 40);
            skills.push(...splitSkills);
          }
        }
      }

      if (Array.isArray(sec.bullets)) {
        for (const b of sec.bullets) {
          if (typeof b !== 'string' || !b.trim()) continue;
          rawParts.push(b.trim());
          if (isSkillSection) {
            const splitSkills = b
              .split(/[,;|•]/)
              .map((s) => s.trim())
              .filter((s) => s.length >= 2 && s.length <= 40);
            skills.push(...splitSkills);
          } else if (isExpSection || b.trim().length >= 20) {
            experiences.push(b.trim());
          }
        }
      }
    }
  }

  return {
    roleTitle,
    summary,
    skills: dedupeStrings(skills),
    experiences: dedupeStrings(experiences),
    rawParts,
  };
}

/**
 * Load device's CV context (`scans` + `scan_keywords` + `scan_rewrites`),
 * recent `work_wins` (up to 5), and fallback `career_profiles.target_role`.
 * Every DB query is wrapped in try/catch so no unhandled 500 occurs.
 */
async function loadInterviewContext(deviceId, scanToken = null) {
  let roleTitle = '';
  let summary = '';
  const skills = [];
  const experiences = [];
  const rawParts = [];
  let workWins = [];

  try {
    let scanRow = null;
    if (scanToken) {
      const [rows] = await pool.execute(
        `SELECT s.id, s.scan_token, s.summary, sk.job_title, sk.matched_keywords
         FROM scans s
         LEFT JOIN scan_keywords sk ON sk.scan_id = s.id
         WHERE s.device_id = ? AND s.scan_token = ?
         ORDER BY s.id DESC
         LIMIT 1`,
        [deviceId, scanToken]
      );
      if (rows.length > 0) scanRow = rows[0];
    } else {
      const [rows] = await pool.execute(
        `SELECT s.id, s.scan_token, s.summary, sk.job_title, sk.matched_keywords
         FROM scans s
         LEFT JOIN scan_keywords sk ON sk.scan_id = s.id
         WHERE s.device_id = ?
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT 1`,
        [deviceId]
      );
      if (rows.length > 0) scanRow = rows[0];
    }

    if (scanRow) {
      if (scanRow.job_title && String(scanRow.job_title).trim()) {
        roleTitle = String(scanRow.job_title).trim();
      }
      if (scanRow.summary && String(scanRow.summary).trim()) {
        summary = String(scanRow.summary).trim();
        rawParts.push(summary);
      }
      const matched = parseJsonSafe(scanRow.matched_keywords, []);
      if (Array.isArray(matched)) {
        skills.push(...matched);
        if (matched.length > 0) rawParts.push(`Skills: ${matched.join(', ')}`);
      }

      const [rwRows] = await pool.execute(
        `SELECT applicant_name, applicant_title, summary, sections
         FROM scan_rewrites
         WHERE scan_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [scanRow.id]
      );
      if (rwRows.length > 0) {
        const extracted = extractRewriteContext(rwRows[0]);
        if (!roleTitle && extracted.roleTitle) roleTitle = extracted.roleTitle;
        if (extracted.summary) summary = extracted.summary;
        skills.push(...extracted.skills);
        experiences.push(...extracted.experiences);
        rawParts.push(...extracted.rawParts);
      }
    } else if (!scanToken) {
      // Fallback: check latest scan_rewrites directly in case scans query returned empty
      const [rwRows] = await pool.execute(
        `SELECT sr.applicant_name, sr.applicant_title, sr.summary, sr.sections
         FROM scan_rewrites sr
         JOIN scans s ON s.id = sr.scan_id
         WHERE s.device_id = ?
         ORDER BY sr.created_at DESC, sr.id DESC
         LIMIT 1`,
        [deviceId]
      );
      if (rwRows.length > 0) {
        const extracted = extractRewriteContext(rwRows[0]);
        if (!roleTitle && extracted.roleTitle) roleTitle = extracted.roleTitle;
        if (extracted.summary) summary = extracted.summary;
        skills.push(...extracted.skills);
        experiences.push(...extracted.experiences);
        rawParts.push(...extracted.rawParts);
      }
    }
  } catch (dbErr) {
    console.warn(`[Database Warning] Could not load CV context for interview: ${dbErr.message}`);
  }

  try {
    const [winRows] = await pool.execute(
      `SELECT id, title, impact_metric, category, language, star_bullet, created_at
       FROM work_wins
       WHERE device_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 5`,
      [deviceId]
    );
    workWins = winRows.map((w) => ({
      id: String(w.id),
      title: w.title || '',
      impactMetric: w.impact_metric || '',
      category: w.category || 'project_delivery',
      language: w.language || 'en',
      starBullet: w.star_bullet || '',
    }));
  } catch (dbErr) {
    console.warn(`[Database Warning] Could not load work_wins for interview: ${dbErr.message}`);
  }

  if (!roleTitle) {
    try {
      const [profileRows] = await pool.execute(
        `SELECT target_role FROM career_profiles WHERE device_id = ? LIMIT 1`,
        [deviceId]
      );
      if (profileRows.length > 0 && profileRows[0].target_role) {
        roleTitle = String(profileRows[0].target_role).trim();
      }
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not load career_profiles target_role: ${dbErr.message}`);
    }
  }

  return {
    roleTitle,
    cvContext: {
      roleTitle,
      summary,
      skills: dedupeStrings(skills),
      experiences: dedupeStrings(experiences),
      rawText: rawParts.join('\n'),
    },
    workWins,
  };
}

function serializeHistorySession(row) {
  return {
    sessionId: String(row.id),
    roleTitle: row.role_title,
    interviewType: row.interview_type || 'hr',
    language: row.language || 'en',
    overallScore:
      row.overall_score !== null && row.overall_score !== undefined
        ? Number(row.overall_score)
        : null,
    questions: parseJsonSafe(row.questions_json, []),
    evaluations: parseJsonSafe(row.evaluations_json, []),
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

/**
 * POST /api/interview/start
 * Starts a 3-question HR or User mock interview grounded in the device's CV and Work Wins.
 */
router.post('/start', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    const { interviewType, language = 'auto', scanToken } = req.body || {};

    const reqLang = resolveRequestLanguage({
      language,
      acceptLanguage: req.headers['accept-language'],
    });

    let normalizedType = 'hr';
    if (interviewType !== undefined && interviewType !== null && String(interviewType).trim() !== '') {
      const candidateType = String(interviewType).trim().toLowerCase();
      if (!VALID_INTERVIEW_TYPES.has(candidateType)) {
        return res.status(400).json(
          buildBilingualError(
            'INVALID_INTERVIEW_TYPE',
            reqLang,
            "Invalid interviewType. Must be either 'hr' or 'user'.",
            "Jenis wawancara (interviewType) tidak valid. Pilih 'hr' atau 'user'."
          )
        );
      }
      normalizedType = candidateType;
    }

    const cleanScanToken =
      typeof scanToken === 'string' && scanToken.trim() ? scanToken.trim() : null;

    const { roleTitle, cvContext, workWins } = await loadInterviewContext(
      deviceId,
      cleanScanToken
    );

    const generated = await generateInterviewQuestions({
      interviewType: normalizedType,
      language,
      roleTitle,
      cvContext,
      workWins,
    });

    const cleanRoleTitle = String(generated.roleTitle || 'Professional').slice(0, 160);
    let sessionId = null;

    try {
      const [insertRes] = await pool.execute(
        `INSERT INTO interview_sessions
          (device_id, role_title, interview_type, language, questions_json, evaluations_json, overall_score, completed_at)
         VALUES (?, ?, ?, ?, ?, '[]', NULL, NULL)`,
        [
          deviceId,
          cleanRoleTitle,
          generated.interviewType,
          generated.language,
          JSON.stringify(generated.questions),
        ]
      );
      sessionId = String(insertRes.insertId);
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not save interview session: ${dbErr.message}`);
      return res.status(503).json(
        buildBilingualError(
          'DATABASE_UNAVAILABLE',
          generated.language,
          'Could not start interview session because the database is temporarily unavailable.',
          'Gagal memulai sesi wawancara karena database sedang tidak tersedia.'
        )
      );
    }

    return res.status(201).json({
      sessionId,
      roleTitle: cleanRoleTitle,
      interviewType: generated.interviewType,
      language: generated.language,
      questions: generated.questions,
      usedCvContext: generated.usedCvContext,
      engine: generated.engine,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/interview/evaluate
 * Evaluates a candidate's answer for questionIndex 0..2 using STAR analysis and updates the session.
 */
router.post('/evaluate', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    const { sessionId, questionIndex, question, userAnswer, language } = req.body || {};

    const reqLang = resolveRequestLanguage({
      language,
      text: typeof userAnswer === 'string' ? userAnswer : '',
      acceptLanguage: req.headers['accept-language'],
    });

    const rawSessionId =
      sessionId !== undefined && sessionId !== null ? String(sessionId).trim() : '';
    if (!rawSessionId) {
      return res.status(400).json(
        buildBilingualError(
          'SESSION_ID_REQUIRED',
          reqLang,
          'sessionId is required.',
          'sessionId wajib disertakan.'
        )
      );
    }

    const isInvalidIndexType =
      questionIndex === undefined ||
      questionIndex === null ||
      questionIndex === '' ||
      typeof questionIndex === 'boolean';
    const qIndex = Number(questionIndex);
    if (isInvalidIndexType || !Number.isInteger(qIndex) || qIndex < 0 || qIndex > 2) {
      return res.status(400).json(
        buildBilingualError(
          'INVALID_QUESTION_INDEX',
          reqLang,
          'questionIndex must be an integer between 0 and 2.',
          'questionIndex harus berupa bilangan bulat antara 0 hingga 2.'
        )
      );
    }

    const cleanQuestion = typeof question === 'string' ? question.trim() : '';
    if (!cleanQuestion) {
      return res.status(400).json(
        buildBilingualError(
          'QUESTION_REQUIRED',
          reqLang,
          'question text is required.',
          'Teks pertanyaan wawancara wajib disertakan.'
        )
      );
    }

    const cleanAnswer = typeof userAnswer === 'string' ? userAnswer.trim() : '';
    if (cleanAnswer.length < 15) {
      return res.status(400).json(
        buildBilingualError(
          'ANSWER_TOO_SHORT',
          reqLang,
          'Your answer must be at least 15 characters to evaluate.',
          'Jawaban Anda minimal harus 15 karakter agar dapat dievaluasi.'
        )
      );
    }

    const numericSessionId = Number(rawSessionId);
    if (!Number.isInteger(numericSessionId) || numericSessionId <= 0) {
      return res.status(404).json(
        buildBilingualError(
          'SESSION_NOT_FOUND',
          reqLang,
          'Interview session was not found for this device.',
          'Sesi wawancara tidak ditemukan untuk perangkat ini.'
        )
      );
    }

    let sessionRow = null;
    try {
      const [rows] = await pool.execute(
        `SELECT id, device_id, role_title, interview_type, language,
                questions_json, evaluations_json, overall_score, completed_at
         FROM interview_sessions
         WHERE id = ? AND device_id = ?
         LIMIT 1`,
        [numericSessionId, deviceId]
      );
      if (rows.length === 0) {
        return res.status(404).json(
          buildBilingualError(
            'SESSION_NOT_FOUND',
            reqLang,
            'Interview session was not found for this device.',
            'Sesi wawancara tidak ditemukan untuk perangkat ini.'
          )
        );
      }
      sessionRow = rows[0];
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not query interview_sessions: ${dbErr.message}`);
      return res.status(503).json(
        buildBilingualError(
          'DATABASE_UNAVAILABLE',
          reqLang,
          'Could not load interview session because the database is temporarily unavailable.',
          'Gagal memuat sesi wawancara karena database sedang tidak tersedia.'
        )
      );
    }

    let effectiveLang = sessionRow.language || 'en';
    if (typeof language === 'string' && language.trim()) {
      const cleanedLang = language.trim().toLowerCase();
      if (cleanedLang === 'auto') {
        effectiveLang = 'auto';
      } else {
        effectiveLang = normalizeLanguage(cleanedLang, cleanAnswer);
      }
    }

    const evalResult = await evaluateInterviewAnswer({
      question: cleanQuestion,
      userAnswer: cleanAnswer,
      roleTitle: sessionRow.role_title,
      interviewType: sessionRow.interview_type,
      language: effectiveLang,
    });

    const existingEvals = parseJsonSafe(sessionRow.evaluations_json, []);
    const evalList = Array.isArray(existingEvals)
      ? existingEvals.filter((e) => e && Number(e.questionIndex) !== qIndex)
      : [];

    evalList.push({
      questionIndex: qIndex,
      question: cleanQuestion,
      userAnswer: cleanAnswer,
      score: evalResult.score,
      starBreakdown: evalResult.starBreakdown,
      strength: evalResult.strength,
      improvement: evalResult.improvement,
      sampleRewrite: evalResult.sampleRewrite,
      language: evalResult.language,
      engine: evalResult.engine,
      evaluatedAt: new Date().toISOString(),
    });
    evalList.sort((a, b) => Number(a.questionIndex) - Number(b.questionIndex));

    const evalByIndex = new Map();
    for (const item of evalList) {
      const idx = Number(item.questionIndex);
      if (idx >= 0 && idx <= 2) {
        evalByIndex.set(idx, item);
      }
    }

    const completedCount = evalByIndex.size;
    const sessionCompleted = evalByIndex.has(0) && evalByIndex.has(1) && evalByIndex.has(2);
    const overallScore = sessionCompleted
      ? Math.round(
          (Number(evalByIndex.get(0).score || 0) +
            Number(evalByIndex.get(1).score || 0) +
            Number(evalByIndex.get(2).score || 0)) /
            3
        )
      : null;

    try {
      if (sessionCompleted) {
        await pool.execute(
          `UPDATE interview_sessions
           SET evaluations_json = ?,
               overall_score = ?,
               completed_at = COALESCE(completed_at, NOW())
           WHERE id = ? AND device_id = ?`,
          [JSON.stringify(evalList), overallScore, numericSessionId, deviceId]
        );

        // Auto-mark q_mock_interview quest completed if row already exists
        try {
          await pool.execute(
            `UPDATE career_quests
             SET is_completed = TRUE, completed_at = COALESCE(completed_at, NOW())
             WHERE device_id = ? AND quest_key = 'q_mock_interview'`,
            [deviceId]
          );
        } catch (questErr) {
          console.warn(
            `[Database Warning] Could not auto-complete q_mock_interview quest: ${questErr.message}`
          );
        }
      } else {
        await pool.execute(
          `UPDATE interview_sessions
           SET evaluations_json = ?
           WHERE id = ? AND device_id = ?`,
          [JSON.stringify(evalList), numericSessionId, deviceId]
        );
      }
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not persist interview evaluation: ${dbErr.message}`);
      return res.status(503).json(
        buildBilingualError(
          'DATABASE_UNAVAILABLE',
          evalResult.language,
          'Could not save interview evaluation because the database is temporarily unavailable.',
          'Gagal menyimpan hasil evaluasi wawancara karena database sedang tidak tersedia.'
        )
      );
    }

    return res.status(200).json({
      sessionId: String(numericSessionId),
      questionIndex: qIndex,
      score: evalResult.score,
      starBreakdown: evalResult.starBreakdown,
      strength: evalResult.strength,
      improvement: evalResult.improvement,
      sampleRewrite: evalResult.sampleRewrite,
      sessionCompleted,
      overallScore,
      completedCount,
      language: evalResult.language,
      engine: evalResult.engine,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/interview/history
 * Returns up to 20 completed mock interview sessions for the current deviceId.
 */
router.get('/history', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    let sessions = [];

    try {
      const [rows] = await pool.execute(
        `SELECT id, role_title, interview_type, language,
                questions_json, evaluations_json, overall_score, completed_at, created_at
         FROM interview_sessions
         WHERE device_id = ? AND completed_at IS NOT NULL
         ORDER BY completed_at DESC, id DESC
         LIMIT 20`,
        [deviceId]
      );
      sessions = rows.map(serializeHistorySession);
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not query interview history: ${dbErr.message}`);
    }

    return res.status(200).json({
      deviceId,
      totalCompleted: sessions.length,
      sessions,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
