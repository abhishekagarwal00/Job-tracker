// Location normalization: turns the free-text location a job board gives us
// into a structured, *evidence-backed* classification.
//
// Principles (these are deliberate, and tested):
//  - Only the location text (plus structured hints some APIs provide) is used.
//    Never the company name, and never a guess from the description.
//  - A remote job is "India eligible" only when India (or an Indian city) is
//    actually named. "Worldwide"/"Anywhere" is recorded separately and is NOT
//    treated as confirmed India eligibility (employers often add hidden
//    payroll/timezone limits).
//  - Missing location is its own state ("unknown" / "remote-unspecified"),
//    never silently counted as India or as non-India.

const SCOPES = [
  'india', // located in India (on-site, hybrid, or a named Indian city/state)
  'india-remote', // remote AND India explicitly named (e.g. "Remote - India")
  'worldwide-remote', // remote, says Worldwide/Anywhere, India not confirmed
  'remote-restricted', // remote, but limited to other named regions/countries
  'remote-unspecified', // remote, but no region stated at all
  'other-location', // a location is stated and it does not match India
  'unknown', // no location information
];

// canonical name -> aliases (lower-case ASCII, hyphens normalised to spaces)
const INDIAN_CITIES = {
  Bengaluru: ['bengaluru', 'bangalore', 'bengalooru'],
  Hyderabad: ['hyderabad', 'secunderabad'],
  Pune: ['pune', 'poona'],
  Mumbai: ['mumbai', 'bombay', 'navi mumbai', 'thane'],
  'Delhi NCR': ['delhi ncr', 'ncr delhi', 'national capital region', 'new delhi', 'delhi'],
  Gurugram: ['gurugram', 'gurgaon'],
  Noida: ['noida', 'greater noida'],
  Ghaziabad: ['ghaziabad'],
  Faridabad: ['faridabad'],
  Chennai: ['chennai', 'madras'],
  Kolkata: ['kolkata', 'calcutta'],
  Ahmedabad: ['ahmedabad'],
  Gandhinagar: ['gandhinagar'],
  Jaipur: ['jaipur'],
  Chandigarh: ['chandigarh', 'panchkula'],
  Mohali: ['mohali', 'sas nagar'],
  Kochi: ['kochi', 'cochin', 'ernakulam'],
  Thiruvananthapuram: ['thiruvananthapuram', 'trivandrum'],
  Coimbatore: ['coimbatore'],
  Indore: ['indore'],
  Bhopal: ['bhopal'],
  Nagpur: ['nagpur'],
  Lucknow: ['lucknow'],
  Kanpur: ['kanpur'],
  Visakhapatnam: ['visakhapatnam', 'vizag'],
  Vijayawada: ['vijayawada'],
  Vadodara: ['vadodara', 'baroda'],
  Surat: ['surat'],
  Rajkot: ['rajkot'],
  Mysuru: ['mysuru', 'mysore'],
  Mangaluru: ['mangaluru', 'mangalore'],
  Hubballi: ['hubballi', 'hubli'],
  Belagavi: ['belagavi', 'belgaum'],
  Bhubaneswar: ['bhubaneswar'],
  Cuttack: ['cuttack'],
  Patna: ['patna'],
  Ranchi: ['ranchi'],
  Jamshedpur: ['jamshedpur'],
  Nashik: ['nashik'],
  Dehradun: ['dehradun'],
  Jodhpur: ['jodhpur'],
  Udaipur: ['udaipur'],
  Madurai: ['madurai'],
  Tiruchirappalli: ['tiruchirappalli', 'trichy'],
  Guwahati: ['guwahati'],
  Raipur: ['raipur'],
  Amritsar: ['amritsar'],
  Ludhiana: ['ludhiana'],
  Kozhikode: ['kozhikode', 'calicut'],
  Thrissur: ['thrissur'],
  Puducherry: ['puducherry', 'pondicherry'],
  Goa: ['goa', 'panaji'],
  Jammu: ['jammu'],
  Agra: ['agra'],
  Varanasi: ['varanasi'],
  Prayagraj: ['prayagraj', 'allahabad'],
  Meerut: ['meerut'],
  Gwalior: ['gwalior'],
  Jabalpur: ['jabalpur'],
  Warangal: ['warangal'],
  Tirupati: ['tirupati'],
  Siliguri: ['siliguri'],
  Kharagpur: ['kharagpur'],
};

