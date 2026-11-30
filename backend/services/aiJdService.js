/**
 * AI Job Description Matcher & Tailoring Service for LeveledUp
 * - Detects JD language ('id' | 'en') and aligns tailoringTips & outreachNote.
 * - Computes deterministic 0..100 matchScore from JD vs CV keyword overlap (never trusts raw LLM score).
 * - Uses Gemini 2.5 Flash (temperature=0, topP=0.1) with deterministic bilingual rule-based fallback.
 * - Strictly enforces Zero-Hallucination / Anti-Fabrication bracketed placeholders ([X]%, [number]/[jumlah]).
 */

const { ai, isAiAvailable } = require('../config/ai');
const { ROLE_KEYWORDS, inferJobRole } = require('./ruleBasedService');
const { detectTextLanguage, normalizeLanguage } = require('./bilingualValidation');
const {
  generateJsonWithGemini,
  hasQuantifiedMetric,
  hasBracketPlaceholder,
  sanitizeFabricatedMetrics,
} = require('./aiGuardrails');

const JD_TEMPERATURE = 0;
const JD_TOP_P = 0.1;
const JD_DEFAULT_MODELS = ['gemini-2.5-flash', 'gemini-3-flash-preview'];

const CORE_SLOT_WEIGHT = 1.0;
const NICE_TO_HAVE_SLOT_WEIGHT = 0.25;
const MAX_MISSING_KEYWORDS = 6;

/**
 * Supplemental technical & cross-industry keywords beyond ROLE_KEYWORDS
 * so diverse job descriptions match accurately without requiring Gemini.
 */
const SUPPLEMENTAL_JD_KEYWORDS = [
  // Backend, Languages & Frameworks
  'Java', 'Go', 'Rust', 'C++', 'C#', '.NET', 'PHP', 'Laravel', 'Ruby', 'Kotlin', 'Swift',
  'Next.js', 'Vue.js', 'Angular', 'Svelte', 'Django', 'FastAPI', 'Flask', 'Spring Boot', 'NestJS',
  'GraphQL', 'gRPC',
  // Cloud, DevOps & Data Stores
  'AWS', 'GCP', 'Azure', 'Alibaba Cloud', 'Kubernetes', 'Terraform', 'Linux', 'Nginx',
  'MongoDB', 'Elasticsearch', 'Snowflake', 'Redshift', 'ClickHouse', 'SQL Server', 'MariaDB', 'SQLite',
  'Kafka', 'RabbitMQ', 'GitHub Actions', 'GitLab CI', 'Jenkins', 'CircleCI',
  'Prometheus', 'Grafana', 'Caching', 'WebSocket', 'OAuth', 'JWT', 'Docker', 'Redis',
  // Mobile & QA
  'Riverpod', 'Bloc', 'React Native', 'Jetpack Compose', 'SwiftUI', 'Playwright', 'Cypress',
  'Jest', 'Selenium', 'Automated Testing', 'API Testing',
  // Data, AI & Analytics
  'Machine Learning', 'Deep Learning', 'PyTorch', 'TensorFlow', 'Pandas', 'Airflow', 'Spark',
  'BigQuery', 'Looker Studio', 'Looker', 'Metabase', 'Superset', 'dbt',
  'Data Pipeline', 'Data Warehouse', 'NLP', 'LLM',
  // Product, Design, Business, Marketing, Finance & Operations
  'Sketch', 'Adobe XD', 'Jira', 'Trello', 'Asana', 'ClickUp', 'Confluence', 'Notion',
  'Salesforce', 'HubSpot', 'CRM', 'ERP', 'OKR', 'Kanban',
  'Project Management', 'Risk Management', 'Compliance', 'Negotiation', 'B2B Sales',
  'Account Management', 'Customer Success', 'Google Ads', 'TikTok Ads', 'Design Thinking',
  'Financial Analysis', 'Taxation', 'Payroll', 'Supply Chain', 'Stakeholder Communication',
];

/**
 * Custom regex patterns for ambiguous / punctuated keywords so substring collisions
 * (e.g., "Go" inside "Google", "SQL" inside "MySQL", "Looker" inside "Looker Studio",
 * "C#" / ".NET") are handled accurately.
 */
const KEYWORD_MATCH_OVERRIDES = {
  'node.js': /\bnode(?:\.?js)?\b/i,
  'next.js': /\bnext(?:\.?js)\b/i,
  'vue.js': /\bvue(?:\.?js)?\b/i,
  'rest api': /\brest(?:ful)?\s*apis?\b/i,
  'ci/cd': /\bci\s*\/\s*cd\b|\bcicd\b/i,
  'agile/scrum': /\b(?:agile|scrum)\b/i,
  'postgresql': /\bpostgres(?:ql)?\b/i,
  'sql server': /\b(?:ms\s*)?sql\s*server\b|\bmssql\b/i,
  'kubernetes': /\b(?:kubernetes|k8s)\b/i,
  'tailwindcss': /\btailwind(?:\s*css)?\b/i,
  'html5': /\bhtml5?\b/i,
  'css3': /\bcss3?\b/i,
  'looker studio': /\blooker\s+studio\b|\bgoogle\s+data\s+studio\b/i,
  'looker': /\blooker(?!\s+studio)\b/i,
  'gcp': /\b(?:gcp|google\s+cloud(?:\s+platform)?)\b/i,
  'aws': /\b(?:aws|amazon\s+web\s+services)\b/i,
  'azure': /\b(?:azure|microsoft\s+azure)\b/i,
  'go': /\b(?:golang|go\s+lang(?:uage)?)\b|(?:^|[\s,;/()])go(?=[,;/)\s]+(?:and|or|with|backend|developer|engineer|microservices|services)|\s*[,;/])(?=$|[\s,;/().])/i,
  'c++': /(?:^|[\s,;/()])c\+\+(?=$|[\s,;/().])/i,
  'c#': /(?:^|[\s,;/()])c#(?=$|[\s,;/().])/i,
  '.net': /(?:^|[\s,;/()])\.net(?=$|[\s,;/().])/i,
  'sap / accurate': /\b(?:sap|accurate)\b/i,
  'excel pivot / vlookup': /\b(?:pivot\s*table|pivot|vlookup|ms\s*excel|microsoft\s*excel)\b/i,
  'mobile ui/ux': /\b(?:mobile\s*ui\s*\/\s*ux|ui\s*\/\s*ux|mobile\s*ui)\b/i,
  'sql': /(?<![a-z])sql(?![a-z])/i,
};

