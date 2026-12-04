const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyLocation: loc, INDIAN_CITIES } = require('../services/location');
const { classifyJob } = require('../services/classify');

const scope = (location, remote = false, extra = {}) => loc({ location, remote, ...extra }).scope;

test('INDIAN CITIES: every city the user asked for is detected as India', () => {
  for (const place of ['India', 'Bengaluru', 'Hyderabad', 'Pune', 'Mumbai', 'Delhi NCR', 'Jaipur', 'Chennai', 'Noida', 'Gurugram', 'Kolkata', 'Ahmedabad']) {
    assert.equal(loc({ location: place }).inIndia, true, place);
  }
});

test('INDIAN CITIES: alternative spellings and formats', () => {
  const formats = [
    'Bangalore', 'Bengaluru, Karnataka', 'Bangalore, KA, IN', 'Bengaluru/Bangalore', 'Pune - Maharashtra', 'Pune (IN)',
    'Gurgaon, HR', 'Gurgaon', 'Delhi-NCR', 'New Delhi', 'Delhi / NCR', 'National Capital Region', 'Bombay', 'Madras',
    'Calcutta', 'Hyderabad/Secunderabad', 'Greater Noida', 'Navi Mumbai', 'Trivandrum', 'Vizag', 'Mysore', 'Kochi, Kerala',
    'India', 'INDIA', 'Indian cities', 'Karnataka', 'Tamil Nadu', 'West Bengal', 'Bengaluru, Karnataka, India',
  ];
  formats.forEach((f) => assert.equal(loc({ location: f }).inIndia, true, f));
  assert.equal(loc({ location: 'Bangalore' }).city, 'Bengaluru');
  assert.equal(loc({ location: 'Gurgaon' }).city, 'Gurugram');
  assert.equal(loc({ location: 'Bombay' }).city, 'Mumbai');
  assert.equal(loc({ location: 'Calcutta' }).city, 'Kolkata');
});

test('INDIAN CITIES: diacritics and case do not matter', () => {
  assert.equal(loc({ location: 'BENGALURU' }).inIndia, true);
  assert.equal(loc({ location: 'Bengalūru' }).inIndia, true);
});

test('INDIAN CITIES: the alias table has no duplicate alias across cities', () => {
  const seen = new Map();
  for (const [canon, aliases] of Object.entries(INDIAN_CITIES)) {
    aliases.forEach((a) => { assert.ok(!seen.has(a), `${a} in ${canon} and ${seen.get(a)}`); seen.set(a, canon); });
  }
});

test('NOT INDIA: look-alikes and ambiguous names are rejected', () => {
  assert.equal(scope('Indiana, USA'), 'other-location');
  assert.equal(scope('Kochi, Japan'), 'other-location');
  assert.equal(scope('Hyderabad, Pakistan'), 'other-location');
  assert.equal(scope('Berlin, Germany'), 'other-location');
  assert.equal(scope('Zurich'), 'other-location');
  assert.equal(scope('Singapore'), 'other-location');
  assert.equal(scope('Dubai, UAE'), 'other-location');
  assert.equal(scope('Remote in Indianapolis'), 'remote-unspecified'); // not India; no region named
});

test('NOT INDIA: the bare word "in" is never read as the country code', () => {
  assert.equal(loc({ location: 'Engineer in Berlin' }).inIndia, false);
  assert.equal(loc({ location: 'Work in office' }).inIndia, false);
});

test('explicit India beats a conflicting country word; city names alone do not', () => {
  assert.equal(loc({ location: 'India, Singapore' }).inIndia, true);
  assert.equal(loc({ location: 'Mumbai, Singapore' }).inIndia, false);
});

test('INDIA REMOTE: remote is India-eligible only when India is actually named', () => {
  assert.equal(scope('Remote - India', true), 'india-remote');
  assert.equal(scope('India (Remote)', false), 'india-remote');
  assert.equal(scope('Remote, Bengaluru', true), 'india-remote');
  assert.equal(scope('Remote (India, Singapore, UK)', true), 'india-remote');
  assert.equal(loc({ location: 'Remote - India', remote: true }).indiaRemoteEligible, true);
  assert.equal(loc({ location: 'Chennai / Remote' }).scope, 'india-remote');
});

