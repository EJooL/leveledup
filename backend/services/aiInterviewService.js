/**
 * CV-Based AI Mock Interview Simulator Service for LeveledUp
 * - Generates 3 HR or User/Hiring-Manager interview questions grounded in CV + Work Wins.
 * - Evaluates user answers via STAR breakdown, deterministic/aligned 0..100 scoring,
 *   concise 1-sentence strength & improvement, and Zero-Hallucination sampleRewrite.
 * - Uses Gemini 2.5 Flash (temp=0.2, topP=0.85 for question generation; temp=0, topP=0.1 for evaluation)
 *   with deterministic bilingual ('id' | 'en') rule-based fallback.
 */

const { ai, isAiAvailable } = require('../config/ai');
const { inferJobRole } = require('./ruleBasedService');
const { detectTextLanguage, normalizeLanguage } = require('./bilingualValidation');
const {
  generateJsonWithGemini,
  hasQuantifiedMetric,
  hasBracketPlaceholder,
  sanitizeFabricatedMetrics,
} = require('./aiGuardrails');

const INTERVIEW_START_TEMPERATURE = 0.2;
const INTERVIEW_START_TOP_P = 0.85;
const INTERVIEW_EVAL_TEMPERATURE = 0;
const INTERVIEW_EVAL_TOP_P = 0.1;
const INTERVIEW_DEFAULT_MODELS = ['gemini-2.5-flash', 'gemini-3-flash-preview'];

const VALID_INTERVIEW_TYPES = new Set(['hr', 'user']);

const ID_EXTRA_INTERVIEW_SIGNALS = [
  /\bsaya\b/i,
  /\bkami\b/i,
  /\bketika\b/i,
  /\bsaat\b/i,
  /\bproyek\b/i,
  /\bberhasil\b/i,
  /\bperusahaan\b/i,
  /\bmengembangkan\b/i,
  /\bmenyelesaikan\b/i,
  /\bmeningkatkan\b/i,
  /\bpengalaman\b/i,
  /\bkendala\b/i,
];

// Bilingual STAR detection patterns
const STAR_PATTERNS = {
  situation: [
    /\b(?:when|while|during|at\s+my|in\s+my|on\s+a|project|team|company|client|faced|challenge|problem|issue|bottleneck|deadline|context|background|previously|recently|launch|rollout|sprint)\b/i,
    /\b(?:ketika|saat|waktu|di\s+tim|di\s+perusahaan|pada\s+proyek|menghadapi|masalah|kendala|tantangan|situasi|latar\s+belakang|sebelumnya|tenggat|peluncuran)\b/i,
  ],
  task: [
    /\b(?:goal|objective|target|needed\s+to|had\s+to|responsible\s+for|my\s+role|my\s+task|tasked\s+with|assigned|asked\s+to|aimed\s+to|expected\s+to|ensure|deliver|solve)\b/i,
    /\b(?:tujuan|target|tugas|ditugaskan|peran\s+saya|harus|diminta|bertanggung\s+jawab|fokus\s+saya|memastikan|menyelesaikan|mengatasi)\b/i,
  ],
  action: [
    /\b(?:built|building|designed|designing|implemented|implementing|refactored|refactoring|created|creating|developed|developing|analyzed|analyzing|optimized|optimizing|led|leading|coordinated|coordinating|tested|testing|debugged|debugging|migrated|migrating|proposed|resolved|fixed|fixing|wrote|writing|configured|automated|automating|collaborated|presented|monitored|streamlined|launched|profiled|added|set\s+up)\b/i,
    /\b(?:membangun|merancang|mengimplementasikan|membuat|mengembangkan|menganalisis|mengoptimalkan|memimpin|mengoordinasikan|menguji|memperbaiki|menyelesaikan|menyusun|melakukan|menggunakan|menerapkan|berkoordinasi|mengotomatisasi|mempresentasikan|menangani|menambahkan)\b/i,
  ],
  result: [
    /\b(?:result|outcome|impact|improved|improving|reduced|reducing|increased|increasing|achieved|delivered|launched|saved|faster|successfully|decreased|grew|boosted|resolved|eliminated|cut|higher|lower|so\s+that)\b/i,
    /\b(?:hasilnya|hasil|berdampak|dampak|meningkatkan|mengurangi|berhasil|selesai|lebih\s+cepat|efisien|peningkatan|penurunan|tercapai|sukses|menghemat|menurunkan|sehingga)\b/i,
  ],
};