/**
 * Equivalent tool families for OR-group resolution.
 * When a JD mentions multiple tools from the same family (e.g., "Power BI, Tableau, or Looker Studio",
 * "PostgreSQL / BigQuery", "GCP or AWS", "React or Vue"), they collapse into ONE requirement slot:
 * satisfying any single member satisfies the entire slot with zero penalty for unchosen siblings.
 */
const TOOL_FAMILIES = [
  {
    id: 'bi_tool',
    label: 'BI Tool',
    members: new Set(['power bi', 'tableau', 'looker studio', 'looker', 'metabase', 'superset']),
  },
  {
    id: 'sql_db',
    label: 'SQL Database',
    members: new Set([
      'postgresql', 'mysql', 'bigquery', 'snowflake', 'redshift',
      'sql server', 'mariadb', 'sqlite', 'clickhouse',
    ]),
  },
  {
    id: 'cloud_provider',
    label: 'Cloud Platform',
    members: new Set(['aws', 'gcp', 'azure', 'alibaba cloud']),
  },
  {
    id: 'frontend_framework',
    label: 'Frontend Framework',
    members: new Set(['react', 'vue.js', 'angular', 'svelte', 'next.js']),
  },
  {
    id: 'backend_framework',
    label: 'Backend Framework',
    members: new Set(['express', 'nestjs', 'django', 'fastapi', 'flask', 'spring boot', 'laravel']),
  },
  {
    id: 'design_tool',
    label: 'Design Tool',
    members: new Set(['figma', 'sketch', 'adobe xd']),
  },
  {
    id: 'ci_tool',
    label: 'CI/CD Tool',
    members: new Set(['github actions', 'gitlab ci', 'jenkins', 'circleci']),
  },
  {
    id: 'pm_tool',
    label: 'PM Tool',
    members: new Set(['jira', 'trello', 'asana', 'clickup']),
  },
  {
    id: 'message_broker',
    label: 'Message Queue',
    members: new Set(['kafka', 'rabbitmq']),
  },
  {
    id: 'e2e_testing',
    label: 'E2E Testing',
    members: new Set(['playwright', 'cypress', 'selenium']),
  },
];

const NICE_TO_HAVE_SECTION_HEADER_RX =
  /^\s*(?:[#*\-•]+\s*)?(?:nice[\s-]+to[\s-]+have|good[\s-]+to[\s-]+have|preferred(?:\s+(?:qualifications?|skills?|experience))?|bonus(?:\s+(?:skills?|points?|qualifications?))?|optional(?:\s+skills?)?|plus(?:\s+points?)?|pluses?|nilai\s+tambah|menjadi\s+nilai\s+tambah|keahlian\s+tambahan|kualifikasi\s+tambahan|diutamakan|opsional)\s*[:：\-]?\s*$/i;

const CORE_SECTION_HEADER_RX =
  /^\s*(?:[#*\-•]+\s*)?(?:requirements?|qualifications?|required(?:\s+skills?)?|must[\s-]+have|responsibilities|what\s+you(?:'ll|\s+will)\s+(?:do|bring)|key\s+skills|persyaratan|kualifikasi|tanggung\s+jawab|deskripsi\s+pekerjaan|tentang\s+peran)\s*[:：\-]?\s*$/i;

const NICE_TO_HAVE_INLINE_RX =
  /\b(?:is\s+a\s+(?:big\s+|huge\s+|strong\s+)?plus|as\s+a\s+plus|would\s+be\s+a\s+plus|a\s+plus\b|nice[\s-]+to[\s-]+have|good[\s-]+to[\s-]+have|bonus\s+points?|preferred|preferable|familiarity\s+with|exposure\s+to|optional|an\s+advantage|advantageous|nilai\s+tambah|menjadi\s+nilai\s+tambah|nilai\s+plus|diutamakan|lebih\s+disukai|opsional|familiar\s+dengan)\b/i;

const EXPLICIT_OR_CONNECTOR_RX =
  /\b(?:or|atau)\b|\s*\/\s*|\b(?:such\s+as|e\.g\.|seperti)\b/i;

const ID_JD_EXTRA_SIGNALS = [
  /\bkami\s+mencari\b/i,
  /\bdibutuhkan\b/i,
  /\bdicari\b/i,
  /\bkualifikasi\b/i,
  /\bpersyaratan\b/i,
  /\btanggung\s+jawab\b/i,
  /\bmenguasai\b/i,
  /\bberpengalaman\b/i,
  /\bdiutamakan\b/i,
  /\blowongan\b/i,
  /\bmelamar\b/i,
  /\bposisi\b/i,
  /\bmembangun\b/i,
  /\bminimal\s+\d+\s+tahun\b/i,
];

const GENERIC_JD_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'you', 'your', 'our', 'are', 'will', 'have', 'has', 'this', 'that',
  'from', 'into', 'about', 'work', 'working', 'team', 'role', 'position', 'company', 'candidate',
  'experience', 'years', 'year', 'strong', 'skills', 'skill', 'ability', 'good', 'great', 'must',
  'should', 'preferred', 'required', 'requirements', 'qualifications', 'responsibilities', 'job',
  'description', 'looking', 'seeking', 'join', 'build', 'develop', 'manage', 'support', 'ensure',
  'using', 'across', 'within', 'including', 'knowledge', 'understanding', 'familiarity', 'plus',
  'bonus', 'degree', 'bachelor', 'computer', 'science', 'related', 'field', 'full', 'time',
  'remote', 'hybrid', 'onsite', 'jakarta', 'indonesia', 'singapore', 'salary', 'benefits',
  'kami', 'mencari', 'untuk', 'dengan', 'yang', 'dalam', 'pada', 'akan', 'atau', 'dan', 'dari',
  'sebagai', 'posisi', 'kualifikasi', 'persyaratan', 'tanggung', 'jawab', 'pengalaman', 'tahun',
  'minimal', 'mampu', 'bekerja', 'tim', 'perusahaan', 'kandidat', 'diutamakan', 'menguasai',
  'memiliki', 'kemampuan', 'keahlian', 'baik', 'secara', 'mandiri', 'dibutuhkan', 'lowongan',
]);

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build unified deduplicated keyword catalog combining ROLE_KEYWORDS + SUPPLEMENTAL_JD_KEYWORDS.
 */
function buildKeywordCatalog() {
  const seen = new Set();
  const catalog = [];

  for (const list of Object.values(ROLE_KEYWORDS)) {
    for (const kw of list) {
      const key = kw.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        catalog.push(kw);
      }
    }
  }

  for (const kw of SUPPLEMENTAL_JD_KEYWORDS) {
    const key = kw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      catalog.push(kw);
    }
  }

  return catalog;
}

