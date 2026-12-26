// Exercises admin-worker/worker.js against an in-memory fake of the GitHub
// API, so it runs in CI with no token. Run from inside tests/:
//   node admin-worker.js
const path = require('path');
const { pathToFileURL } = require('url');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? '  ok  ' : '  ✗   ') + name + (ok || detail === undefined ? '' : '  (' + JSON.stringify(detail) + ')'));
}

// ─── Fake GitHub ─────────────────────────────────────────────────────────────
let n = 0;
const id = () => 'sha' + (++n);
const blobs = {}, trees = {}, commits = {}, refs = {}, pulls = [], comments = [], pushes = [];
function makeTree(files) { const s = id(); trees[s] = files; return s; }
function makeCommit(files, parent, message) { const s = id(); commits[s] = { tree: makeTree(files), parent, message }; return s; }
function filesAt(ref) { const c = commits[refs[ref]]; return c ? trees[c.tree] : null; }
const INITIAL = '// header\nwindow.SC_CONTENT = {};\n';
const initBlob = id(); blobs[initBlob] = Buffer.from(INITIAL).toString('base64');
refs.main = makeCommit({ 'content.js': initBlob }, null, 'init');

function respond(status, body, raw) {
  if (raw !== undefined) return new Response(raw, { status });
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const method = opts.method || 'GET';
  if (u.hostname === 'script.google.com') {
    if (u.searchParams.get('key') !== global.ANALYTICS_KEY) return respond(200, { error: 'not allowed' });
    return respond(200, { columns: ['ts_server', 'activity_id'], rows: [['2026-12-01T00:00:00.000Z', 'beach']] });
  }
  if (u.hostname === 'ntfy.sh') { pushes.push({ title: opts.headers.Title, click: opts.headers.Click }); return respond(200, {}); }
  const body = opts.body ? JSON.parse(opts.body) : null;
  const p = u.pathname.replace('/repos/threshold-00/salty-cowboy', '');
  const accept = (opts.headers || {}).Accept || '';
  let m;
  if (method === 'GET' && p === '/pulls') {
    return respond(200, pulls.filter(x => x.state === 'open' && 'threshold-00:' + x.head === u.searchParams.get('head')).map(x => ({ number: x.number, html_url: x.html_url })));
  }
  if (method === 'POST' && p === '/pulls') { const pr = { number: pulls.length + 1, html_url: 'https://github.com/pr/' + (pulls.length + 1), head: body.head, state: 'open', body: body.body }; pulls.push(pr); return respond(201, pr); }
  if (method === 'PATCH' && (m = p.match(/^\/pulls\/(\d+)$/))) { pulls[m[1] - 1].state = body.state; return respond(200, {}); }
  if (method === 'POST' && (m = p.match(/^\/issues\/(\d+)\/comments$/))) { comments.push(body.body); return respond(201, {}); }
  if (method === 'GET' && (m = p.match(/^\/git\/ref\/heads\/(.+)$/))) return refs[m[1]] ? respond(200, { object: { sha: refs[m[1]] } }) : respond(404, {});
  if (method === 'PATCH' && (m = p.match(/^\/git\/refs\/heads\/(.+)$/))) {
    if (!refs[m[1]]) return respond(422, {});
    if (!body.force && commits[body.sha].parent !== refs[m[1]]) return respond(422, {});
    refs[m[1]] = body.sha; return respond(200, {});
  }
  if (method === 'POST' && p === '/git/refs') { refs[body.ref.replace('refs/heads/', '')] = body.sha; return respond(201, {}); }
  if (method === 'DELETE' && (m = p.match(/^\/git\/refs\/heads\/(.+)$/))) { if (!refs[m[1]]) return respond(422, {}); delete refs[m[1]]; return respond(204, null); }
  if (method === 'GET' && (m = p.match(/^\/git\/commits\/(.+)$/))) return respond(200, { tree: { sha: commits[m[1]].tree } });
  if (method === 'POST' && p === '/git/blobs') { const s = id(); blobs[s] = body.encoding === 'base64' ? body.content : Buffer.from(body.content).toString('base64'); return respond(201, { sha: s }); }
  if (method === 'POST' && p === '/git/trees') { const files = { ...trees[body.base_tree] }; for (const t of body.tree) files[t.path] = t.sha; return respond(201, { sha: makeTree(files) }); }
  if (method === 'POST' && p === '/git/commits') { const s = id(); commits[s] = { tree: body.tree, parent: body.parents[0], parents: body.parents, message: body.message }; return respond(201, { sha: s }); }
  if (method === 'GET' && (m = p.match(/^\/git\/trees\/(.+)$/))) return respond(200, { tree: Object.entries(trees[m[1]]).map(([path, sha]) => ({ path, sha, type: 'blob', mode: '100644' })) });
  if (method === 'PUT' && (m = p.match(/^\/contents\/(.+)$/))) {
    const files = filesAt(body.branch);
    if ((files[m[1]] || undefined) !== body.sha) return respond(409, {});
    const b = id(); blobs[b] = body.content;
    refs[body.branch] = makeCommit({ ...files, [m[1]]: b }, refs[body.branch], body.message);
    return respond(200, { content: { sha: b }, commit: { sha: refs[body.branch] } });
  }
  if (method === 'GET' && p === '/contents/apps-script/Code.gs') return respond(200, null, "var ANALYTICS_KEY = '__ANALYTICS_KEY__';\n");
  if (method === 'GET' && (m = p.match(/^\/contents\/(.+)$/))) {
    const files = filesAt(u.searchParams.get('ref'));
    const s = files && files[m[1]];
    if (!s) return respond(404, {});
    if (accept.includes('raw')) return respond(200, null, Buffer.from(blobs[s], 'base64'));
    return respond(200, { sha: s, content: blobs[s] });
  }
  throw new Error('fake GitHub has no route for ' + method + ' ' + p);
};