function cleanSnippet(str, maxLen = 90) {
  if (typeof str !== 'string') return '';
  const normalized = str
    .replace(/^[-•*▪●\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

function getFirstSentence(text, maxLen = 240) {
  if (typeof text !== 'string' || !text.trim()) return '';
  const protectedText = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b(PT|CV|Dr|Mr|Mrs|Ms|e\.g|i\.e)\./gi, '$1<DOT>');
  const parts = protectedText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/<DOT>/g, '.').trim())
    .filter(Boolean);
  let first = parts[0] || text.trim();
  if (first.length > maxLen) {
    first = `${first.slice(0, maxLen - 1).trimEnd()}…`;
  }
  if (!/[.!?…]$/.test(first)) {
    first += '.';
  }
  return first;
}

/**
 * Detect interview language ('id' | 'en') from explicit preference or source text.
 */
function detectInterviewLanguage(explicitLanguage, sourceText = '') {
  if (
    typeof explicitLanguage === 'string' &&
    explicitLanguage.trim() &&
    explicitLanguage.trim().toLowerCase() !== 'auto'
  ) {
    return normalizeLanguage(explicitLanguage, sourceText);
  }

  const text = typeof sourceText === 'string' ? sourceText.trim() : '';
  if (!text) return 'en';

  const base = detectTextLanguage(text);
  if (base === 'id') return 'id';

  let idHits = 0;
  for (const rx of ID_EXTRA_INTERVIEW_SIGNALS) {
    if (rx.test(text)) idHits += 1;
  }
  if (idHits >= 2) return 'id';

  return 'en';
}

function getModelChain(overrideModels) {
  if (Array.isArray(overrideModels) && overrideModels.length > 0) {
    return [...new Set(overrideModels.filter(Boolean))];
  }
  const envModel = process.env.GEMINI_MODEL && process.env.GEMINI_MODEL.trim();
  return envModel
    ? [...new Set([envModel, ...INTERVIEW_DEFAULT_MODELS])]
    : [...INTERVIEW_DEFAULT_MODELS];
}

function normalizeContextTag(tag, fallbackTag) {
  if (typeof tag === 'string' && tag.trim().length >= 3 && tag.trim().length <= 40) {
    return tag.trim();
  }
  return fallbackTag;
}

/**
 * Build 3 deterministic bilingual interview questions grounded strictly in real CV/Work Wins context.
 * Never fabricates company names, project names, or metrics.
 */
