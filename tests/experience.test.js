const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyLevels: lv, parseExperienceYears, isSoftwareRelevant } = require('../services/experienceLevel');

const levels = (title, description = '', extra = {}) => lv({ title, description, ...extra }).levels;

test('TITLE: each requested label is detected from real title wording', () => {
  assert.ok(levels('Software Developer Intern').includes('software-developer-intern'));
  assert.ok(levels('SDE Intern').includes('sde-intern'));
  assert.ok(levels('SDE Intern').includes('software-developer-intern'));
  assert.ok(levels('Software Development Engineer Intern').includes('sde-intern'));
  assert.ok(levels('Backend Engineering Internship').includes('software-developer-intern'));
  assert.ok(levels('Graduate Engineer Trainee').includes('graduate-trainee'));
  assert.ok(levels('Graduate Engineer Trainee - Software').includes('graduate-trainee'));
  assert.ok(levels('Software Engineer Trainee').includes('graduate-trainee'));
  assert.ok(levels('Trainee Software Developer').includes('graduate-trainee'));
  assert.ok(levels('GET - Software').includes('graduate-trainee'));
  assert.ok(levels('Junior Software Developer').includes('junior-developer'));
  assert.ok(levels('Jr. Backend Developer').includes('junior-developer'));
  assert.ok(levels('Associate Software Engineer').includes('associate-engineer'));
  assert.ok(levels('Software Developer - Freshers').includes('fresher'));
  assert.ok(levels('Entry Level Python Developer').includes('entry-level'));
  assert.ok(levels('Graduate Software Engineer').includes('entry-level'));
  assert.ok(levels('Software Engineer (2026 Batch)').includes('fresher'));
});

test('NO INVENTED LABELS: ordinary postings stay unclassified', () => {
  assert.deepEqual(levels('Software Engineer', 'Build APIs with Node.js and MongoDB.'), []);
  assert.deepEqual(levels('Full Stack Developer', 'React, Node.js, 3+ years experience.'), []);
  assert.deepEqual(levels('Backend Developer'), []);
});

test('NO FALSE POSITIVES from look-alike words', () => {
  assert.deepEqual(levels('Internal Tools Engineer'), []); // "internal" is not "intern"
  assert.deepEqual(levels('International Payments Developer'), []);
  assert.ok(!levels('Marketing Intern').includes('software-developer-intern')); // not a dev role
  assert.ok(!levels('Associate Director of Sales').includes('associate-engineer'));
  assert.deepEqual(levels('Forget Me Not Engineer'), []); // "GET" must be a whole upper-case word
});

test('SENIORITY: a senior-level title is never labelled entry-level, from title, tags or description', () => {
  assert.deepEqual(levels('Senior Associate Software Engineer'), []);
  assert.deepEqual(levels('Senior Junior Developer'), []);
  assert.deepEqual(levels('Lead Software Developer Intern Programme'), []);
  assert.deepEqual(levels('Associate Director, Engineering'), []);
  assert.deepEqual(levels('Senior Software Engineer', 'We also mentor freshers.'), []);
  assert.deepEqual(lv({ title: 'Senior Backend Developer', tags: ['junior'] }).levels, []);
});

test('DESCRIPTION: explicit fresher/entry wording is used when the title is not senior', () => {
  const a = lv({ title: 'Software Developer', description: 'Freshers welcome. Join our team.' });
  assert.ok(a.levels.includes('fresher'));
  assert.match(a.evidence.join(' '), /description/);
  assert.ok(levels('Software Developer', 'Experience: 0-1 years').includes('fresher'));
  assert.ok(levels('Software Developer', 'This is an entry-level role.').includes('entry-level'));
  assert.ok(levels('Software Developer', 'Open to 0-2 years of experience.').includes('entry-level'));
  assert.ok(levels('Software Developer', 'No prior experience required.').includes('fresher'));
  assert.ok(levels('Software Developer', '2026 batch graduates can apply.').includes('fresher'));
});

test('DESCRIPTION: suppressed for senior titles and when 2+ years are required', () => {
  assert.deepEqual(levels('Senior Developer', 'freshers welcome'), []);
  assert.deepEqual(levels('Lead Engineer', 'entry-level friendly'), []);
  assert.deepEqual(levels('Software Developer', 'Freshers welcome. Requires 3+ years of experience.'), []);
  assert.deepEqual(levels('Software Developer', '2-4 years of experience. entry level mentoring.'), []);
});

test('DESCRIPTION: explicit "freshers need not apply" is respected', () => {
  assert.deepEqual(levels('Software Developer', 'Freshers need not apply.'), []);
  assert.deepEqual(levels('Software Developer', 'Not for freshers.'), []);
});

test('DESCRIPTION: "internship"/"junior" in body text alone never labels a job', () => {
  assert.deepEqual(levels('Software Engineer', 'Internship experience is a plus. You will mentor junior developers.'), []);
});

test('JOB TYPES / TAGS from the source count as evidence', () => {
  assert.ok(lv({ title: 'Software Developer', jobTypes: ['Internship'] }).levels.includes('software-developer-intern'));
  assert.ok(lv({ title: 'Backend Developer', tags: ['junior'] }).levels.includes('junior-developer'));
  assert.ok(lv({ title: 'Developer', tags: ['entry level'] }).levels.includes('entry-level'));
  assert.deepEqual(lv({ title: 'Cook', jobTypes: ['Internship'] }).levels, []);
});

test('evidence names where each label came from', () => {
  const r = lv({ title: 'Software Developer Intern', description: '' });
  assert.ok(r.evidence.some((e) => /title/.test(e)));
});

test('parseExperienceYears', () => {
  assert.equal(parseExperienceYears('3-5 years of experience'), 3);
  assert.equal(parseExperienceYears('5+ years experience in Node'), 5);
  assert.equal(parseExperienceYears('minimum 2 years'), 2);
  assert.equal(parseExperienceYears('0-1 years'), 0);
  assert.equal(parseExperienceYears('great team'), null);
});

test('NON-SOFTWARE engineering and business roles never get developer labels', () => {
  assert.deepEqual(levels('Mechanical Engineer Intern'), []);
  assert.deepEqual(levels('Business Development Intern'), []);
  assert.deepEqual(levels('Junior Mechanical Engineer'), []);
  assert.deepEqual(levels('Associate Engineer - Civil'), []);
  assert.ok(levels('Junior Data Engineer').includes('junior-developer'));
  assert.ok(levels('Associate Software Engineer').includes('associate-engineer'));
});

test('isSoftwareRelevant: a generic title needs software wording in the description', () => {
  assert.equal(isSoftwareRelevant({ title: 'Graduate Engineer Trainee', description: 'Software development trainee programme' }), true);
  assert.equal(isSoftwareRelevant({ title: 'Graduate Engineer Trainee', description: 'Plant operations and maintenance' }), false);
  assert.equal(isSoftwareRelevant({ title: 'Mechanical Engineer Intern' }), false);
});

test('isSoftwareRelevant gates entry-level labels to tech roles', () => {
  assert.equal(isSoftwareRelevant({ title: 'Graduate Engineer Trainee - Software' }), true);
  assert.equal(isSoftwareRelevant({ title: 'Marketing Trainee' }), false);
  assert.equal(isSoftwareRelevant({ title: 'Trainee', tags: ['Python'] }), true);
});
