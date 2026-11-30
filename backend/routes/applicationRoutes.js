const express = require('express');
const router = express.Router();
const { pool } = require('../config/db');
const { matchJobDescription } = require('../services/aiJdService');
const {
  normalizeLanguage,
  resolveRequestLanguage,
} = require('../services/bilingualValidation');
const { resolveDeviceId, parseJsonSafe } = require('../utils/routeHelpers');

const VALID_APPLICATION_STATUSES = new Set([
  'applied',
  'hr_interview',
  'user_interview',
  'offer',
  'rejected',
]);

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

function normalizeStringList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    const key = trimmed.toLowerCase();
    if (trimmed && !seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function serializeApplicationRow(row) {
  return {
    id: String(row.id),
    deviceId: row.device_id,
    companyName: row.company_name,
    roleTitle: row.role_title,
    jdText: row.jd_text,
    matchScore: Number(row.match_score || 0),
    matchedKeywords: parseJsonSafe(row.matched_keywords_json, []),
    missingKeywords: parseJsonSafe(row.missing_keywords_json, []),
    tailoringTips: parseJsonSafe(row.tailoring_tips_json, []),
    status: row.status || 'applied',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function extractRewriteTextParts(rw) {
  const parts = [];
  if (!rw || typeof rw !== 'object') return parts;
  if (rw.applicant_name) parts.push(rw.applicant_name);
  if (rw.applicant_title) parts.push(rw.applicant_title);
  if (rw.summary) parts.push(rw.summary);

  const sections = parseJsonSafe(rw.sections, []);
  if (Array.isArray(sections)) {
    for (const sec of sections) {
      if (!sec || typeof sec !== 'object') continue;
      if (sec.heading) parts.push(sec.heading);
      if (Array.isArray(sec.entries)) {
        for (const entry of sec.entries) {
          if (!entry || typeof entry !== 'object') continue;
          if (entry.title) parts.push(entry.title);
          if (entry.subtitle) parts.push(entry.subtitle);
          if (Array.isArray(entry.bullets)) {
            parts.push(...entry.bullets.filter((b) => typeof b === 'string'));
          }
        }
      }
      if (Array.isArray(sec.skillGroups)) {
        for (const g of sec.skillGroups) {
          if (!g || typeof g !== 'object') continue;
          if (g.category) parts.push(g.category);
          if (g.items) parts.push(g.items);
        }
      }
      if (Array.isArray(sec.bullets)) {
        parts.push(...sec.bullets.filter((b) => typeof b === 'string'));
      }
    }
  }
  return parts;
}

/**
 * Reconstruct plain CV text from a specific scanToken (when provided) or the
 * device's latest scan in MySQL (`scans`, `scan_keywords`, `scan_rewrites`).
 * Always wrapped in try/catch so missing tables/DB issues never break matching.
 */
async function loadScanCvForDevice(deviceId, scanToken = null) {
  const parts = [];
  let matchedScan = null;

  try {
    if (scanToken) {
      const [scanRows] = await pool.execute(
        `SELECT s.id, s.scan_token, s.file_name, s.overall_score, s.summary,
                sk.job_title, sk.matched_keywords
         FROM scans s
         LEFT JOIN scan_keywords sk ON sk.scan_id = s.id
         WHERE s.device_id = ? AND s.scan_token = ?
         ORDER BY s.id DESC
         LIMIT 1`,
        [deviceId, scanToken]
      );

      if (scanRows.length === 0) {
        return {
          found: false,
          dbError: false,
          cvText: '',
          scanToken: null,
          fileName: null,
        };
      }

      matchedScan = scanRows[0];

      const [rewriteRows] = await pool.execute(
        `SELECT applicant_name, applicant_title, summary, sections
         FROM scan_rewrites
         WHERE scan_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [matchedScan.id]
      );
      if (rewriteRows.length > 0) {
        parts.push(...extractRewriteTextParts(rewriteRows[0]));
      }

      if (matchedScan.job_title) parts.push(matchedScan.job_title);
      if (matchedScan.summary) parts.push(matchedScan.summary);
      const matched = parseJsonSafe(matchedScan.matched_keywords, []);
      if (Array.isArray(matched) && matched.length > 0) {
        parts.push(`Skills: ${matched.join(', ')}`);
      }
    } else {
      // 1. Prefer the latest rewritten CV for this device (contains rich sections, entries, skills)
      const [rewriteRows] = await pool.execute(
        `SELECT sr.applicant_name, sr.applicant_title, sr.summary, sr.sections,
                s.scan_token, s.file_name
         FROM scan_rewrites sr
         JOIN scans s ON s.id = sr.scan_id
         WHERE s.device_id = ?
         ORDER BY sr.created_at DESC, sr.id DESC
         LIMIT 1`,
        [deviceId]
      );

      if (rewriteRows.length > 0) {
        parts.push(...extractRewriteTextParts(rewriteRows[0]));
        matchedScan = rewriteRows[0];
      }

      // 2. Also incorporate latest scans + scan_keywords (handles devices that scanned without rewriting)
      const [scanRows] = await pool.execute(
        `SELECT s.scan_token, s.file_name, s.summary, sk.job_title, sk.matched_keywords
         FROM scans s
         LEFT JOIN scan_keywords sk ON sk.scan_id = s.id
         WHERE s.device_id = ?
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT 1`,
        [deviceId]
      );

      if (scanRows.length > 0) {
        const sc = scanRows[0];
        if (!matchedScan) {
          matchedScan = sc;
        }
        if (sc.job_title) parts.push(sc.job_title);
        if (sc.summary) parts.push(sc.summary);
        const matched = parseJsonSafe(sc.matched_keywords, []);
        if (Array.isArray(matched) && matched.length > 0) {
          parts.push(`Skills: ${matched.join(', ')}`);
        }
      }
    }
  } catch (dbErr) {
    console.warn(`[Database Warning] Could not load scan CV text: ${dbErr.message}`);
    return {
      found: false,
      dbError: true,
      cvText: '',
      scanToken: null,
      fileName: null,
    };
  }

  const cvText = parts
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .join('\n');

  return {
    found: Boolean(matchedScan) || cvText.length > 0,
    dbError: false,
    cvText,
    scanToken: matchedScan?.scan_token || null,
    fileName: matchedScan?.file_name || null,
  };
}

/**
 * POST /api/applications/match
 * Runs JD vs CV keyword matching, deterministic matchScore, bilingual tailoring tips, and outreach note.
 */
router.post('/match', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    const {
      companyName,
      roleTitle,
      jdText,
      cvText = '',
      scanToken = '',
      language,
    } = req.body || {};

    const reqLang = resolveRequestLanguage({
      language,
      text: typeof jdText === 'string' ? jdText : '',
      acceptLanguage: req.headers['accept-language'],
    });

    const cleanCompany = typeof companyName === 'string' ? companyName.trim() : '';
    if (!cleanCompany) {
      return res.status(400).json(
        buildBilingualError(
          'COMPANY_NAME_REQUIRED',
          reqLang,
          'Company name is required.',
          'Nama perusahaan wajib diisi.'
        )
      );
    }

    const cleanRole = typeof roleTitle === 'string' ? roleTitle.trim() : '';
    if (!cleanRole) {
      return res.status(400).json(
        buildBilingualError(
          'ROLE_TITLE_REQUIRED',
          reqLang,
          'Role title is required.',
          'Nama posisi atau jabatan wajib diisi.'
        )
      );
    }

    const cleanJd = typeof jdText === 'string' ? jdText.trim() : '';
    if (cleanJd.length < 30) {
      return res.status(400).json(
        buildBilingualError(
          'JD_TEXT_TOO_SHORT',
          reqLang,
          'Job description text must be at least 30 characters.',
          'Teks deskripsi pekerjaan (JD) minimal harus 30 karakter.'
        )
      );
    }

    const providedCvText = typeof cvText === 'string' ? cvText.trim() : '';
    const cleanScanToken = typeof scanToken === 'string' ? scanToken.trim() : '';

    let effectiveCvText = providedCvText;
    let usedLatestScanFallback = false;
    let matchedScanToken = null;
    let matchedCvName = null;

    if (cleanScanToken) {
      const scanLookup = await loadScanCvForDevice(deviceId, cleanScanToken);
      if (!scanLookup.found && !scanLookup.dbError && !providedCvText) {
        return res.status(404).json(
          buildBilingualError(
            'SCAN_NOT_FOUND',
            reqLang,
            'Selected scanned CV was not found for this device.',
            'CV hasil scan yang dipilih tidak ditemukan untuk perangkat ini.'
          )
        );
      }
      if (!effectiveCvText && scanLookup.cvText.length > 0) {
        effectiveCvText = scanLookup.cvText;
      } else if (effectiveCvText && scanLookup.cvText.length > 0) {
        effectiveCvText = `${effectiveCvText}\n${scanLookup.cvText}`;
      }
      matchedScanToken = scanLookup.scanToken || cleanScanToken;
      matchedCvName = scanLookup.fileName || null;
    } else if (!effectiveCvText) {
      const latestLookup = await loadScanCvForDevice(deviceId, null);
      if (latestLookup.cvText.length > 0) {
        effectiveCvText = latestLookup.cvText;
        usedLatestScanFallback = true;
        matchedScanToken = latestLookup.scanToken;
        matchedCvName = latestLookup.fileName;
      }
    }

    const matchResult = await matchJobDescription({
      companyName: cleanCompany,
      roleTitle: cleanRole,
      jdText: cleanJd,
      cvText: effectiveCvText,
      language,
    });

    res.status(200).json({
      companyName: matchResult.companyName,
      roleTitle: matchResult.roleTitle,
      matchScore: matchResult.matchScore,
      language: matchResult.language,
      matchedKeywords: matchResult.matchedKeywords,
      missingKeywords: matchResult.missingKeywords,
      tailoringTips: matchResult.tailoringTips,
      outreachNote: matchResult.outreachNote,
      usedLatestScanFallback,
      matchedScanToken,
      matchedCvName,
      engine: matchResult.engine,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/applications
 * Lists all saved applications for the current deviceId ordered newest first.
 */
router.get('/', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    let applications = [];

    try {
      const [rows] = await pool.execute(
        `SELECT id, device_id, company_name, role_title, jd_text, match_score,
                matched_keywords_json, missing_keywords_json, tailoring_tips_json,
                status, created_at, updated_at
         FROM job_applications
         WHERE device_id = ?
         ORDER BY created_at DESC, id DESC`,
        [deviceId]
      );
      applications = rows.map(serializeApplicationRow);
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not query job_applications: ${dbErr.message}`);
    }

    res.status(200).json({
      deviceId,
      totalCount: applications.length,
      applications,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/applications
 * Saves a matched job application into the device's Application Tracker.
 */
router.post('/', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    const {
      companyName,
      roleTitle,
      jdText,
      matchScore = 0,
      matchedKeywords = [],
      missingKeywords = [],
      tailoringTips = [],
      status,
      language,
    } = req.body || {};

    const reqLang = resolveRequestLanguage({
      language,
      text: typeof jdText === 'string' ? jdText : '',
      acceptLanguage: req.headers['accept-language'],
    });

    const cleanCompany = typeof companyName === 'string' ? companyName.trim().slice(0, 160) : '';
    if (!cleanCompany) {
      return res.status(400).json(
        buildBilingualError(
          'COMPANY_NAME_REQUIRED',
          reqLang,
          'Company name is required.',
          'Nama perusahaan wajib diisi.'
        )
      );
    }

    const cleanRole = typeof roleTitle === 'string' ? roleTitle.trim().slice(0, 160) : '';
    if (!cleanRole) {
      return res.status(400).json(
        buildBilingualError(
          'ROLE_TITLE_REQUIRED',
          reqLang,
          'Role title is required.',
          'Nama posisi atau jabatan wajib diisi.'
        )
      );
    }

    const cleanJd = typeof jdText === 'string' ? jdText.trim() : '';
    if (!cleanJd) {
      return res.status(400).json(
        buildBilingualError(
          'JD_TEXT_REQUIRED',
          reqLang,
          'Job description text is required.',
          'Teks deskripsi pekerjaan (JD) wajib diisi.'
        )
      );
    }

    let cleanStatus = 'applied';
    if (status !== undefined && status !== null && String(status).trim() !== '') {
      const normalizedStatus = String(status).trim().toLowerCase();
      if (!VALID_APPLICATION_STATUSES.has(normalizedStatus)) {
        return res.status(400).json(
          buildBilingualError(
            'INVALID_APPLICATION_STATUS',
            reqLang,
            "Invalid application status. Must be one of: applied, hr_interview, user_interview, offer, rejected.",
            "Status lamaran tidak valid. Gunakan salah satu: applied, hr_interview, user_interview, offer, rejected."
          )
        );
      }
      cleanStatus = normalizedStatus;
    }

    const numericScore = Number(matchScore);
    const clampedScore = Number.isFinite(numericScore)
      ? Math.max(0, Math.min(100, Math.round(numericScore)))
      : 0;

    const cleanMatched = normalizeStringList(matchedKeywords);
    const cleanMissing = normalizeStringList(missingKeywords);
    const cleanTips = normalizeStringList(tailoringTips);

    let application = null;
    let totalCount = 1;

    try {
      const [insertRes] = await pool.execute(
        `INSERT INTO job_applications
          (device_id, company_name, role_title, jd_text, match_score,
           matched_keywords_json, missing_keywords_json, tailoring_tips_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          deviceId,
          cleanCompany,
          cleanRole,
          cleanJd,
          clampedScore,
          JSON.stringify(cleanMatched),
          JSON.stringify(cleanMissing),
          JSON.stringify(cleanTips),
          cleanStatus,
        ]
      );

      const insertedId = insertRes.insertId;
      const [rows] = await pool.execute(
        `SELECT id, device_id, company_name, role_title, jd_text, match_score,
                matched_keywords_json, missing_keywords_json, tailoring_tips_json,
                status, created_at, updated_at
         FROM job_applications
         WHERE id = ? AND device_id = ?
         LIMIT 1`,
        [insertedId, deviceId]
      );

      if (rows.length > 0) {
        application = serializeApplicationRow(rows[0]);
      } else {
        const nowIso = new Date().toISOString();
        application = {
          id: String(insertedId),
          deviceId,
          companyName: cleanCompany,
          roleTitle: cleanRole,
          jdText: cleanJd,
          matchScore: clampedScore,
          matchedKeywords: cleanMatched,
          missingKeywords: cleanMissing,
          tailoringTips: cleanTips,
          status: cleanStatus,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }

      const [countRows] = await pool.execute(
        `SELECT COUNT(*) AS totalCount FROM job_applications WHERE device_id = ?`,
        [deviceId]
      );
      totalCount = Number(countRows[0]?.totalCount || 1);
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not save job application to MySQL: ${dbErr.message}`);
      return res.status(503).json(
        buildBilingualError(
          'DATABASE_UNAVAILABLE',
          reqLang,
          'Could not save application because the database is temporarily unavailable.',
          'Gagal menyimpan lamaran karena database sedang tidak tersedia.'
        )
      );
    }

    res.status(201).json({
      application,
      totalCount,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/applications/:id/status
 * Updates the pipeline status of an existing job application owned by deviceId.
 */
router.patch('/:id/status', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    const { status, language } = req.body || {};
    const reqLang = resolveRequestLanguage({
      language,
      acceptLanguage: req.headers['accept-language'],
    });

    const normalizedStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
    if (!VALID_APPLICATION_STATUSES.has(normalizedStatus)) {
      return res.status(400).json(
        buildBilingualError(
          'INVALID_APPLICATION_STATUS',
          reqLang,
          "Invalid application status. Must be one of: applied, hr_interview, user_interview, offer, rejected.",
          "Status lamaran tidak valid. Gunakan salah satu: applied, hr_interview, user_interview, offer, rejected."
        )
      );
    }

    const numericId = Number(req.params.id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return res.status(404).json(
        buildBilingualError(
          'APPLICATION_NOT_FOUND',
          reqLang,
          'Job application was not found.',
          'Data lamaran kerja tidak ditemukan.'
        )
      );
    }

    try {
      const [updateRes] = await pool.execute(
        `UPDATE job_applications
         SET status = ?
         WHERE id = ? AND device_id = ?`,
        [normalizedStatus, numericId, deviceId]
      );

      if (!updateRes || updateRes.affectedRows === 0) {
        return res.status(404).json(
          buildBilingualError(
            'APPLICATION_NOT_FOUND',
            reqLang,
            'Job application was not found.',
            'Data lamaran kerja tidak ditemukan.'
          )
        );
      }

      const [rows] = await pool.execute(
        `SELECT id, device_id, company_name, role_title, jd_text, match_score,
                matched_keywords_json, missing_keywords_json, tailoring_tips_json,
                status, created_at, updated_at
         FROM job_applications
         WHERE id = ? AND device_id = ?
         LIMIT 1`,
        [numericId, deviceId]
      );

      if (rows.length === 0) {
        return res.status(404).json(
          buildBilingualError(
            'APPLICATION_NOT_FOUND',
            reqLang,
            'Job application was not found.',
            'Data lamaran kerja tidak ditemukan.'
          )
        );
      }

      return res.status(200).json({
        application: serializeApplicationRow(rows[0]),
      });
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not update application status: ${dbErr.message}`);
      return res.status(503).json(
        buildBilingualError(
          'DATABASE_UNAVAILABLE',
          reqLang,
          'Could not update application status because the database is temporarily unavailable.',
          'Gagal memperbarui status lamaran karena database sedang tidak tersedia.'
        )
      );
    }
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/applications/:id
 * Deletes a job application owned by deviceId and returns remaining totalCount.
 */
router.delete('/:id', async (req, res, next) => {
  try {
    const deviceId = resolveDeviceId(req);
    const reqLang = resolveRequestLanguage({
      acceptLanguage: req.headers['accept-language'],
    });

    const numericId = Number(req.params.id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return res.status(404).json(
        buildBilingualError(
          'APPLICATION_NOT_FOUND',
          reqLang,
          'Job application was not found.',
          'Data lamaran kerja tidak ditemukan.'
        )
      );
    }

    try {
      const [delRes] = await pool.execute(
        `DELETE FROM job_applications
         WHERE id = ? AND device_id = ?`,
        [numericId, deviceId]
      );

      if (!delRes || delRes.affectedRows === 0) {
        return res.status(404).json(
          buildBilingualError(
            'APPLICATION_NOT_FOUND',
            reqLang,
            'Job application was not found.',
            'Data lamaran kerja tidak ditemukan.'
          )
        );
      }

      const [countRows] = await pool.execute(
        `SELECT COUNT(*) AS totalCount FROM job_applications WHERE device_id = ?`,
        [deviceId]
      );
      const totalCount = Number(countRows[0]?.totalCount || 0);

      return res.status(200).json({
        deletedId: String(numericId),
        totalCount,
      });
    } catch (dbErr) {
      console.warn(`[Database Warning] Could not delete job application: ${dbErr.message}`);
      return res.status(503).json(
        buildBilingualError(
          'DATABASE_UNAVAILABLE',
          reqLang,
          'Could not delete application because the database is temporarily unavailable.',
          'Gagal menghapus lamaran karena database sedang tidak tersedia.'
        )
      );
    }
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.VALID_APPLICATION_STATUSES = VALID_APPLICATION_STATUSES;