function buildFallbackQuestions({
  interviewType = 'hr',
  roleTitle = 'Professional',
  cvContext = {},
  workWins = [],
  lang = 'en',
}) {
  const isId = lang === 'id';
  const isUser = interviewType === 'user';
  const cleanRole =
    typeof roleTitle === 'string' && roleTitle.trim()
      ? roleTitle.trim()
      : isId
        ? 'Profesional'
        : 'Professional';

  const skills = Array.isArray(cvContext.skills)
    ? cvContext.skills.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const experiences = Array.isArray(cvContext.experiences)
    ? cvContext.experiences.map((e) => cleanSnippet(e, 95)).filter(Boolean)
    : [];
  const wins = Array.isArray(workWins)
    ? workWins.filter((w) => w && typeof w.title === 'string' && w.title.trim())
    : [];

  const topSkillsText = skills.slice(0, 3).join(', ');
  const primaryExp = experiences[0] || '';
  const secondaryExp = experiences[1] || '';
  const primaryWin = wins[0] ? cleanSnippet(wins[0].title, 85) : '';

  const tagCv = isId ? 'Berdasarkan CV Anda' : 'Based on your CV';
  const tagWin = isId ? 'Dari Work Wins Anda' : 'From your Work Wins';
  const tagBehavioral = isId ? 'Perilaku' : 'Behavioral';
  const tagTech = isId ? 'Pendalaman Teknis' : 'Technical Depth';

  if (isUser) {
    // Hiring Manager / User Technical & Functional Deep-Dive
    let q0;
    let q0Tag = tagTech;
    if (primaryExp) {
      q0Tag = tagCv;
      q0 = isId
        ? `Di CV Anda tertulis pengalaman terkait "${primaryExp}". Jelaskan pendekatan teknis atau alur kerja yang Anda ambil, kendala terbesar yang muncul, dan bagaimana Anda memvalidasi hasilnya.`
        : `Your CV highlights "${primaryExp}". Walk me through the technical approach you took, the hardest obstacle you encountered, and how you validated the final outcome.`;
    } else if (topSkillsText) {
      q0Tag = tagCv;
      q0 = isId
        ? `Berdasarkan keahlian ${topSkillsText} di CV Anda, ceritakan satu kasus nyata saat Anda menerapkannya untuk menyelesaikan masalah penting sebagai ${cleanRole}.`
        : `Drawing on your listed skills in ${topSkillsText}, walk me through a concrete problem you solved as a ${cleanRole} and why you chose that approach.`;
    } else {
      q0 = isId
        ? `Sebagai ${cleanRole}, ceritakan satu tantangan teknis atau operasional paling kompleks yang pernah Anda tangani dari awal hingga selesai, termasuk keputusan utamanya.`
        : `As a ${cleanRole}, walk me through the most complex technical or execution challenge you have handled end-to-end and the key decisions you made.`;
    }

    let q1;
    let q1Tag = tagTech;
    if (primaryWin) {
      q1Tag = tagWin;
      q1 = isId
        ? `Pada Work Win Anda "${primaryWin}", trade-off atau alternatif solusi apa saja yang sempat Anda pertimbangkan sebelum mengeksekusi solusi akhir, dan bagaimana Anda mengukur dampaknya?`
        : `For your recorded Work Win "${primaryWin}", what alternative approaches or trade-offs did you evaluate before choosing your final implementation, and how did you measure its impact?`;
    } else if (secondaryExp) {
      q1Tag = tagCv;
      q1 = isId
        ? `Terkait poin CV Anda "${secondaryExp}", bagaimana Anda memastikan kualitas, keandalan, serta ketepatan eksekusinya saat tenggat waktu ketat?`
        : `Regarding your CV highlight "${secondaryExp}", how did you ensure quality, reliability, and timely delivery under tight constraints?`;
    } else if (topSkillsText) {
      q1Tag = tagCv;
      q1 = isId
        ? `Jika Anda diminta mengoptimalkan alur kerja menggunakan ${topSkillsText}, langkah diagnostik apa yang pertama kali Anda lakukan untuk menemukan akar masalah?`
        : `If asked to troubleshoot or optimize a workflow using ${topSkillsText}, what diagnostic steps do you take first to isolate the root cause?`;
    } else {
      q1 = isId
        ? `Ceritakan situasi saat solusi awal Anda untuk peran ${cleanRole} tidak berjalan sesuai rencana. Bagaimana Anda melakukan debugging, mengevaluasi trade-off, dan memperbaikinya?`
        : `Tell me about a time your initial solution as a ${cleanRole} did not work as expected. How did you diagnose the root cause, weigh trade-offs, and fix it?`;
    }

    const q2 = isId
      ? `Bayangkan Anda menerima kebutuhan yang kurang jelas dengan tenggat ketat untuk peran ${cleanRole}. Bagaimana Anda memecah prioritas, menyelaraskan ekspektasi dengan tim, dan menjaga standar kualitas?`
      : `Suppose you receive an ambiguous requirement with a tight deadline as a ${cleanRole}. How do you scope priorities, align stakeholders, and protect execution quality?`;

    return [
      {
        index: 0,
        question: q0,
        contextTag: q0Tag,
        focusArea: isId ? 'Eksekusi Teknis' : 'Technical Execution',
      },
      {
        index: 1,
        question: q1,
        contextTag: q1Tag,
        focusArea: isId ? 'Pemecahan Masalah & Trade-off' : 'Problem Solving & Trade-offs',
      },
      {
        index: 2,
        question: q2,
        contextTag: tagTech,
        focusArea: isId ? 'Pola Pikir Sistem & Kualitas' : 'System Thinking & Quality',
      },
    ];
  }

  // HR / Behavioral Interview
  let q0;
  let q0Tag = tagBehavioral;
  if (primaryExp) {
    q0Tag = tagCv;
    q0 = isId
      ? `Dari CV Anda, terlihat pengalaman "${primaryExp}". Apa yang membuat Anda paling bangga dari peran tersebut dan bagaimana hal itu mempersiapkan Anda menjadi ${cleanRole}?`
      : `Looking at your CV highlight "${primaryExp}", what aspect of that work are you most proud of, and how has it prepared you for a ${cleanRole} role?`;
  } else if (topSkillsText) {
    q0Tag = tagCv;
    q0 = isId
      ? `Anda mencantumkan keahlian seperti ${topSkillsText} di CV Anda. Ceritakan bagaimana Anda mengembangkan keahlian tersebut dan mengapa peran ${cleanRole} menjadi langkah karier berikutnya bagi Anda.`
      : `Your CV highlights strengths in ${topSkillsText}. Tell me how you developed those strengths and why stepping into a ${cleanRole} role is the right next move for you.`;
  } else {
    q0 = isId
      ? `Ceritakan secara singkat latar belakang Anda, pencapaian yang paling relevan, dan alasan Anda tertarik melamar peran ${cleanRole}.`
      : `Walk me through your background, a highlight you are proud of, and what motivates you to pursue a ${cleanRole} role.`;
  }

  let q1;
  let q1Tag = tagBehavioral;
  if (primaryWin) {
    q1Tag = tagWin;
    q1 = isId
      ? `Di catatan Work Wins Anda terdapat pencapaian "${primaryWin}". Ceritakan situasinya, inisiatif pribadi yang Anda ambil, serta dampak nyata yang Anda hasilkan.`
      : `In your Work Wins log, you recorded "${primaryWin}". Tell me about the situation, the ownership you took, and the concrete outcome you delivered.`;
  } else if (secondaryExp) {
    q1Tag = tagCv;
    q1 = isId
      ? `Terkait pengalaman "${secondaryExp}" di CV Anda, tantangan kolaborasi atau komunikasi apa yang muncul dan bagaimana Anda menyelesaikannya?`
      : `Thinking about "${secondaryExp}" from your CV, what collaboration or communication challenge came up and how did you handle it?`;
  } else {
    q1 = isId
      ? `Ceritakan satu pencapaian kerja atau proyek yang menunjukkan rasa kepemilikan (ownership) tinggi Anda, mulai dari masalah awal hingga hasil akhirnya.`
      : `Tell me about a project or work achievement where you took strong ownership from initial challenge to final result.`;
  }

  const q2 = isId
    ? `Ceritakan saat Anda menerima masukan kritis atau menghadapi perbedaan pendapat dalam tim. Bagaimana Anda merespons dan perubahan nyata apa yang Anda terapkan setelahnya?`
    : `Tell me about a time you received tough feedback or navigated a disagreement within a team. How did you respond, and what concrete change did you make afterward?`;

  return [
    {
      index: 0,
      question: q0,
      contextTag: q0Tag,
      focusArea: isId ? 'Motivasi & Relevansi Peran' : 'Role Fit & Motivation',
    },
    {
      index: 1,
      question: q1,
      contextTag: q1Tag,
      focusArea: isId ? 'Dampak & Kepemilikan' : 'Impact & Ownership',
    },
    {
      index: 2,
      question: q2,
      contextTag: tagBehavioral,
      focusArea: isId ? 'Kolaborasi & Adaptabilitas' : 'Collaboration & Adaptability',
    },
  ];
}