test('WORLDWIDE: "Worldwide"/"Anywhere" is NOT treated as confirmed India eligibility', () => {
  for (const w of ['Worldwide', 'Anywhere', 'Remote - Worldwide', 'Global', 'Work from anywhere']) {
    const r = loc({ location: w, remote: true });
    assert.equal(r.scope, 'worldwide-remote', w);
    assert.equal(r.indiaRemoteEligible, false, w);
    assert.equal(r.inIndia, false, w);
  }
});

test('REMOTE RESTRICTED: remote limited to other regions is not India eligible', () => {
  for (const r of ['Remote, USA', 'Europe', 'Remote (EU)', 'APAC', 'Remote - Asia', 'Remote in Germany', 'North America', 'UK only']) {
    const res = loc({ location: r, remote: true });
    assert.equal(res.scope, 'remote-restricted', r);
    assert.equal(res.indiaRemoteEligible, false, r);
  }
});

test('MISSING LOCATION: handled as its own state, never as India or not-India', () => {
  assert.equal(scope('', false), 'unknown');
  assert.equal(scope(undefined, false), 'unknown');
  assert.equal(scope(null, false), 'unknown');
  assert.equal(scope('   ', false), 'unknown');
  assert.equal(scope('', true), 'remote-unspecified');
  assert.equal(scope('Remote', true), 'remote-unspecified');
  for (const s of ['unknown', 'remote-unspecified']) {
    const r = s === 'unknown' ? loc({}) : loc({ remote: true });
    assert.equal(r.inIndia, false);
    assert.equal(r.indiaRemoteEligible, false);
  }
});

test('STRUCTURED HINTS: Adzuna-style area hierarchy and India-scoped queries', () => {
  const r = loc({ location: 'Bengaluru, Karnataka', areaHint: ['India', 'Karnataka', 'Bengaluru'], countryHint: 'IN' });
  assert.equal(r.scope, 'india');
  assert.equal(r.city, 'Bengaluru');
  // India-scoped search with no location text is still India, and says why
  const bare = loc({ location: '', countryHint: 'IN' });
  assert.equal(bare.inIndia, true);
  assert.match(bare.evidence, /India-only search/);
  // ...but a stated foreign country is trusted over the market hint
  assert.equal(loc({ location: 'Dubai, UAE', countryHint: 'IN' }).inIndia, false);
});

test('UNRECOGNISED Indian town is reported honestly as "other-location" with the reason', () => {
  const r = loc({ location: 'Bhilai' });
  assert.equal(r.scope, 'other-location');
  assert.match(r.evidence, /does not name India or a recognised Indian city/);
});

test('NEVER INFERRED FROM THE COMPANY NAME', () => {
  const j = classifyJob({ title: 'Software Engineer', company: 'Bangalore Systems India Pvt Ltd', location: 'Berlin', remote: false, description: '', tags: [] });
  assert.equal(j.inIndia, false);
  assert.equal(j.locationScope, 'other-location');
  const k = classifyJob({ title: 'Software Engineer', company: 'Acme GmbH', location: 'Pune', remote: false, description: '', tags: [] });
  assert.equal(k.inIndia, true);
});

test('NEVER INFERRED FROM THE DESCRIPTION: "India" in the description does not make a job Indian', () => {
  const j = classifyJob({ title: 'Engineer', location: 'Berlin', remote: false, description: 'We have an office in Bengaluru, India too.', tags: [] });
  assert.equal(j.inIndia, false);
});

test('evidence text is always provided', () => {
  for (const l of ['Pune', 'Remote', '', 'Berlin', 'Worldwide', 'Europe']) assert.ok(loc({ location: l, remote: /remote|world|europe/i.test(l) }).evidence.length > 10, l);
});