// "punjab" is deliberately absent (also a Pakistani province).
const INDIAN_STATES = [
  'karnataka', 'maharashtra', 'telangana', 'tamil nadu', 'kerala', 'gujarat', 'rajasthan', 'uttar pradesh',
  'haryana', 'west bengal', 'andhra pradesh', 'madhya pradesh', 'odisha', 'orissa', 'bihar', 'jharkhand',
  'uttarakhand', 'himachal pradesh', 'chhattisgarh', 'assam', 'jammu and kashmir',
];

// Countries/regions that are NOT India. Used to (a) detect remote jobs limited
// to other regions and (b) reject ambiguous city names ("Kochi, Japan",
// "Hyderabad, Pakistan"). Bare "us"/"in" are excluded: too ambiguous as words.
const FOREIGN_COUNTRIES = [
  'usa', 'u s a', 'united states', 'united states of america', 'uk', 'u k', 'united kingdom', 'england', 'scotland', 'wales',
  'ireland', 'germany', 'france', 'spain', 'italy', 'netherlands', 'poland', 'portugal', 'switzerland', 'sweden', 'norway',
  'denmark', 'finland', 'austria', 'belgium', 'czech republic', 'czechia', 'romania', 'bulgaria', 'hungary', 'greece',
  'turkey', 'estonia', 'latvia', 'lithuania', 'croatia', 'serbia', 'slovakia', 'slovenia', 'luxembourg', 'iceland',
  'cyprus', 'malta', 'ukraine', 'russia', 'israel', 'egypt', 'nigeria', 'kenya', 'south africa', 'morocco', 'uae',
  'united arab emirates', 'dubai', 'saudi arabia', 'qatar', 'kuwait', 'bahrain', 'oman', 'brazil', 'argentina', 'mexico',
  'colombia', 'chile', 'peru', 'canada', 'australia', 'new zealand', 'singapore', 'japan', 'china', 'hong kong', 'taiwan',
  'korea', 'south korea', 'vietnam', 'thailand', 'philippines', 'indonesia', 'malaysia', 'pakistan', 'bangladesh',
  'sri lanka', 'nepal',
];
const FOREIGN_REGIONS = [
  'europe', 'european union', 'eu', 'emea', 'apac', 'asia', 'asia pacific', 'latam', 'latin america', 'north america',
  'south america', 'americas', 'africa', 'middle east', 'eastern europe', 'dach', 'nordics', 'gcc', 'oceania',
];

const WORLDWIDE_RE = /(^|[^a-z])(worldwide|world wide|anywhere|global|globally|any location|all countries)([^a-z]|$)/;
const REMOTE_RE = /(^|[^a-z])(remote|remotely|work from home|wfh|home based|home office|telecommute|telecommuting|distributed)([^a-z]|$)/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alternation = (words) => new RegExp(`(^|[^a-z])(${[...words].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})([^a-z]|$)`, 'g');

const CITY_ALIAS = new Map();
Object.entries(INDIAN_CITIES).forEach(([canon, aliases]) => aliases.forEach((a) => CITY_ALIAS.set(a, canon)));
const CITY_RE = alternation(CITY_ALIAS.keys());
const STATE_RE = alternation(INDIAN_STATES);
const FOREIGN_COUNTRY_RE = alternation(FOREIGN_COUNTRIES);
const FOREIGN_REGION_RE = alternation(FOREIGN_REGIONS);
const INDIA_WORD_RE = /(^|[^a-z])(india|indian)([^a-z]|$)/;
// "Bengaluru, KA, IN" / "Pune (IN)" — a trailing ISO country code. Never a bare "in".
const INDIA_CODE_RE = /(,|;|\||\/|\()\s*in\s*\)?\s*$/;