function buildStartSystemInstruction(interviewType, lang) {
  const isId = lang === 'id';
  const langName = isId ? 'Bahasa Indonesia' : 'English';
  const modeDesc =
    interviewType === 'user'
      ? 'Hiring Manager / User Technical & Functional Deep-Dive interview (focus on execution depth, problem solving, architecture/workflow trade-offs, debugging, and quality)'
      : 'HR / Recruiter Behavioral interview (focus on motivation, role fit, ownership, impact stories, communication, and collaboration)';

  const allowedTags = isId
    ? '"Berdasarkan CV Anda", "Dari Work Wins Anda", "Perilaku", "Pendalaman Teknis"'
    : '"Based on your CV", "From your Work Wins", "Behavioral", "Technical Depth"';

  return `You are LeveledUp Career Copilot conducting a realistic ${modeDesc}.

LANGUAGE RULE (CRITICAL):
Write ALL questions, \`contextTag\`, and \`focusArea\` strictly in **${langName}**.

ANTI-FABRICATION / GROUNDING POLICY (CRITICAL):
1. Generate EXACTLY 3 concise, realistic interview questions (indices 0, 1, 2).
2. ONLY reference real skills, experiences, or Work Wins explicitly provided in the candidate context below.
3. NEVER invent company names, project names, tools, or numeric metrics that are not present in the provided context.
4. If no CV or Work Wins context is provided, write clean, role-appropriate questions without fabricating any past employers or projects.
5. Set \`contextTag\` to one of: ${allowedTags}. Use "${isId ? 'Dari Work Wins Anda' : 'From your Work Wins'}" ONLY when the question directly references a provided Work Win.

Return ONLY valid JSON matching:
{
  "questions": [
    { "index": 0, "question": "...", "contextTag": "...", "focusArea": "..." },
    { "index": 1, "question": "...", "contextTag": "...", "focusArea": "..." },
    { "index": 2, "question": "...", "contextTag": "...", "focusArea": "..." }
  ]
}`;
}

/**
 * Generate 3 CV- and Work-Win-grounded interview questions.
 */