const KEYWORD_CATALOG = buildKeywordCatalog();

/**
 * Detect JD language ('id' or 'en'), using bilingualValidation.detectTextLanguage
 * with extra Indonesian job-posting vocabulary awareness.
 */
function detectJdLanguage(jdText, explicitLanguage) {
  if (typeof explicitLanguage === 'string' && explicitLanguage.trim() && explicitLanguage.trim().toLowerCase() !== 'auto') {
    return normalizeLanguage(explicitLanguage, jdText);
  }
  const baseDetected = detectTextLanguage(jdText);
  if (baseDetected === 'id') return 'id';

  const text = typeof jdText === 'string' ? jdText : '';
  let idJdHits = 0;
  for (const rx of ID_JD_EXTRA_SIGNALS) {
    if (rx.test(text)) idJdHits += 1;
  }
  if (idJdHits >= 2) return 'id';

  return baseDetected;
}

/**
 * Build a regex for finding all occurrences of a keyword in text (global + case-insensitive).
 */
function buildKeywordRegex(keyword, global = false) {
  const lowerKw = String(keyword || '').toLowerCase().trim();
  const override = KEYWORD_MATCH_OVERRIDES[lowerKw];
  if (override) {
    const flags = global ? 'gi' : 'i';
    return new RegExp(override.source, flags);
  }
  return new RegExp(`(?<![a-z0-9])${escapeRegex(keyword)}(?![a-z0-9])`, global ? 'gi' : 'i');
}

/**
 * Determine whether a keyword/skill appears in text with clean boundary matching.
 */
function termMatchesText(keyword, text) {
  if (!keyword || !text) return false;
  return buildKeywordRegex(keyword, false).test(text);
}

/**
 * Look up the equivalent tool family for a keyword (if any).
 */
function findToolFamily(keyword) {
  const lower = String(keyword || '').toLowerCase().trim();
  for (const family of TOOL_FAMILIES) {
    if (family.members.has(lower)) {
      return family;
    }
  }
  return null;
}

/**
 * Extract domain/technical keywords from JD text + roleTitle deterministically.
 * Combines ROLE_KEYWORDS + SUPPLEMENTAL_JD_KEYWORDS + bespoke capitalized/acronym JD terms.
 */
function extractJdKeywords(jdText, roleTitle = '') {
  const combinedJd = `${roleTitle || ''}\n${jdText || ''}`;
  const found = [];
  const seen = new Set();

  const addKeyword = (kw) => {
    const clean = String(kw || '').trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    found.push(clean);
  };

  // 1. Catalog match against ROLE_KEYWORDS + SUPPLEMENTAL_JD_KEYWORDS
  for (const kw of KEYWORD_CATALOG) {
    if (termMatchesText(kw, combinedJd)) {
      addKeyword(kw);
    }
  }

  // 2. If JD uses bespoke tools/acronyms not in catalog (e.g., Stripe, Midtrans, Prisma, Datadog)
  if (found.length < 10) {
    const rawTokens = combinedJd.match(/\b(?:[A-Z]{2,6}|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z0-9]+\.(?:js|ts|py|io|NET))\b/g) || [];
    for (const token of rawTokens) {
      const lower = token.toLowerCase();
      if (GENERIC_JD_STOPWORDS.has(lower)) continue;
      if (token.length < 2 || token.length > 24) continue;
      if (/^(PT|CV|TBK|HR|HRD|S1|S2|D3|IPK|GPA|IDR|USD|WFO|WFH|WFA|DOMISILI|JAKARTA|BI|IT|UI|UX)$/i.test(token)) continue;
      const alreadyInsideCatalogHit = found.some((existing) =>
        new RegExp(`(?<![a-z0-9])${escapeRegex(token)}(?![a-z0-9])`, 'i').test(existing)
      );
      if (alreadyInsideCatalogHit) continue;
      addKeyword(token);
      if (found.length >= 16) break;
    }
  }

  // 3. Fallback to inferred role's canonical ROLE_KEYWORDS if JD had very few explicit terms
  if (found.length < 3) {
    const inferredRole = inferJobRole(combinedJd);
    const roleTerms = ROLE_KEYWORDS[inferredRole] || ROLE_KEYWORDS['Software Engineer'];
    for (const kw of roleTerms) {
      addKeyword(kw);
      if (found.length >= 8) break;
    }
  }

  return found.slice(0, 20);
}

/**
 * Split JD text into clauses tagged with whether they sit inside a nice-to-have
 * / optional section or contain inline optional phrasing (EN & ID).
 */
function parseJdClauses(jdText = '') {
  const lines = String(jdText || '').split(/\r?\n/);
  const clauses = [];
  let inNiceToHaveSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (NICE_TO_HAVE_SECTION_HEADER_RX.test(line)) {
      inNiceToHaveSection = true;
      continue;
    }
    if (CORE_SECTION_HEADER_RX.test(line)) {
      inNiceToHaveSection = false;
      continue;
    }

    // Split multi-sentence lines cleanly while preserving dotted names like Node.js / e.g.
    const sentences = splitSentences(line);
    const segments = sentences.length > 0 ? sentences : [line];

    for (const seg of segments) {
      const subParts = seg.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
      for (const part of subParts) {
        const isOptional = inNiceToHaveSection || NICE_TO_HAVE_INLINE_RX.test(part);
        clauses.push({ text: part, isOptional });
      }
    }
  }

  return clauses;
}

