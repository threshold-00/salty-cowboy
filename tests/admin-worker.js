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

  // Text and a photo together: text live, photo waits for Ro.
  const content = { text: { en: { heroSub: 'Live straight away', descs: { beach: 'New beach text' } } }, photos: { activities: { beach: { image: 'images/uploads/beach-a1.jpg' } } } };
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const s1 = await call('POST', '/api/save', { content, uploads: [{ name: 'beach-a1.jpg', base64: jpg }], summary: 'New beach text', baseSha: dLive.body.sha }, token);
  check('a photo save opens a pull request', s1.status === 200 && s1.body.pr && s1.body.pr.number === 1, s1.body);
  check('the text in the same save went live', s1.body.live === true && readAt('main').includes('"New beach text"'));
  check('the photo is not on main', !readAt('main').includes('beach-a1.jpg') && !filesAt('main')['images/uploads/beach-a1.jpg']);
  const draftFiles = filesAt('content-draft');
  check('photo committed to images/uploads on the draft branch', !!draftFiles['images/uploads/beach-a1.jpg']);
  const written = readAt('content-draft');
  check('draft content.js holds the photo and the text', written.includes('window.SC_CONTENT = {') && written.includes('"New beach text"') && written.includes('beach-a1.jpg'));
  check('the draft is built on top of main', commits[refs['content-draft']].parent === refs.main);
  check('commit message names the editor', /Simone/.test(commits[refs['content-draft']].message));
  check('PR body has the preview link', pulls[0].body.includes('https://book.saltycowboybali.com/?preview=draft'));
  check('push notification sent for the photo', pushes.length === 1 && pushes[0].click === 'https://github.com/pr/1');

  const pub = await call('GET', '/api/draft-public');
  check('public draft read returns the draft', pub.body.source === 'draft' && pub.body.content.text.en.descs.beach === 'New beach text');
  const img = await call('GET', '/api/draft-file?path=' + encodeURIComponent('images/uploads/beach-a1.jpg'));
  check('draft photo is served', img.status === 200 && img.body.byteLength === 4);
  check('draft-file refuses other paths', (await call('GET', '/api/draft-file?path=content.js')).status === 404);

  const stale = await call('POST', '/api/save', { content, uploads: [], baseSha: d0.body.sha }, token);
  check('a save from a stale page is refused, not overwritten', stale.status === 409, stale.status);

  // Chloe changes text and a price while the photo is waiting.
  const chloe = (await call('POST', '/api/login', { password: 'pony-pass-2' })).body.token;
  const d1 = await call('GET', '/api/draft', null, chloe);
  check('Chloe sees Simone\'s draft', d1.body.pr && d1.body.content.text.en.descs.beach === 'New beach text');
  const c2 = JSON.parse(JSON.stringify(d1.body.content));
  c2.text.en.heroSub = 'Hi';
  c2.text.en.prices = { beach: ['IDR 1,700,000', 'IDR 2,200,000'] };
  const s2 = await call('POST', '/api/save', { content: c2, uploads: [], summary: 'Hero and price', baseSha: d1.body.sha }, chloe);
  check('second save adds to the same PR', s2.status === 200 && s2.body.pr.number === 1 && pulls.length === 1 && comments.some(c => c.includes('Chloe')));
  check('her text went live but her price did not', readAt('main').includes('"Hi"') && !readAt('main').includes('1,700,000'));
  check('the draft keeps Simone\'s photo and adds the price', readAt('content-draft').includes('beach-a1.jpg') && readAt('content-draft').includes('1,700,000') && !!filesAt('content-draft')['images/uploads/beach-a1.jpg']);
  const c3r = JSON.parse(JSON.stringify(c2)); c3r.rules = { weightMax: 80 };
  const sr = await call('POST', '/api/save', { content: c3r, uploads: [], summary: 'Rule', baseSha: s2.body.sha }, chloe);
  check('a rule change waits for Ro and does not go live', sr.status === 200 && sr.body.pr.number === 1 && !readAt('main').includes('weightMax') && readAt('content-draft').includes('"weightMax": 80'), sr.body);
  s2.body.sha = sr.body.sha; delete c2.rules;
  check('the draft still moves forward from its last commit and main', commits[refs['content-draft']].parents.length === 2 && commits[refs['content-draft']].parents[1] === refs.main);

  check('data: URLs are refused', (await call('POST', '/api/save', { content: { photos: { categories: { Rides: 'data:image/jpeg;base64,AA' } } }, baseSha: s2.body.sha }, chloe)).status === 400);
  check('bad upload names are refused', (await call('POST', '/api/save', { content: {}, uploads: [{ name: '../index.html', base64: 'AA' }], baseSha: s2.body.sha }, chloe)).status === 400);
  check('unknown top-level keys are refused', (await call('POST', '/api/save', { content: { prices: {} }, baseSha: s2.body.sha }, chloe)).status === 400);

  // Putting the photo and price back leaves nothing to approve, so the PR closes.
  const c3 = JSON.parse(JSON.stringify(c2));
  delete c3.photos; delete c3.text.en.prices;
  const s4 = await call('POST', '/api/save', { content: c3, uploads: [], summary: 'Undo', baseSha: s2.body.sha }, chloe);
  check('undoing everything that waited closes the PR', s4.status === 200 && s4.body.pr === null && pulls[0].state === 'closed' && !refs['content-draft'], s4.body);
  const d4 = await call('GET', '/api/draft', null, chloe);
  check('and the next save is not refused as stale', d4.body.sha === s4.body.sha);

  const s5 = await call('POST', '/api/save', { content: { ...c3, photos: { categories: { Rides: 'images/uploads/r.jpg' } } }, uploads: [{ name: 'r.jpg', base64: jpg }], baseSha: d4.body.sha }, chloe);
  check('a photo after that starts a fresh PR', s5.status === 200 && s5.body.pr.number === 2);
  const disc = await call('POST', '/api/discard', null, chloe);
  check('discard closes the PR and deletes the branch', disc.status === 200 && pulls[1].state === 'closed' && !refs['content-draft']);
  const d2 = await call('GET', '/api/draft', null, token);
  check('after discard the editor sees live content again, text kept', d2.body.pr === null && d2.body.content.text.en.heroSub === 'Hi' && !d2.body.content.photos);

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