async function generateInterviewQuestions(input = {}) {
  const rawType = String(input.interviewType || 'hr').trim().toLowerCase();
  const interviewType = VALID_INTERVIEW_TYPES.has(rawType) ? rawType : 'hr';

  const cvContext = input.cvContext && typeof input.cvContext === 'object' ? input.cvContext : {};
  const workWins = Array.isArray(input.workWins) ? input.workWins : [];

  const skills = Array.isArray(cvContext.skills)
    ? cvContext.skills.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const experiences = Array.isArray(cvContext.experiences)
    ? cvContext.experiences.map((e) => String(e || '').trim()).filter(Boolean)
    : [];
  const summary = typeof cvContext.summary === 'string' ? cvContext.summary.trim() : '';
  const rawText = typeof cvContext.rawText === 'string' ? cvContext.rawText.trim() : '';

  const winsText = workWins
    .map((w) => `${w.title || ''} ${w.impactMetric || ''} ${w.starBullet || ''}`.trim())
    .filter(Boolean)
    .join('\n');

  const combinedSourceText = [rawText, summary, experiences.join('\n'), winsText]
    .filter(Boolean)
    .join('\n');

  const lang = detectInterviewLanguage(input.language, combinedSourceText);

  let roleTitle =
    (typeof input.roleTitle === 'string' && input.roleTitle.trim()) ||
    (typeof cvContext.roleTitle === 'string' && cvContext.roleTitle.trim()) ||
    '';
  if (!roleTitle && combinedSourceText.length >= 15) {
    const inferred = inferJobRole(combinedSourceText);
    if (inferred && inferred !== 'General Professional') {
      roleTitle = inferred;
    }
  }
  if (!roleTitle) {
    roleTitle = lang === 'id' ? 'Profesional' : 'Professional';
  }

  const usedCvContext =
    skills.length > 0 ||
    experiences.length > 0 ||
    summary.length > 0 ||
    rawText.length > 0 ||
    workWins.length > 0;

  const fallbackQuestions = buildFallbackQuestions({
    interviewType,
    roleTitle,
    cvContext: { ...cvContext, skills, experiences, summary, rawText },
    workWins,
    lang,
  });

  const aiClient = input._aiClient || (isAiAvailable() ? ai : null);
  if (!aiClient) {
    return {
      roleTitle,
      interviewType,
      language: lang,
      questions: fallbackQuestions,
      usedCvContext,
      engine: 'rule-based',
    };
  }

  try {
    const winLines = workWins
      .slice(0, 5)
      .map((w, i) => `${i + 1}. ${w.title}${w.starBullet ? ` — ${cleanSnippet(w.starBullet, 140)}` : ''}`)
      .join('\n');

    const prompt = `Target Role: ${roleTitle}
Interview Mode: ${interviewType.toUpperCase()}
Output Language: ${lang === 'id' ? 'Bahasa Indonesia' : 'English'}

=== CANDIDATE CV CONTEXT ===
Skills: ${skills.length > 0 ? skills.slice(0, 15).join(', ') : '(None provided)'}
Summary: ${summary ? summary.slice(0, 600) : '(None provided)'}
Experience / Project Highlights:
${experiences.length > 0 ? experiences.slice(0, 6).map((e, i) => `${i + 1}. ${cleanSnippet(e, 180)}`).join('\n') : '(None provided)'}
=== END CV CONTEXT ===

=== RECENT WORK WINS ===
${winLines || '(None provided)'}
=== END WORK WINS ===`;

    const { parsed } = await generateJsonWithGemini({
      aiClient,
      contents: prompt,
      systemInstruction: buildStartSystemInstruction(interviewType, lang),
      models: getModelChain(input.models),
      timeoutMs: input.timeoutMs,
      temperature: INTERVIEW_START_TEMPERATURE,
      topP: INTERVIEW_START_TOP_P,
    });

    const rawList = Array.isArray(parsed?.questions) ? parsed.questions : [];
    const questions = [0, 1, 2].map((idx) => {
      const candidate = rawList[idx];
      const fb = fallbackQuestions[idx];
      if (!candidate || typeof candidate !== 'object') {
        return fb;
      }

      const rawQ = typeof candidate.question === 'string' ? candidate.question.trim() : '';
      const cleanQ = sanitizeFabricatedMetrics(rawQ, combinedSourceText, lang);
      if (!cleanQ || cleanQ.length < 15) {
        return fb;
      }

      const rawFocus = typeof candidate.focusArea === 'string' ? candidate.focusArea.trim() : '';
      const focusArea =
        rawFocus.length >= 3 && rawFocus.length <= 50 ? rawFocus : fb.focusArea;

      return {
        index: idx,
        question: cleanQ,
        contextTag: normalizeContextTag(candidate.contextTag, fb.contextTag),
        focusArea,
      };
    });

    return {
      roleTitle,
      interviewType,
      language: lang,
      questions,
      usedCvContext,
      engine: 'gemini',
    };
  } catch (err) {
    console.warn(
      `[AI Interview Start Warning] Gemini failed (${err.message}). Using deterministic bilingual fallback.`
    );
    return {
      roleTitle,
      interviewType,
      language: lang,
      questions: fallbackQuestions,
      usedCvContext,
      engine: 'rule-based',
    };
  }
}