/**
 * Determine priority ('core' | 'nice_to_have') for a keyword based on its JD context.
 * A keyword is marked 'nice_to_have' only when every occurrence in the JD sits inside
 * an optional / bonus section or sentence (and never appears in a core requirement).
 */
function detectKeywordPriority(keyword, clauses, roleTitle = '') {
  if (roleTitle && termMatchesText(keyword, roleTitle)) {
    return 'core';
  }
  let sawCore = false;
  let sawOptional = false;
  for (const clause of clauses) {
    if (!termMatchesText(keyword, clause.text)) continue;
    if (clause.isOptional) {
      sawOptional = true;
    } else {
      sawCore = true;
    }
  }
  if (sawOptional && !sawCore) {
    return 'nice_to_have';
  }
  return 'core';
}

/**
 * Find explicit OR / slash / comma-OR alternative chains in a single JD clause.
 * Returns pairs of indices into `keywords` that should be grouped into one OR-slot.
 */
function findExplicitOrPairsInClause(clauseText, keywords) {
  if (!clauseText || !EXPLICIT_OR_CONNECTOR_RX.test(clauseText)) return [];

  // Locate each keyword occurrence in the clause
  const matches = [];
  for (let idx = 0; idx < keywords.length; idx++) {
    const rx = buildKeywordRegex(keywords[idx], true);
    let m;
    while ((m = rx.exec(clauseText)) !== null) {
      matches.push({ idx, start: m.index, end: m.index + m[0].length });
      if (m[0].length === 0) rx.lastIndex += 1;
    }
  }

  if (matches.length < 2) return [];
  matches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));

  // Filter overlapping spans (keep longest match at each offset)
  const nonOverlapping = [];
  for (const item of matches) {
    const prev = nonOverlapping[nonOverlapping.length - 1];
    if (prev && item.start < prev.end) continue;
    nonOverlapping.push(item);
  }

  const pairs = [];
  let commaChain = [];

  const isDirectOrBetween = (text) =>
    /^\s*(?:\/|\bor\b|\batau\b|,?\s+(?:or|atau))\s*$/i.test(text);
  const isCommaBetween = (text) => /^\s*,\s*$/.test(text);

  for (let i = 0; i < nonOverlapping.length - 1; i++) {
    const curr = nonOverlapping[i];
    const next = nonOverlapping[i + 1];
    const between = clauseText.slice(curr.end, next.start);

    if (isCommaBetween(between)) {
      if (commaChain.length === 0) commaChain.push(curr.idx);
      commaChain.push(next.idx);
    } else if (isDirectOrBetween(between)) {
      if (commaChain.length > 0) {
        const anchorFam =
          findToolFamily(keywords[next.idx]) || findToolFamily(keywords[curr.idx]);
        // Only pull preceding comma-separated items if they share the anchor tool family
        // (prevents "SQL, Python, Power BI, Tableau, or Looker Studio" from merging SQL/Python into BI Tool)
        const trailingOrGroup = [curr.idx, next.idx];
        if (anchorFam) {
          for (let c = commaChain.length - 2; c >= 0; c--) {
            const memberFam = findToolFamily(keywords[commaChain[c]]);
            if (memberFam && memberFam.id === anchorFam.id) {
              trailingOrGroup.unshift(commaChain[c]);
            } else {
              break;
            }
          }
        } else {
          // Non-family OR list (e.g. "Stripe, Midtrans, or Xendit"): include only items without a conflicting family
          for (let c = commaChain.length - 2; c >= 0; c--) {
            if (!findToolFamily(keywords[commaChain[c]])) {
              trailingOrGroup.unshift(commaChain[c]);
            } else {
              break;
            }
          }
        }
        for (let t = 0; t < trailingOrGroup.length - 1; t++) {
          pairs.push([trailingOrGroup[t], trailingOrGroup[t + 1]]);
        }
        commaChain = [];
      } else {
        pairs.push([curr.idx, next.idx]);
      }
    } else {
      commaChain = [];
    }
  }

  return pairs;
}

/**
 * Group extracted JD keywords into requirement slots (`{ label, alternatives, priority }`)
 * using both equivalent tool families and explicit OR/slash syntax detection.
 */
function extractRequirementSlots(jdText, roleTitle = '') {
  const keywords = extractJdKeywords(jdText, roleTitle);
  if (keywords.length === 0) return [];

  const clauses = parseJdClauses(jdText);
  const priorities = keywords.map((kw) => detectKeywordPriority(kw, clauses, roleTitle));

  // Disjoint-set union over keyword indices
  const parent = keywords.map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // 1. Merge equivalent tool-family siblings (e.g., Power BI / Tableau / Looker Studio)
  const familyRepresentative = new Map();
  for (let i = 0; i < keywords.length; i++) {
    const fam = findToolFamily(keywords[i]);
    if (!fam) continue;
    if (familyRepresentative.has(fam.id)) {
      union(familyRepresentative.get(fam.id), i);
    } else {
      familyRepresentative.set(fam.id, i);
    }
  }

  // 2. Merge explicit OR / slash / comma-OR chains found in JD clauses
  for (const clause of clauses) {
    const pairs = findExplicitOrPairsInClause(clause.text, keywords);
    for (const [a, b] of pairs) {
      union(a, b);
    }
  }

  // Collect grouped slots preserving first-seen order
  const groupOrder = [];
  const groupsByRoot = new Map();

  for (let i = 0; i < keywords.length; i++) {
    const root = find(i);
    if (!groupsByRoot.has(root)) {
      groupsByRoot.set(root, []);
      groupOrder.push(root);
    }
    groupsByRoot.get(root).push(i);
  }

  return groupOrder.map((root) => {
    const indices = groupsByRoot.get(root);
    const alternatives = indices.map((idx) => keywords[idx]);
    const hasCore = indices.some((idx) => priorities[idx] === 'core');
    const priority = hasCore ? 'core' : 'nice_to_have';

    let label = null;
    if (alternatives.length > 1) {
      for (const alt of alternatives) {
        const fam = findToolFamily(alt);
        if (fam) {
          label = fam.label;
          break;
        }
      }
    }

    return {
      label,
      alternatives,
      priority,
    };
  });
}

