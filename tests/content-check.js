// Checks content.js, the file the admin page writes (29 Nov 2026 ADMIN-EDITOR).
// CI runs this on every pull request, so a draft from /admin/ shows a red
// cross before Ro merges it if anything in it would break the live page.
// Run from inside tests/:  node content-check.js
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const problems = [];

const text = fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8');
const marker = 'window.SC_CONTENT =';
let content = null;
if (!text.includes(marker)) problems.push('content.js does not set window.SC_CONTENT');
else {
  try {
    content = JSON.parse(text.slice(text.indexOf('{', text.indexOf(marker)), text.lastIndexOf('}') + 1));
  } catch (e) { problems.push('content.js is not valid JSON: ' + e.message); }
}

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const list = name => JSON.parse(html.match(new RegExp('const ' + name + ' = (\\[[^\\]]*\\]);'))[1]);
const TEXT_KEYS = list('EDITABLE_TEXT_KEYS');
const TEXT_MAPS = list('EDITABLE_TEXT_MAPS');
const IDS = Object.keys(JSON.parse('{' + html.match(/const ACTIVITY_SLUGS = \{([^}]*)\}/)[1].replace(/(\w+):/g, '"$1":') + '}'));
const CATS = ['Rides', 'Photoshoots', 'Lessons'];

function checkText(where, v) {
  if (typeof v !== 'string') return problems.push(where + ' is not text');
  if (v.includes('\u2014')) problems.push(where + ' has a long dash (house style: comma or full stop)');
  if (v.length > 5000) problems.push(where + ' is over 5000 characters, the engine ignores it');
}
function checkImage(where, v) {
  if (typeof v !== 'string' || !/^images\/[a-z0-9_\/-]+\.(jpe?g|png|webp|avif)$/i.test(v) || v.includes('..')) return problems.push(where + ' is not an images/ path: ' + v);
  if (!fs.existsSync(path.join(ROOT, v))) problems.push(where + ' points at a missing file: ' + v);
}

if (content) {
  for (const k of Object.keys(content)) if (k !== 'text' && k !== 'photos' && k !== 'rules' && k !== 'times' && k !== 'setup') problems.push('unknown section "' + k + '"');
  // Rules for all rides (20 Dec 2026 ADMIN-RULES): same limits as cleanRules in index.html,
  // which ignores the whole rules object if any of these fail.
  if (content.rules !== undefined) {
    const D = { weightMax: 78, heavyFrom: 70, maxHeavy: 2, maxRiders: 5 };
    const r = { ...D };
    for (const k of Object.keys(content.rules || {})) {
      if (!(k in D)) problems.push('unknown rule "' + k + '"');
      else if (!Number.isInteger(content.rules[k])) problems.push('rule ' + k + ' is not a whole number');
      else r[k] = content.rules[k];
    }
    if (!(r.weightMax >= 40 && r.weightMax <= 150)) problems.push('max rider weight must be 40 to 150kg');
    if (!(r.heavyFrom >= 30 && r.heavyFrom <= r.weightMax)) problems.push('heavier riders must start at or below the max weight');
    if (!(r.maxRiders >= 1 && r.maxRiders <= 10)) problems.push('riders per ride must be 1 to 10');
    if (!(r.maxHeavy >= 0 && r.maxHeavy <= r.maxRiders)) problems.push('heavier riders per booking must be 0 to the riders per ride');
  }
  // Start times (26 Dec 2026 CLAUDE-CONNECTOR): same limits as cleanTimes in index.html.
  // Activities, session lengths, opening days and course schedule (26 Dec 2026 CONNECTOR-SETUP):
  // the page itself says what it would refuse.
  const DURATIONS = { ...JSON.parse(fs.readFileSync(path.join(ROOT, 'admin-worker/defaults.json'), 'utf8')).durations };
  if (content.setup !== undefined) {
    const { JSDOM, VirtualConsole } = require('jsdom');
    const { window } = new JSDOM(html, { url: 'https://book.saltycowboybali.com/?preview=1', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
    problems.push(...Array.from(window.SC_ENGINE.setupProblems(content)));
    for (const k of Object.keys(content.setup)) if (!['activities', 'opening', 'course'].includes(k)) problems.push('unknown setup "' + k + '"');
    for (const [id, a] of Object.entries(content.setup.activities || {})) {
      if (/^new_[a-z0-9_]+$/.test(id)) IDS.push(id);
      if (a.durations) DURATIONS[id] = a.durations;
    }
    window.close();
  }
  for (const [id, byDur] of Object.entries(content.times || {})) {
    if (!DURATIONS[id] || id === 'whisper') { problems.push('times for "' + id + '" cannot be set'); continue; }
    for (const [d, list] of Object.entries(byDur)) {
      if (!DURATIONS[id].includes(d)) problems.push('times for ' + id + ' name an unknown length "' + d + '"');
      if (!Array.isArray(list) || !list.length || list.length > 12 || !list.every(t => /^(1[0-2]|[1-9]):[0-5]\d(am|pm)$/.test(t))) problems.push('times for ' + id + ' ' + d + ' are not a list like "8:30am"');
    }
  }
  for (const [lang, o] of Object.entries(content.text || {})) {
    if (!['en', 'id', 'ru'].includes(lang)) { problems.push('unknown language ' + lang); continue; }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'prices' && lang === 'en') {
        for (const [id, list] of Object.entries(v)) {
          if (!IDS.includes(id)) problems.push('prices for unknown activity "' + id + '"');
          if (!Array.isArray(list)) { problems.push('prices for ' + id + ' is not a list'); continue; }
          list.forEach((pv, i) => { if (typeof pv !== 'string' || !/^IDR \d{1,3}(,\d{3})*$/.test(pv)) problems.push('price ' + (i + 1) + ' for ' + id + ' is not like "IDR 1,600,000": ' + pv); });
        }
      } else if (TEXT_KEYS.includes(k)) checkText(lang + '.' + k, v);
      else if (TEXT_MAPS.includes(k)) {
        for (const [id, s] of Object.entries(v)) {
          if (!(k === 'categories' ? CATS : IDS).includes(id)) problems.push(lang + '.' + k + ' names an unknown "' + id + '"');
          checkText(lang + '.' + k + '.' + id, s);
        }
      } else problems.push(lang + '.' + k + ' is not an editable text');
    }
  }
  const photos = content.photos || {};
  for (const [id, p] of Object.entries(photos.activities || {})) {
    if (!IDS.includes(id)) problems.push('photos for unknown activity "' + id + '"');
    if (p.image !== undefined) checkImage(id + ' card photo', p.image);
    if (p.imagePosition !== undefined && !/^(left|center|right)( \d{1,3}%)?$/.test(p.imagePosition)) problems.push(id + ' photo position is not valid: ' + p.imagePosition);
    if (p.gallery !== undefined) (Array.isArray(p.gallery) ? p.gallery : [null]).forEach((g, i) => checkImage(id + ' gallery ' + (i + 1), g));
  }
  for (const [c, v] of Object.entries(photos.categories || {})) {
    if (!CATS.includes(c)) problems.push('photo for unknown category "' + c + '"');
    checkImage(c + ' category photo', v);
  }
}

if (problems.length) {
  console.log('content.js problems:');
  problems.forEach(p => console.log('  ✗ ' + p));
  process.exit(1);
}
console.log('content.js OK (' + (content && Object.keys(content).length ? 'has overrides' : 'no overrides') + ')');