function normalize(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-_]/g, ' ')
    .replace(/[^a-z0-9,;|/() ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function allMatches(re, text) {
  re.lastIndex = 0;
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    out.push(m[2]);
    re.lastIndex = m.index + m[0].length - (m[3] ? m[3].length : 0); // allow adjacent matches
  }
  return out;
}

/**
 * @param {object} p
 * @param {string}   [p.location]    free-text location from the source
 * @param {string[]} [p.areaHint]    structured hierarchy if the API gives one (Adzuna: ["India","Karnataka","Bengaluru"])
 * @param {boolean}  [p.remote]      the source's own remote flag, when it has one
 * @param {string}   [p.countryHint] ISO code when the *query itself* was country-scoped (Adzuna India market => 'IN')
 * @returns {{scope:string,inIndia:boolean,indiaRemoteEligible:boolean,city:string|null,region:string|null,country:string|null,remote:boolean,evidence:string}}
 */
function classifyLocation({ location = '', areaHint = [], remote = false, countryHint = null } = {}) {
  const raw = [location, ...(areaHint || [])].filter(Boolean).join(', ');
  const t = normalize(raw);
  const result = (scope, extra = {}) => ({
    scope, inIndia: false, indiaRemoteEligible: false, city: null, region: null, country: null, remote: false, evidence: '', ...extra,
  });

  const hasWorldwide = WORLDWIDE_RE.test(t);
  const isRemote = remote === true || REMOTE_RE.test(t) || hasWorldwide;

  if (!t) {
    if (countryHint === 'IN') {
      return result(isRemote ? 'india-remote' : 'india', {
        inIndia: true, indiaRemoteEligible: isRemote, country: 'India', remote: isRemote,
        evidence: 'No location text, but this posting came from an India-only search (source market: India).',
      });
    }
    return result(isRemote ? 'remote-unspecified' : 'unknown', {
      remote: isRemote,
      evidence: isRemote ? 'Marked remote, but the source gives no region, so India eligibility is unknown.' : 'The source provides no location.',
    });
  }

  const cities = [...new Set(allMatches(CITY_RE, t).map((a) => CITY_ALIAS.get(a)))];
  const states = [...new Set(allMatches(STATE_RE, t))];
  const indiaWord = INDIA_WORD_RE.test(t) || INDIA_CODE_RE.test(t);
  const foreignCountries = [...new Set(allMatches(FOREIGN_COUNTRY_RE, t))];
  const foreignRegions = [...new Set(allMatches(FOREIGN_REGION_RE, t))];
  const explicitIndia = indiaWord || (countryHint === 'IN' && foreignCountries.length === 0);
  const indianPlace = cities.length > 0 || states.length > 0;

  // City/state names alone are ambiguous when a non-Indian country is also named
  // ("Kochi, Japan"); an explicit "India" beats that.
  const inIndia = explicitIndia || (indianPlace && foreignCountries.length === 0);

  if (inIndia) {
    const city = cities[0] || null;
    const region = states[0] ? states[0].replace(/\b\w/g, (c) => c.toUpperCase()) : null;
    const why = explicitIndia
      ? `Location "${raw}" names India${city ? ` (${city})` : ''}.`
      : `Location "${raw}" matches ${city ? `the Indian city ${city}` : `the Indian state ${region}`}.`;
    return result(isRemote ? 'india-remote' : 'india', {
      inIndia: true, indiaRemoteEligible: isRemote, city, region, country: 'India', remote: isRemote, evidence: why,
    });
  }

  if (isRemote) {
    const named = [...foreignCountries, ...foreignRegions];
    if (named.length > 0) {
      return result('remote-restricted', {
        remote: true,
        evidence: `Remote, but limited to ${named.join(', ')}; India is not named.`,
      });
    }
    if (hasWorldwide) {
      return result('worldwide-remote', {
        remote: true,
        evidence: 'Says Worldwide/Anywhere. India is not named, so eligibility is not confirmed (employers often add payroll or timezone limits).',
      });
    }
    return result('remote-unspecified', { remote: true, evidence: 'Marked remote, but no region is stated, so India eligibility is unknown.' });
  }

  return result('other-location', {
    evidence: `Location "${raw}" does not name India or a recognised Indian city/state.`,
  });
}

module.exports = { classifyLocation, normalize, SCOPES, INDIAN_CITIES };