/**
 * Format ONE concise missing-keyword display string for an unsatisfied slot.
 * e.g., `["Power BI", "Tableau", "Looker Studio"]` with label `"BI Tool"` -> `"BI Tool (Power BI / Tableau)"`.
 */
function formatMissingSlotLabel(slot) {
  const alts = Array.isArray(slot?.alternatives) ? slot.alternatives.filter(Boolean) : [];
  if (alts.length === 0) return '';
  if (alts.length === 1) return alts[0];
  const pair = alts.slice(0, 2).join(' / ');
  const cleanLabel = typeof slot.label === 'string' ? slot.label.trim() : '';
  if (
    cleanLabel &&
    !alts.some((a) => a.toLowerCase() === cleanLabel.toLowerCase())
  ) {
    return `${cleanLabel} (${pair})`;
  }
  return pair;
}

/**
 * Validate and normalize Gemini-extracted requirement slots against jdText so
 * hallucinated tools are dropped, tool-family siblings are always merged, and
 * explicit nice-to-have cues are respected.
 */
function sanitizeRequirementSlots(rawSlots, { jdText = '', roleTitle = '' }) {
  if (!Array.isArray(rawSlots) || rawSlots.length === 0) return [];

  const combinedJd = `${roleTitle || ''}\n${jdText || ''}`;
  const clauses = parseJdClauses(jdText);
  const validSlots = [];

  for (const raw of rawSlots) {
    if (!raw || typeof raw !== 'object') continue;
    const rawAlts = Array.isArray(raw.alternatives)
      ? raw.alternatives
      : typeof raw.keyword === 'string'
        ? [raw.keyword]
        : [];

    const cleanAlts = [];
    const altSeen = new Set();
    for (const item of rawAlts) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      const key = trimmed.toLowerCase();
      if (!trimmed || trimmed.length > 48 || altSeen.has(key)) continue;
      // Anti-hallucination guard: alternative must actually appear in JD or roleTitle
      if (!termMatchesText(trimmed, combinedJd)) continue;
      altSeen.add(key);
      cleanAlts.push(trimmed);
    }

    if (cleanAlts.length === 0) continue;

    const rawPriority = String(raw.priority || '').trim().toLowerCase();
    const detectedNice = cleanAlts.every(
      (alt) => detectKeywordPriority(alt, clauses, roleTitle) === 'nice_to_have'
    );
    const priority =
      rawPriority === 'nice_to_have' || rawPriority === 'optional' || detectedNice
        ? 'nice_to_have'
        : 'core';

    const label =
      typeof raw.label === 'string' && raw.label.trim().length > 0 && raw.label.trim().length <= 32
        ? raw.label.trim()
        : null;

    validSlots.push({
      label,
      alternatives: cleanAlts,
      priority,
    });
  }

  if (validSlots.length === 0) return [];

  // Deduplicate & merge any slots that share a keyword or belong to the same TOOL_FAMILIES entry
  const merged = [];
  const findTargetIndex = (slot) => {
    const slotKeys = new Set(slot.alternatives.map((a) => a.toLowerCase()));
    const slotFamilies = new Set(
      slot.alternatives.map((a) => findToolFamily(a)?.id).filter(Boolean)
    );

    return merged.findIndex((existing) => {
      for (const alt of existing.alternatives) {
        if (slotKeys.has(alt.toLowerCase())) return true;
        const fam = findToolFamily(alt);
        if (fam && slotFamilies.has(fam.id)) return true;
      }
      return false;
    });
  };

  for (const slot of validSlots) {
    const idx = findTargetIndex(slot);
    if (idx === -1) {
      const fam = slot.alternatives.length > 1
        ? slot.alternatives.map((a) => findToolFamily(a)).find(Boolean)
        : null;
      merged.push({
        label: slot.label || (fam ? fam.label : null),
        alternatives: [...slot.alternatives],
        priority: slot.priority,
      });
    } else {
      const target = merged[idx];
      const existingLower = new Set(target.alternatives.map((a) => a.toLowerCase()));
      for (const alt of slot.alternatives) {
        if (!existingLower.has(alt.toLowerCase())) {
          existingLower.add(alt.toLowerCase());
          target.alternatives.push(alt);
        }
      }
      if (slot.priority === 'core') {
        target.priority = 'core';
      }
      if (!target.label) {
        const fam = target.alternatives.map((a) => findToolFamily(a)).find(Boolean);
        target.label = slot.label || (fam ? fam.label : null);
      }
    }
  }

  return merged.slice(0, 16);
}

/**
 * Deterministically evaluate requirement slots against `cvText`:
 * - Any single matched alternative satisfies the entire OR-slot (zero penalty & zero missing entry for siblings).
 * - Core slots carry weight 1.0; nice_to_have slots carry weight 0.25.
 * - Unsatisfied slots produce ONE concise missing item, prioritized core-first and capped at MAX_MISSING_KEYWORDS.
 */
function evaluateRequirementSlots(slots, cvText = '') {
  const cleanCv = typeof cvText === 'string' ? cvText.trim() : '';
  const safeSlots = Array.isArray(slots) ? slots : [];

  if (safeSlots.length === 0) {
    return {
      requirementSlots: [],
      matchedKeywords: [],
      missingKeywords: [],
      matchScore: 0,
    };
  }

  const matchedKeywords = [];
  const matchedSeen = new Set();
  const unsatisfiedCore = [];
  const unsatisfiedNice = [];

  let totalWeight = 0;
  let earnedWeight = 0;

  for (const slot of safeSlots) {
    const weight = slot.priority === 'nice_to_have' ? NICE_TO_HAVE_SLOT_WEIGHT : CORE_SLOT_WEIGHT;
    totalWeight += weight;

    const matchedAlts = cleanCv
      ? slot.alternatives.filter((alt) => termMatchesText(alt, cleanCv))
      : [];

    if (matchedAlts.length > 0) {
      earnedWeight += weight;
      for (const hit of matchedAlts) {
        const key = hit.toLowerCase();
        if (!matchedSeen.has(key)) {
          matchedSeen.add(key);
          matchedKeywords.push(hit);
        }
      }
    } else {
      const formatted = formatMissingSlotLabel(slot);
      if (formatted) {
        if (slot.priority === 'nice_to_have') {
          unsatisfiedNice.push(formatted);
        } else {
          unsatisfiedCore.push(formatted);
        }
      }
    }
  }

  // Prioritize core gaps first, then nice-to-have gaps, capped to the most impactful missing gaps
  const missingKeywords = [];
  const missingSeen = new Set();
  for (const item of [...unsatisfiedCore, ...unsatisfiedNice]) {
    const key = item.toLowerCase();
    if (missingSeen.has(key)) continue;
    missingSeen.add(key);
    missingKeywords.push(item);
    if (missingKeywords.length >= MAX_MISSING_KEYWORDS) break;
  }

  const matchScore =
    cleanCv && totalWeight > 0
      ? Math.max(0, Math.min(100, Math.round((earnedWeight / totalWeight) * 100)))
      : 0;

  return {
    requirementSlots: safeSlots,
    matchedKeywords,
    missingKeywords,
    matchScore,
  };
}