const env = {
  REPO: 'threshold-00/salty-cowboy', BASE_BRANCH: 'main', DRAFT_BRANCH: 'content-draft',
  SITE_URL: 'https://book.saltycowboybali.com', ALLOWED_ORIGINS: 'https://book.saltycowboybali.com',
  GITHUB_TOKEN: 'test', EDITORS: 'Simone:horse-pass-1,Chloe:pony-pass-2', SESSION_SECRET: 'a-long-test-secret-value', NTFY_TOPIC: 'sc-test',
  LOG_ENDPOINT: 'https://script.google.com/macros/s/test/exec'
};
// Fake Workers AI: tags the English with the target language, so the tests can see what went where.
const aiCalls = [];
let aiFails = false;
env.AI = { run: async (model, input) => {
  const sys = input.messages[0].content, text = input.messages[1].content;
  const lang = /into Russian/.test(sys) ? 'ru' : /into Indonesian/.test(sys) ? 'id' : '??';
  aiCalls.push({ model, lang, text });
  if (aiFails) throw new Error('AI down');
  return { response: '"[' + lang + '] ' + text + ' \u2014 ok"' };
} };

(async () => {
  const worker = (await import(pathToFileURL(path.join(__dirname, '../admin-worker/worker.js')).href)).default;
  const ORIGIN = 'https://book.saltycowboybali.com';
  const call = async (method, p, body, token, origin = ORIGIN) => {
    const res = await worker.fetch(new Request('https://w.test' + p, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    }), env);
    const ct = res.headers.get('Content-Type') || '';
    return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
  };

  const bad = await call('POST', '/api/login', { password: 'nope' });
  check('wrong password is refused', bad.status === 401, bad.status);
  const login = await call('POST', '/api/login', { password: 'horse-pass-1' });
  check('right password logs Simone in', login.status === 200 && login.body.editor === 'Simone', login.body);
  const token = login.body.token;
  check('CORS allows the booking site', login.headers.get('Access-Control-Allow-Origin') === ORIGIN);
  const other = await call('POST', '/api/login', { password: 'nope' }, null, 'https://evil.test');
  check('CORS does not allow other sites', other.headers.get('Access-Control-Allow-Origin') === null);

  check('draft needs a login', (await call('GET', '/api/draft')).status === 401);
  check('a forged token is refused', (await call('GET', '/api/draft', null, token.split('.')[0] + '.AAAA')).status === 401);
  const d0 = await call('GET', '/api/draft', null, token);
  check('no draft yet: reads live content, no PR', d0.status === 200 && d0.body.pr === null && JSON.stringify(d0.body.content) === '{}', d0.body);

  const readAt = (ref) => { const f = filesAt(ref); return f && f['content.js'] ? Buffer.from(blobs[f['content.js']], 'base64').toString() : ''; };

  // Text only: straight onto main, no pull request.
  const t1 = await call('POST', '/api/save', { content: { text: { en: { heroSub: 'Live straight away' } } }, uploads: [], summary: 'Hero', baseSha: d0.body.sha }, token);
  check('a text-only save goes live on main with no pull request', t1.status === 200 && t1.body.live === true && t1.body.pr === null && pulls.length === 0, t1.body);
  check('main content.js holds the new text', readAt('main').includes('"Live straight away"'));
  check('no push notification for text that is already live', pushes.length === 0);
  const dLive = await call('GET', '/api/draft', null, token);
  check('the editor then reads the live text with the right sha', dLive.body.pr === null && dLive.body.sha === t1.body.sha && dLive.body.content.text.en.heroSub === 'Live straight away');

  // Text and a photo together: both live on main in one commit, no pull request (ADMIN-ALL-LIVE).
  const content = { text: { en: { heroSub: 'Live straight away', descs: { beach: 'New beach text' } } }, photos: { activities: { beach: { image: 'images/uploads/beach-a1.jpg' } } } };
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const mainBefore = refs.main;
  const s1 = await call('POST', '/api/save', { content, uploads: [{ name: 'beach-a1.jpg', base64: jpg }], summary: 'New beach text', baseSha: dLive.body.sha }, token);
  check('a photo save goes live with no pull request', s1.status === 200 && s1.body.live === true && s1.body.pr === null && pulls.length === 0, s1.body);
  check('the photo and its text are on main', readAt('main').includes('"New beach text"') && readAt('main').includes('beach-a1.jpg') && !!filesAt('main')['images/uploads/beach-a1.jpg']);
  check('one commit on top of main, naming the editor', commits[refs.main].parent === mainBefore && /Simone/.test(commits[refs.main].message));
  check('no draft branch is made', !refs['content-draft']);
  const img = await call('GET', '/api/draft-file?path=' + encodeURIComponent('images/uploads/beach-a1.jpg'));
  check('the uploaded photo is served', img.status === 200 && img.body.byteLength === 4);
  check('draft-file refuses other paths', (await call('GET', '/api/draft-file?path=content.js')).status === 404);

  const stale = await call('POST', '/api/save', { content, uploads: [], baseSha: d0.body.sha }, token);
  check('a save from a stale page is refused, not overwritten', stale.status === 409, stale.status);

  // Chloe changes text, a price and a rule: all live.
  const chloe = (await call('POST', '/api/login', { password: 'pony-pass-2' })).body.token;
  const d1 = await call('GET', '/api/draft', null, chloe);
  check('Chloe sees Simone\'s live change', d1.body.pr === null && d1.body.content.text.en.descs.beach === 'New beach text');
  const c2 = JSON.parse(JSON.stringify(d1.body.content));
  c2.text.en.heroSub = 'Hi';
  c2.text.en.prices = { beach: ['IDR 1,700,000', 'IDR 2,200,000'] };
  c2.rules = { weightMax: 80 };
  const s2 = await call('POST', '/api/save', { content: c2, uploads: [], summary: 'Hero, price and rule', baseSha: d1.body.sha }, chloe);
  check('text, price and rule all go live', s2.status === 200 && s2.body.pr === null && readAt('main').includes('"Hi"') && readAt('main').includes('1,700,000') && readAt('main').includes('"weightMax": 80') && pulls.length === 0, s2.body);
  check('the photo from before is kept', !!filesAt('main')['images/uploads/beach-a1.jpg']);

  check('data: URLs are refused', (await call('POST', '/api/save', { content: { photos: { categories: { Rides: 'data:image/jpeg;base64,AA' } } }, baseSha: s2.body.sha }, chloe)).status === 400);
  check('bad upload names are refused', (await call('POST', '/api/save', { content: {}, uploads: [{ name: '../index.html', base64: 'AA' }], baseSha: s2.body.sha }, chloe)).status === 400);
  check('unknown top-level keys are refused', (await call('POST', '/api/save', { content: { prices: {} }, baseSha: s2.body.sha }, chloe)).status === 400);

  const d4 = await call('GET', '/api/draft', null, chloe);
  check('the next save is not refused as stale', d4.body.sha === s2.body.sha);
  const headBefore = refs.main;
  const same = await call('POST', '/api/save', { content: d4.body.content, uploads: [], baseSha: d4.body.sha }, chloe);
  check('saving with nothing changed makes no commit', same.status === 200 && same.body.live === false && refs.main === headBefore);

  // An older draft pull request (from before everything went live) is folded in and closed on the next save.
  refs['content-draft'] = refs.main;
  pulls.push({ number: 1, html_url: 'https://github.com/pr/1', head: 'content-draft', state: 'open', body: '' });
  const s5 = await call('POST', '/api/save', { content: { ...d4.body.content, text: { en: { ...d4.body.content.text.en, heroSub: 'Again' } } }, uploads: [], baseSha: d4.body.sha }, chloe);
  check('an old draft PR is closed and its branch deleted', s5.status === 200 && s5.body.pr === null && pulls[0].state === 'closed' && !refs['content-draft'] && readAt('main').includes('"Again"'), s5.body);
  const disc = await call('POST', '/api/discard', null, chloe);
  check('discard with nothing waiting is harmless', disc.status === 200);
  const d2 = await call('GET', '/api/draft', null, token);
  check('the editor sees live content', d2.body.pr === null && d2.body.content.text.en.heroSub === 'Again');

  // Bahasa and Russian follow the English (ADMIN-AUTO-TRANSLATE).
  const readContent = () => { const t = readAt('main'); return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); };
  let dt = await call('GET', '/api/draft', null, token);
  const tc = JSON.parse(JSON.stringify(dt.body.content));
  tc.text.en.descs = { ...(tc.text.en.descs || {}), insta: 'Our longest ride.' };
  tc.text.id = { heroSub: 'client id text ignored' };
  aiCalls.length = 0;
  let st = await call('POST', '/api/save', { content: tc, uploads: [], baseSha: dt.body.sha }, token);
  let lc = readContent();
  check('a changed English line is translated into Bahasa and Russian', st.status === 200 && st.body.translated === 'ok' && lc.text.id.descs.insta.startsWith('[id] Our longest ride.') && lc.text.ru.descs.insta.startsWith('[ru] Our longest ride.'), st.body);
  check('only the changed line is sent to the translator, once per language', aiCalls.length === 2 && aiCalls.every(c => c.text === 'Our longest ride.' && /llama/.test(c.model)));
  check('quotes and long dashes are cleaned out of a translation', !/["\u2014\u2013]/.test(lc.text.id.descs.insta) && lc.text.id.descs.insta.endsWith(', ok'));
  check('the admin page cannot overwrite Bahasa or Russian directly', lc.text.id.heroSub !== 'client id text ignored');
  // Simone's own Bahasa, put in by hand, stays while its English is untouched.
  lc.text.id.descs.whisper = 'Teks Simone sendiri';
  const fsha = filesAt('main')['content.js'];
  blobs[fsha] = Buffer.from('window.SC_CONTENT = ' + JSON.stringify(lc, null, 2) + ';\n').toString('base64');
  dt = await call('GET', '/api/draft', null, token);
  const tc2 = JSON.parse(JSON.stringify(dt.body.content));
  tc2.text.en.heroSub = 'New line';
  aiCalls.length = 0;
  st = await call('POST', '/api/save', { content: tc2, uploads: [], baseSha: dt.body.sha }, token);
  lc = readContent();
  check('untouched lines keep their Bahasa, including hand-written text', st.body.translated === 'ok' && lc.text.id.descs.whisper === 'Teks Simone sendiri' && lc.text.id.descs.insta.startsWith('[id] Our longest ride.') && aiCalls.length === 2);
  // A photo-only save translates nothing.
  dt = await call('GET', '/api/draft', null, token);
  aiCalls.length = 0;
  st = await call('POST', '/api/save', { content: { ...dt.body.content, photos: { categories: { Rides: 'images/uploads/t.jpg' } } }, uploads: [{ name: 't.jpg', base64: jpg }], baseSha: dt.body.sha }, token);
  check('a save with no English change translates nothing', st.body.translated === 'none' && aiCalls.length === 0);
  // Putting English back to the default drops the Bahasa and Russian override too.
  dt = await call('GET', '/api/draft', null, token);
  const tc3 = JSON.parse(JSON.stringify(dt.body.content)); delete tc3.text.en.descs.insta;
  st = await call('POST', '/api/save', { content: tc3, uploads: [], baseSha: dt.body.sha }, token);
  lc = readContent();
  check('English back to default removes its Bahasa and Russian', !(lc.text.id.descs && lc.text.id.descs.insta) && !(lc.text.ru.descs && lc.text.ru.descs.insta) && lc.text.id.descs.whisper === 'Teks Simone sendiri');
  // A broken translator never costs a save.
  dt = await call('GET', '/api/draft', null, token);
  const tc4 = JSON.parse(JSON.stringify(dt.body.content)); tc4.text.en.heroSub = 'Even newer';
  aiFails = true;
  st = await call('POST', '/api/save', { content: tc4, uploads: [], baseSha: dt.body.sha }, token);
  aiFails = false;
  lc = readContent();
  check('if translation fails the English still saves and the old Bahasa stays', st.status === 200 && st.body.translated === 'failed' && lc.text.en.heroSub === 'Even newer' && lc.text.id.heroSub.startsWith('[id] New line'));
  // The heading: an empty heroTitle2 is copied, not translated.
  dt = await call('GET', '/api/draft', null, token);
  const tc5 = JSON.parse(JSON.stringify(dt.body.content)); tc5.text.en.heroTitle1 = 'Book your ride'; tc5.text.en.heroTitle2 = '';
  aiCalls.length = 0;
  st = await call('POST', '/api/save', { content: tc5, uploads: [], baseSha: dt.body.sha }, token);
  lc = readContent();
  check('the whole heading is translated and the empty half stays empty', lc.text.ru.heroTitle1.startsWith('[ru] Book your ride') && lc.text.ru.heroTitle2 === '' && lc.text.id.heroTitle2 === '' && aiCalls.length === 2);

  // Analytics
  check('analytics needs a login', (await call('GET', '/api/analytics')).status === 401);
  const a0 = await call('GET', '/api/analytics', null, token);
  check('before the setup code is pasted, analytics asks for setup', a0.status === 200 && a0.body.setup === true, a0.body);
  check('only Ro can get the setup code', (await call('GET', '/api/analytics-setup', null, token)).status === 403);
  env.EDITORS += ',Ro:ro-pass-3';
  const ro = (await call('POST', '/api/login', { password: 'ro-pass-3' })).body.token;
  const setup = await call('GET', '/api/analytics-setup', null, ro);
  const m = /ANALYTICS_KEY = '([^']+)'/.exec(setup.body.code || '');
  check('the setup code has the key filled in', setup.status === 200 && m && m[1].length > 20 && m[1] !== '__ANALYTICS_KEY__', setup.body);
  global.ANALYTICS_KEY = m && m[1];
  const a1 = await call('GET', '/api/analytics', null, token);
  check('after setup, analytics returns the log rows', a1.status === 200 && a1.body.rows.length === 1 && a1.body.rows[0][1] === 'beach', a1.body);
  env.EDITORS = 'Simone:horse-pass-1,Chloe:pony-pass-2';

  const removed = await call('GET', '/api/draft', null, token);
  env.EDITORS = 'Chloe:pony-pass-2';
  check('removing an editor from EDITORS ends their session', (await call('GET', '/api/draft', null, token)).status === 401 && removed.status === 200);

  const failed = results.filter(r => !r.ok);
  console.log(`Passed: ${results.length - failed.length} / ${results.length}`);
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