/**
 * Deterministic 0..100 score aligned directly with STAR breakdown coverage + answer specificity.
 */
function calculateInterviewScore(starBreakdown, userAnswer) {
  const cleanAnswer = String(userAnswer || '').trim();
  const words = cleanAnswer ? cleanAnswer.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;

  let score = 15; // baseline floor for submitting a valid attempt
  if (starBreakdown.situation) score += 16;
  if (starBreakdown.task) score += 15;
  if (starBreakdown.action) score += 22;
  if (starBreakdown.result) score += 18;

  // Specificity & depth bonus (up to +14)
  if (wordCount >= 18) score += 4;
  if (wordCount >= 35) score += 3;
  if (wordCount >= 55) score += 2;
  if (hasQuantifiedMetric(cleanAnswer)) score += 5;

  // Cap shallow answers so brief generic statements cannot score high
  if (wordCount < 10) {
    score = Math.min(score, 52);
  } else if (wordCount < 16) {
    score = Math.min(score, 68);
  }

  return Math.max(15, Math.min(100, Math.round(score)));
}

/**
 * Sanitize sampleRewrite to strictly enforce Zero-Hallucination / Anti-Fabrication:
 * - Strips any numbers not present in userAnswer -> replaced with [X]%, [number]/[jumlah], [amount]/[nominal].
 * - If userAnswer contains no quantified metric and sampleRewrite has no [placeholder],
 *   appends an explicit bilingual bracketed placeholder clause.
 */
function sanitizeSampleRewrite(rawRewrite, userAnswer, lang = 'en') {
  const isId = lang === 'id';
  let out = sanitizeFabricatedMetrics(String(rawRewrite || '').trim(), userAnswer, lang);
  if (!out) return '';

  const userHasMetric = hasQuantifiedMetric(userAnswer);
  if (!userHasMetric && !hasBracketPlaceholder(out)) {
    out =
      out.replace(/[.。]+$/, '') +
      (isId
        ? ', sehingga meningkatkan [metrik target] sebesar [X]% pada [jumlah] inisiatif.'
        : ', resulting in a [X]% improvement across [target metric] for [number] deliverables.');
  }

  return out;
}

/**
 * Deterministic bilingual STAR evaluator used both as fallback and as guardrail baseline.
 */