/**
 * Deterministically extract requirement slots and compute weighted 0..100 matchScore.
 */
function computeDeterministicMatch(jdText, roleTitle, cvText = '') {
  const requirementSlots = extractRequirementSlots(jdText, roleTitle);
  const evaluated = evaluateRequirementSlots(requirementSlots, cvText);
  const jdKeywords = requirementSlots.flatMap((s) => s.alternatives);

  return {
    jdKeywords,
    requirementSlots: evaluated.requirementSlots,
    matchedKeywords: evaluated.matchedKeywords,
    missingKeywords: evaluated.missingKeywords,
    matchScore: evaluated.matchScore,
  };
}

/**
 * Build deterministic bilingual tailoring tips (2-3 concise items) that NEVER fabricate metrics
 * and explicitly include bracketed placeholders ([X]%, [number]/[jumlah], [target metric]).
 */
function buildFallbackTailoringTips({
  companyName,
  roleTitle,
  matchedKeywords,
  missingKeywords,
  lang,
}) {
  const isId = lang === 'id';
  const tips = [];

  if (missingKeywords.length > 0) {
    const firstMissing = missingKeywords.slice(0, 2).join(' & ');
    tips.push(
      isId
        ? `Tonjolkan pengalaman atau proyek yang relevan dengan ${firstMissing} untuk peran ${roleTitle}, misalnya meningkatkan efisiensi kerja sebesar [X]% pada [jumlah] inisiatif.`
        : `Highlight hands-on work or portfolio projects demonstrating ${firstMissing} for this ${roleTitle} role, e.g., improving delivery efficiency by [X]% across [number] deliverables.`
    );
  } else {
    tips.push(
      isId
        ? `Perkuat ringkasan profil Anda untuk posisi ${roleTitle} di ${companyName} dengan menyertakan dampak terukur sebesar [X]% pada [metrik target].`
        : `Tailor your top summary for the ${roleTitle} role at ${companyName} by foregrounding measurable impact such as [X]% improvement across [target metric].`
    );
  }

  if (matchedKeywords.length > 0) {
    const topMatched = matchedKeywords.slice(0, 3).join(', ');
    tips.push(
      isId
        ? `Tempatkan keahlian yang sudah cocok (${topMatched}) di bagian atas CV dan lengkapi setiap poin pengalaman dengan angka nyata seperti [jumlah] pengguna atau peningkatan [X]%.`
        : `Move your matched strengths (${topMatched}) into the top third of your CV and back each bullet with verified scope like [number] users or [X]% performance gains.`
    );
  } else {
    tips.push(
      isId
        ? `Selaraskan judul bagian keahlian dan poin proyek Anda dengan kata kunci utama deskripsi pekerjaan, lalu tambahkan hasil terukur berupa [X]% atau [jumlah] output.`
        : `Mirror the job description's core terminology in your Skills and Experience bullets, quantifying outcomes with [X]% or [number] [target metric].`
    );
  }

  if (missingKeywords.length > 2) {
    const nextMissing = missingKeywords.slice(2, 4).join(', ');
    tips.push(
      isId
        ? `Jika Anda memiliki proyek belajar atau kontribusi terkait ${nextMissing}, tambahkan satu poin STAR singkat yang mencatat kontribusi Anda pada [jumlah] modul atau [metrik target].`
        : `If you have coursework, lab, or side-project exposure to ${nextMissing}, add one concise STAR bullet documenting your output across [number] components or [target metric].`
    );
  } else {
    tips.push(
      isId
        ? `Sesuaikan urutan 2–3 poin pengalaman paling relevan bagi ${companyName} agar rekruter langsung melihat pencapaian utama Anda dalam [target metrik] sebesar [X]%.`
        : `Reorder your top 2–3 experience bullets for ${companyName} so recruiters immediately see your strongest outcome of [X]% in [target metric].`
    );
  }

  return tips.slice(0, 3);
}

/**
 * Build deterministic bilingual 2-sentence outreach note referencing companyName, roleTitle, and matched skills.
 */
function buildFallbackOutreachNote({ companyName, roleTitle, matchedKeywords, lang }) {
  const isId = lang === 'id';
  const topSkills = matchedKeywords.slice(0, 3).join(', ');

  if (isId) {
    if (topSkills) {
      return `Halo Tim Rekrutmen ${companyName}, saya melamar untuk posisi ${roleTitle} dengan pengalaman praktis di ${topSkills} yang selaras dengan kebutuhan tim Anda. Saya sangat antusias untuk berdiskusi lebih lanjut mengenai kontribusi nyata yang dapat saya berikan bagi ${companyName}.`;
    }
    return `Halo Tim Rekrutmen ${companyName}, saya melamar untuk posisi ${roleTitle} dan telah menyelaraskan portofolio serta kompetensi saya dengan prioritas tim Anda. Saya berharap dapat berkesempatan berdiskusi mengenai bagaimana kontribusi saya dapat mendukung target ${companyName}.`;
  }

  if (topSkills) {
    return `Hi Hiring Team at ${companyName}, I recently applied for the ${roleTitle} role and bring hands-on experience in ${topSkills} that directly aligns with your team's priorities. I would welcome the opportunity to discuss how I can contribute measurable value to ${companyName}.`;
  }
  return `Hi Hiring Team at ${companyName}, I recently applied for the ${roleTitle} position and have tailored my background to align with your core requirements. I would welcome the chance to discuss how my skills and dedication can support ${companyName}'s goals.`;
}

