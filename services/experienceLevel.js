// Experience-level classification from what the posting actually says.
//
// Nothing here is inferred from the company, and a posting that gives no
// signal gets NO label (it is "unclassified", not "senior" and not "fresher").
// Title evidence is strong. Description evidence is weaker and is suppressed
// when the title is senior-level or the text asks for 2+ years.

const LEVELS = [
  { key: 'fresher', label: 'Fresher' },
  { key: 'entry-level', label: 'Entry-level' },
  { key: 'graduate-trainee', label: 'Graduate Engineer Trainee' },
  { key: 'software-developer-intern', label: 'Software Developer Intern' },
  { key: 'sde-intern', label: 'SDE Intern' },
  { key: 'junior-developer', label: 'Junior Software Developer' },
  { key: 'associate-engineer', label: 'Associate Software Engineer' },
];
const LEVEL_KEYS = LEVELS.map((l) => l.key);

// Terms that really indicate a software/tech role. Bare "engineer", "engineering",
// "development" and "test" are deliberately NOT here: "Mechanical Engineer Intern"
// and "Business Development Intern" are not software roles.
const DEV_TERMS = /\b(software|developer|programmer|sde|swe|full ?stack|front ?end|back ?end|web|mobile|android|ios|java|python|node|react|angular|mern|mean|devops|cloud|ml|ai|qa|automation|golang|php|data (?:engineer|scientist|analyst))\b|\.net/i;
const GENERIC_ENGINEER = /\b(engineer|engineering|graduate|trainee)\b/i;
const SOFTWARE_IN_TEXT = /\b(software (?:development|engineer|engineering|developer)|programming|coding|full ?stack|web development)\b/i;
const SENIOR_TITLE = /\b(senior|sr\.?|lead|principal|staff|head|manager|director|architect|vp|chief|expert|specialist ii|iii|iv)\b/i;

const snippet = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 60);

/** Pulls the minimum years of experience a posting asks for, e.g. "3-5 years" -> 3. null if not stated. */
function parseExperienceYears(text) {
  const t = String(text || '').toLowerCase();
  const range = t.match(/(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)/);
  if (range) return Number(range[1]);
  const plus = t.match(/(\d{1,2})\s*\+?\s*(?:years?|yrs?)(?:\s+of)?\s+(?:relevant |professional |hands[- ]on |industry |work |software )*experience/);
  if (plus) return Number(plus[1]);
  const lead = t.match(/(?:minimum|at least|min\.?)\s*(?:of\s*)?(\d{1,2})\s*\+?\s*(?:years?|yrs?)/);
  if (lead) return Number(lead[1]);
  return null;
}

const TITLE_RULES = [
  // [label, test(title, rawTitle), evidence]
  ['graduate-trainee', (t, raw) => /\bgraduate\b.*\btrainee\b|\b(engineer|software|developer|programmer)\s+trainee\b|\btrainee\s+(engineer|software|developer|programmer)\b/i.test(t) || /\bGET\b/.test(raw)],
  ['sde-intern', (t) => /\b(intern|internship|interns)\b/i.test(t) && /\bsde\b|software development engineer/i.test(t)],
  ['software-developer-intern', (t) => /\b(intern|internship|interns)\b/i.test(t) && DEV_TERMS.test(t)],
  ['junior-developer', (t) => /\b(junior|jr\.?)\b/i.test(t) && DEV_TERMS.test(t)],
  ['associate-engineer', (t) => /\bassociate\b/i.test(t) && DEV_TERMS.test(t)],
  ['entry-level', (t) => /\bentry[- ]?level\b|\bnew grad(uate)?s?\b|\bearly career\b|\bcampus (hire|hiring|recruit)|\bgraduate (software|engineer|developer|program)/i.test(t)],
  ['fresher', (t) => /\bfreshers?\b|\bfresh graduates?\b|\brecent graduates?\b|\b20\d\d\s+(batch|graduates?|pass[- ]?outs?)\b/i.test(t)],
];