function computeDeterministicStarEvaluation(userAnswer, question = '', lang = 'en') {
  const isId = lang === 'id';
  const cleanAnswer = String(userAnswer || '').trim();
  const words = cleanAnswer ? cleanAnswer.split(/\s+/).filter(Boolean) : [];
  const hasMetric = hasQuantifiedMetric(cleanAnswer);

  const situation =
    STAR_PATTERNS.situation.some((rx) => rx.test(cleanAnswer)) || words.length >= 22;
  const task = STAR_PATTERNS.task.some((rx) => rx.test(cleanAnswer));
  const action =
    STAR_PATTERNS.action.some((rx) => rx.test(cleanAnswer)) ||
    /\b(?:i|saya)\s+[a-z]{4,}/i.test(cleanAnswer);
  const result = hasMetric || STAR_PATTERNS.result.some((rx) => rx.test(cleanAnswer));

  const starBreakdown = {
    situation: Boolean(situation),
    task: Boolean(task),
    action: Boolean(action),
    result: Boolean(result),
  };

  const score = calculateInterviewScore(starBreakdown, cleanAnswer);

  let strength;
  if (starBreakdown.action && starBreakdown.result) {
    strength = isId
      ? 'Jawaban Anda sudah menyoroti langkah nyata sekaligus hasil yang dicapai dengan alur yang jelas.'
      : 'Your answer clearly highlights concrete actions taken alongside a tangible outcome.';
  } else if (starBreakdown.action) {
    strength = isId
      ? 'Anda menjelaskan tindakan spesifik yang dilakukan secara langsung dan relevan dengan pertanyaan.'
      : 'You clearly articulated the concrete steps you took to address the prompt.';
  } else if (starBreakdown.situation) {
    strength = isId
      ? 'Anda memberikan konteks situasi yang baik sebagai pembuka cerita wawancara.'
      : 'You set clear background context to frame your response.';
  } else {
    strength = isId
      ? 'Anda memberikan respons langsung terhadap pertanyaan sebagai fondasi awal cerita STAR.'
      : 'You addressed the core prompt directly as a solid starting point for a STAR response.';
  }

  let improvement;
  if (!starBreakdown.result || !hasMetric) {
    improvement = isId
      ? 'Tambahkan bagian Result yang lebih tegas beserta metrik terukur (seperti persentase atau jumlah output) agar dampak Anda langsung terasa.'
      : 'Strengthen your Result section with a clear measurable outcome (such as a percentage gain or scope count) to prove impact.';
  } else if (!starBreakdown.task) {
    improvement = isId
      ? 'Perjelas tanggung jawab spesifik (Task) dan target pribadi Anda sebelum menjelaskan langkah eksekusinya.'
      : 'Clarify your specific responsibility (Task) and personal goal before walking through the actions you took.';
  } else if (!starBreakdown.situation) {
    improvement = isId
      ? 'Tambahkan satu kalimat konteks awal (Situation) agar pewawancara langsung memahami skala tantangannya.'
      : 'Open with one concise Situation sentence so the interviewer immediately grasps the stakes and context.';
  } else {
    improvement = isId
      ? 'Pertajam alur STAR Anda agar lebih ringkas dan tekankan peran unik Anda dalam keputusan utamanya.'
      : 'Tighten your phrasing to keep the STAR arc crisp and spotlight your individual decision-making.';
  }

  const trimmedCore = cleanSnippet(cleanAnswer, 180).replace(/[.!?…]+$/, '');
  let sampleRewrite;
  if (isId) {
    sampleRewrite = hasMetric
      ? `Saat menghadapi tantangan terkait hal tersebut, tugas utama saya adalah memastikan solusi berjalan tepat waktu. Saya mengambil langkah konkret: ${trimmedCore}. Hasilnya menunjukkan dampak nyata sesuai metrik yang Anda sebutkan sekaligus meningkatkan keandalan kerja tim.`
      : `Saat menghadapi kendala pada proyek tersebut (Situation), tanggung jawab saya adalah menyusun solusi yang terukur (Task). Saya mengeksekusi langkah ini secara langsung: ${trimmedCore} (Action). Hasilnya, kinerja [metrik target] meningkat sebesar [X]% dan membantu [jumlah] pemangku kepentingan (Result).`;
  } else {
    sampleRewrite = hasMetric
      ? `When addressing this challenge, my goal was to deliver a dependable solution on schedule. I executed directly by focusing on this work: ${trimmedCore}. This delivered the measurable outcome you noted and strengthened team execution.`
      : `When facing this challenge on the project (Situation), my responsibility was to deliver a reliable fix (Task). I acted directly: ${trimmedCore} (Action). As a result, we improved [target metric] by [X]% across [number] deliverables (Result).`;
  }

  sampleRewrite = sanitizeSampleRewrite(sampleRewrite, cleanAnswer, lang);

  return {
    score,
    starBreakdown,
    strength,
    improvement,
    sampleRewrite,
    language: lang,
  };
}

function buildEvaluateSystemInstruction(interviewType, lang) {
  const isId = lang === 'id';
  const langName = isId ? 'Bahasa Indonesia' : 'English';

  return `You are LeveledUp Career Copilot evaluating a candidate's ${interviewType.toUpperCase()} mock interview answer using the STAR framework (Situation, Task, Action, Result).

LANGUAGE RULE (CRITICAL):
Write \`strength\`, \`improvement\`, and \`sampleRewrite\` strictly in **${langName}**.

ANTI-FABRICATION / ZERO-HALLUCINATION POLICY (CRITICAL):
1. NEVER invent or fabricate any numbers, percentages, currency figures, or user/project counts in \`sampleRewrite\` that do NOT explicitly appear in the candidate's answer.
2. If the candidate's answer lacks quantified metrics, you MUST insert explicit square-bracket placeholders such as ${isId ? '[X]%, [jumlah], atau [metrik target]' : '[X]%, [number], or [target metric]'} in \`sampleRewrite\`.
3. \`strength\` MUST be EXACTLY 1 concise sentence.
4. \`improvement\` MUST be EXACTLY 1 concise sentence.
5. \`starBreakdown\` MUST contain 4 booleans: \`situation\`, \`task\`, \`action\`, \`result\`.

Return ONLY valid JSON matching:
{
  "starBreakdown": {
    "situation": true,
    "task": true,
    "action": true,
    "result": false
  },
  "strength": "Exactly 1 concise sentence in ${langName}.",
  "improvement": "Exactly 1 concise sentence in ${langName}.",
  "sampleRewrite": "Stronger STAR example in ${langName} preserving candidate facts and using [X]% or ${isId ? '[jumlah]' : '[number]'} placeholders when metrics are missing."
}`;
}