/**
 * Split text into sentences while preserving dotted names like "Node.js", "Next.js", "PT.", "e.g.".
 */
function splitSentences(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const protectedText = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b(PT|CV|Dr|Mr|Mrs|Ms|e\.g|i\.e)\./gi, '$1<DOT>');

  const rawParts = protectedText.split(/(?<=[.!?])\s+/).map((s) =>
    s.replace(/<DOT>/g, '.').trim()
  );

  return rawParts.filter(Boolean);
}

/**
 * Enforce Zero-Hallucination on tailoring tips:
 * - Strips any fabricated numeric metric not present in cvText.
 * - Ensures tips without verified user CV metrics include explicit bracketed placeholders.
 * - Guarantees 2..3 clean tips.
 */
function sanitizeTailoringTips(rawTips, { cvText = '', lang = 'en', fallbackTips = [] }) {
  const isId = lang === 'id';
  const sourceList = Array.isArray(rawTips) ? rawTips : [];
  const cleaned = [];
  const seen = new Set();

  for (const item of sourceList) {
    if (typeof item !== 'string') continue;
    let tip = sanitizeFabricatedMetrics(item.trim(), cvText, lang);
    if (!tip || tip.length < 12) continue;

    if (!hasBracketPlaceholder(tip) && !hasQuantifiedMetric(tip)) {
      tip =
        tip.replace(/[.。]+$/, '') +
        (isId
          ? ' — sertakan dampak terukur seperti [X]% atau [jumlah] [metrik target].'
          : ' — quantify the outcome with [X]% or [number] [target metric].');
    }

    const dedupeKey = tip.toLowerCase();
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      cleaned.push(tip);
    }
    if (cleaned.length >= 3) break;
  }

  for (const fb of fallbackTips) {
    if (cleaned.length >= 2) break;
    const key = fb.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(fb);
    }
  }

  return cleaned.slice(0, 3);
}

/**
 * Enforce a clean, non-fabricated 2-sentence outreach note mentioning companyName & roleTitle.
 */
function sanitizeOutreachNote(rawNote, { cvText = '', companyName = '', roleTitle = '', lang = 'en', fallbackNote = '' }) {
  if (typeof rawNote !== 'string' || !rawNote.trim()) {
    return fallbackNote;
  }

  const sanitized = sanitizeFabricatedMetrics(rawNote.trim(), cvText, lang);
  const sentences = splitSentences(sanitized);

  if (sentences.length < 2) {
    return fallbackNote;
  }

  let twoSentences = sentences.slice(0, 2).join(' ').trim();
  if (!/[.!?]$/.test(twoSentences)) {
    twoSentences += '.';
  }

  // Ensure it actually references the target company
  if (companyName && !twoSentences.toLowerCase().includes(companyName.toLowerCase())) {
    return fallbackNote;
  }

  // If roleTitle isn't referenced at all, fall back so the note stays tailored
  if (roleTitle && !twoSentences.toLowerCase().includes(roleTitle.toLowerCase())) {
    return fallbackNote;
  }

  return twoSentences;
}

function buildJdSystemInstruction(lang) {
  const isId = lang === 'id';
  const langName = isId ? 'Bahasa Indonesia' : 'English';

  return `You are LeveledUp Career Copilot, an ATS job description matching specialist.

LANGUAGE RULE (CRITICAL):
The job description is in **${langName}**.
Write \`tailoringTips\` and \`outreachNote\` strictly in **${langName}**!

REQUIREMENT SLOTS & OR-GROUPING RULE (CRITICAL):
1. Extract the JD's skill/tool requirements into \`requirementSlots\`, where each slot has:
   - \`label\`: short category label if the slot has multiple OR-alternatives (e.g., "BI Tool", "SQL Database", "Cloud Platform", "Frontend Framework"), or null for a single skill.
   - \`alternatives\`: array of exact tool/skill names present in the JD. Group equivalent OR-alternatives together into ONE slot (e.g., "Power BI, Tableau, or Looker Studio" -> ["Power BI", "Tableau", "Looker Studio"]; "PostgreSQL / BigQuery" -> ["PostgreSQL", "BigQuery"]; "GCP or AWS" -> ["GCP", "AWS"]; "React or Vue" -> ["React", "Vue"]).
   - \`priority\`: "core" for mandatory requirements, or "nice_to_have" for optional/bonus/preferred skills (e.g., "is a plus", "preferred", "familiarity with", "nilai tambah", "menjadi nilai tambah", "diutamakan").
2. NEVER treat unchosen siblings of a satisfied OR-slot as missing (if the candidate has Power BI, do NOT ask them to add Tableau or Looker Studio in \`tailoringTips\`).

ZERO-HALLUCINATION / ANTI-FABRICATION POLICY (CRITICAL):
1. NEVER invent or fabricate any numbers, percentages, currency figures, user counts, or achievements that are not explicitly present in the candidate's CV text.
2. Whenever suggesting how to quantify an experience bullet in \`tailoringTips\`, ALWAYS use explicit square-bracket placeholders such as ${isId ? '[X]%, [jumlah], atau [metrik target]' : '[X]%, [number], or [target metric]'}.
3. Return 2 to 3 concise, high-impact \`tailoringTips\` focused on genuinely missing core gaps and matched strengths.
4. Return \`outreachNote\` as EXACTLY 2 professional sentences in **${langName}** referencing the exact company name, role title, and matched skills.

Return ONLY valid JSON matching:
{
  "requirementSlots": [
    {
      "label": "BI Tool",
      "alternatives": ["Power BI", "Tableau", "Looker Studio"],
      "priority": "core"
    },
    {
      "label": null,
      "alternatives": ["Airflow"],
      "priority": "nice_to_have"
    }
  ],
  "tailoringTips": [
    "Concise actionable tip in ${langName} with [X]% or ${isId ? '[jumlah]' : '[number]'} placeholder"
  ],
  "outreachNote": "Exactly 2 sentences in ${langName} referencing companyName, roleTitle, and matched skills."
}`;
}