const DESC_FRESHER = [
  /freshers?\s+(?:are\s+)?(?:welcome|can apply|encouraged|eligible|preferred|may apply)/i,
  /\bfreshers?\s+(?:hiring|drive)\b/i,
  /\b0\s*(?:-|–|to)\s*1\s*(?:years?|yrs?)\b/i,
  /no (?:prior|previous|work|professional)?\s*experience\s+(?:is\s+)?(?:required|needed|necessary)/i,
  /\b(?:recent|fresh) graduates?\b/i,
  /\b(?:batch of|20\d\d\s+batch)\s*(?:20\d\d)?/i,
  /\bfreshers?\b/i,
];
const DESC_ENTRY = [/\bentry[- ]?level\b/i, /\b0\s*(?:-|–|to)\s*2\s*(?:years?|yrs?)\b/i, /\bnew grad(?:uate)?s?\b/i, /\bearly[- ]career\b/i, /\bless than (?:1|one) year\b/i];
const FRESHER_NEGATIVE = /freshers?\s+(?:need not|should not|please do not|do not|don't|not)\s*(?:apply|eligible|be considered)|not (?:for|suitable for|open to) freshers?/i;

/**
 * @param {{title?:string, description?:string, tags?:string[], jobTypes?:string[]}} job
 * @returns {{levels:string[], evidence:string[], minYears:number|null}}
 */
function classifyLevels({ title = '', description = '', tags = [], jobTypes = [] } = {}) {
  const levels = new Set();
  const evidence = [];
  const add = (key, why) => {
    if (!levels.has(key)) evidence.push(`${LEVELS.find((l) => l.key === key).label}: ${why}`);
    levels.add(key);
  };

  const cleanTitle = String(title);
  const minYears = parseExperienceYears(`${cleanTitle} ${description}`);

  // A senior-level title (Senior/Lead/Principal/Manager/...) is never entry-level, whatever else it says.
  const seniorTitle = SENIOR_TITLE.test(cleanTitle);

  // 1) Title (strong).
  for (const [key, test] of TITLE_RULES) {
    if (!seniorTitle && test(cleanTitle, cleanTitle)) add(key, `title "${snippet(cleanTitle)}"`);
  }
  // Interns: an "internship" job type from the source counts only for development roles.
  if (!seniorTitle && (jobTypes || []).some((j) => /intern|praktik/i.test(j)) && DEV_TERMS.test(cleanTitle)) {
    add('software-developer-intern', `job type "${(jobTypes.find((j) => /intern|praktik/i.test(j)))}"`);
  }
  // Tags are short curated labels, so exact words are treated like title evidence.
  (tags || []).forEach((tag) => {
    const t = String(tag).trim().toLowerCase();
    if (seniorTitle) return;
    if (t === 'junior' && DEV_TERMS.test(cleanTitle)) add('junior-developer', 'tag "junior"');
    if (t === 'entry level' || t === 'entry-level') add('entry-level', 'tag "entry level"');
    if (t === 'intern' || t === 'internship') {
      if (DEV_TERMS.test(cleanTitle)) add('software-developer-intern', `tag "${t}"`);
    }
  });

  // 2) Description (weaker): only for non-senior titles that don't ask for 2+ years.
  const askedForExperience = minYears !== null && minYears >= 2;
  if (!seniorTitle && !askedForExperience && description) {
    if (!FRESHER_NEGATIVE.test(description)) {
      const f = DESC_FRESHER.map((re) => description.match(re)).find(Boolean);
      if (f) add('fresher', `description "${snippet(f[0])}"`);
    }
    const e = DESC_ENTRY.map((re) => description.match(re)).find(Boolean);
    if (e) add('entry-level', `description "${snippet(e[0])}"`);
  }

  return { levels: LEVEL_KEYS.filter((k) => levels.has(k)), evidence, minYears };
}

/**
 * Is this posting a software/tech role? Keeps "entry-level" from meaning every
 * trainee/graduate job in any field. A generic title ("Graduate Engineer Trainee")
 * qualifies only if the description itself says software/programming.
 */
function isSoftwareRelevant({ title = '', tags = [], description = '' } = {}) {
  if (DEV_TERMS.test(title) || (tags || []).some((t) => DEV_TERMS.test(String(t)))) return true;
  return GENERIC_ENGINEER.test(title) && SOFTWARE_IN_TEXT.test(description || '');
}

module.exports = { classifyLevels, parseExperienceYears, isSoftwareRelevant, LEVELS, LEVEL_KEYS };