/**
 * Evaluate a single interview answer with STAR breakdown, aligned score, and anti-fabrication sampleRewrite.
 */
async function evaluateInterviewAnswer(input = {}) {
  const question = String(input.question || '').trim();
  const userAnswer = String(input.userAnswer || '').trim();
  const roleTitle = String(input.roleTitle || '').trim();
  const rawType = String(input.interviewType || 'hr').trim().toLowerCase();
  const interviewType = VALID_INTERVIEW_TYPES.has(rawType) ? rawType : 'hr';

  const lang = detectInterviewLanguage(input.language, `${userAnswer}\n${question}`);
  const fallback = computeDeterministicStarEvaluation(userAnswer, question, lang);

  const aiClient = input._aiClient || (isAiAvailable() ? ai : null);
  if (!aiClient) {
    return {
      ...fallback,
      engine: 'rule-based',
    };
  }

  try {
    const prompt = `Target Role: ${roleTitle || (lang === 'id' ? 'Profesional' : 'Professional')}
Interview Mode: ${interviewType.toUpperCase()}
Evaluation Language: ${lang === 'id' ? 'Bahasa Indonesia' : 'English'}

=== INTERVIEW QUESTION ===
${question.slice(0, 1000)}
=== END QUESTION ===

=== CANDIDATE ANSWER ===
${userAnswer.slice(0, 3000)}
=== END ANSWER ===`;

    const { parsed } = await generateJsonWithGemini({
      aiClient,
      contents: prompt,
      systemInstruction: buildEvaluateSystemInstruction(interviewType, lang),
      models: getModelChain(input.models),
      timeoutMs: input.timeoutMs,
      temperature: INTERVIEW_EVAL_TEMPERATURE,
      topP: INTERVIEW_EVAL_TOP_P,
    });

    const rawStar = parsed && typeof parsed.starBreakdown === 'object' && parsed.starBreakdown !== null
      ? parsed.starBreakdown
      : {};

    const starBreakdown = {
      situation:
        typeof rawStar.situation === 'boolean'
          ? rawStar.situation
          : fallback.starBreakdown.situation,
      task:
        typeof rawStar.task === 'boolean' ? rawStar.task : fallback.starBreakdown.task,
      action:
        typeof rawStar.action === 'boolean' ? rawStar.action : fallback.starBreakdown.action,
      result:
        typeof rawStar.result === 'boolean' ? rawStar.result : fallback.starBreakdown.result,
    };

    // Deterministic score aligned directly with STAR coverage + answer specificity
    const score = calculateInterviewScore(starBreakdown, userAnswer);

    const rawStrength = typeof parsed?.strength === 'string' ? parsed.strength.trim() : '';
    const strength = rawStrength.length >= 8
      ? getFirstSentence(sanitizeFabricatedMetrics(rawStrength, userAnswer, lang))
      : fallback.strength;

    const rawImprovement = typeof parsed?.improvement === 'string' ? parsed.improvement.trim() : '';
    const improvement = rawImprovement.length >= 8
      ? getFirstSentence(sanitizeFabricatedMetrics(rawImprovement, userAnswer, lang))
      : fallback.improvement;

    const rawRewrite = typeof parsed?.sampleRewrite === 'string' ? parsed.sampleRewrite.trim() : '';
    const sampleRewrite =
      rawRewrite.length >= 20
        ? sanitizeSampleRewrite(rawRewrite, userAnswer, lang)
        : fallback.sampleRewrite;

    return {
      score,
      starBreakdown,
      strength,
      improvement,
      sampleRewrite,
      language: lang,
      engine: 'gemini',
    };
  } catch (err) {
    console.warn(
      `[AI Interview Evaluate Warning] Gemini failed (${err.message}). Using deterministic bilingual STAR fallback.`
    );
    return {
      ...fallback,
      engine: 'rule-based',
    };
  }
}

module.exports = {
  generateInterviewQuestions,
  evaluateInterviewAnswer,
  detectInterviewLanguage,
  computeDeterministicStarEvaluation,
  calculateInterviewScore,
  sanitizeSampleRewrite,
  buildFallbackQuestions,
  VALID_INTERVIEW_TYPES,
  INTERVIEW_START_TEMPERATURE,
  INTERVIEW_START_TOP_P,
  INTERVIEW_EVAL_TEMPERATURE,
  INTERVIEW_EVAL_TOP_P,
};