/**
 * Match a candidate's CV against a Job Description with deterministic slot-weighted scoring
 * and Gemini-assisted (or deterministic fallback) requirement slots, tailoring tips & outreach note.
 *
 * @param {{
 *   companyName: string,
 *   roleTitle: string,
 *   jdText: string,
 *   cvText?: string,
 *   language?: string,
 *   _aiClient?: object,
 *   models?: string[],
 *   timeoutMs?: number,
 * }} input
 */
async function matchJobDescription(input = {}) {
  const companyName = String(input.companyName || '').trim();
  const roleTitle = String(input.roleTitle || '').trim();
  const jdText = String(input.jdText || '').trim();
  const cvText = typeof input.cvText === 'string' ? input.cvText.trim() : '';

  const lang = detectJdLanguage(jdText, input.language);
  const baseEval = computeDeterministicMatch(jdText, roleTitle, cvText);

  const fallbackTips = buildFallbackTailoringTips({
    companyName,
    roleTitle,
    matchedKeywords: baseEval.matchedKeywords,
    missingKeywords: baseEval.missingKeywords,
    lang,
  });
  const fallbackNote = buildFallbackOutreachNote({
    companyName,
    roleTitle,
    matchedKeywords: baseEval.matchedKeywords,
    lang,
  });

  const aiClient = input._aiClient || (isAiAvailable() ? ai : null);

  if (!aiClient) {
    return {
      companyName,
      roleTitle,
      matchScore: baseEval.matchScore,
      language: lang,
      matchedKeywords: baseEval.matchedKeywords,
      missingKeywords: baseEval.missingKeywords,
      tailoringTips: fallbackTips,
      outreachNote: fallbackNote,
      engine: 'rule-based',
    };
  }

  try {
    const slotPreview = baseEval.requirementSlots
      .map((s) => `[${s.priority}] ${s.alternatives.join(' OR ')}`)
      .join('; ');

    const prompt = `Target Company: ${companyName}
Target Role: ${roleTitle}
Detected Language: ${lang === 'id' ? 'Bahasa Indonesia' : 'English'}
Pre-extracted Requirement Slots: ${slotPreview || '(None)'}
Matched Keywords: ${baseEval.matchedKeywords.length > 0 ? baseEval.matchedKeywords.join(', ') : '(None yet)'}
Genuinely Missing Gaps: ${baseEval.missingKeywords.length > 0 ? baseEval.missingKeywords.join(', ') : '(None)'}

=== JOB DESCRIPTION ===
${jdText.slice(0, 4000)}
=== END JOB DESCRIPTION ===

=== CANDIDATE CV EXCERPT ===
${cvText ? cvText.slice(0, 3500) : '(No CV text provided — provide general tailoring tips with bracketed [placeholder] metrics)'}
=== END CANDIDATE CV ===`;

    const envModel = process.env.GEMINI_MODEL && process.env.GEMINI_MODEL.trim();
    const models =
      Array.isArray(input.models) && input.models.length > 0
        ? input.models
        : envModel
          ? [envModel, ...JD_DEFAULT_MODELS]
          : JD_DEFAULT_MODELS;

    const { parsed } = await generateJsonWithGemini({
      aiClient,
      contents: prompt,
      systemInstruction: buildJdSystemInstruction(lang),
      models,
      timeoutMs: input.timeoutMs,
      temperature: JD_TEMPERATURE,
      topP: JD_TOP_P,
    });

    // If Gemini extracted valid requirementSlots, evaluate them deterministically against cvText
    const sanitizedGeminiSlots = sanitizeRequirementSlots(parsed?.requirementSlots, {
      jdText,
      roleTitle,
    });
    const finalEval =
      sanitizedGeminiSlots.length > 0
        ? evaluateRequirementSlots(sanitizedGeminiSlots, cvText)
        : baseEval;

    const finalFallbackTips =
      finalEval === baseEval
        ? fallbackTips
        : buildFallbackTailoringTips({
            companyName,
            roleTitle,
            matchedKeywords: finalEval.matchedKeywords,
            missingKeywords: finalEval.missingKeywords,
            lang,
          });
    const finalFallbackNote =
      finalEval === baseEval
        ? fallbackNote
        : buildFallbackOutreachNote({
            companyName,
            roleTitle,
            matchedKeywords: finalEval.matchedKeywords,
            lang,
          });

    const tailoringTips = sanitizeTailoringTips(parsed?.tailoringTips, {
      cvText,
      lang,
      fallbackTips: finalFallbackTips,
    });

    const outreachNote = sanitizeOutreachNote(parsed?.outreachNote, {
      cvText,
      companyName,
      roleTitle,
      lang,
      fallbackNote: finalFallbackNote,
    });

    return {
      companyName,
      roleTitle,
      matchScore: finalEval.matchScore, // ALWAYS deterministic slot-weighted math; never raw LLM score
      language: lang,
      matchedKeywords: finalEval.matchedKeywords,
      missingKeywords: finalEval.missingKeywords,
      tailoringTips,
      outreachNote,
      engine: 'gemini',
    };
  } catch (err) {
    console.warn(
      `[AI JD Match Warning] Gemini failed (${err.message}). Using deterministic bilingual fallback.`
    );
    return {
      companyName,
      roleTitle,
      matchScore: baseEval.matchScore,
      language: lang,
      matchedKeywords: baseEval.matchedKeywords,
      missingKeywords: baseEval.missingKeywords,
      tailoringTips: fallbackTips,
      outreachNote: fallbackNote,
      engine: 'rule-based',
    };
  }
}

module.exports = {
  matchJobDescription,
  extractJdKeywords,
  extractRequirementSlots,
  evaluateRequirementSlots,
  sanitizeRequirementSlots,
  computeDeterministicMatch,
  detectJdLanguage,
  sanitizeTailoringTips,
  sanitizeOutreachNote,
  splitSentences,
  CORE_SLOT_WEIGHT,
  NICE_TO_HAVE_SLOT_WEIGHT,
  JD_TEMPERATURE,
  JD_TOP_P,
};
