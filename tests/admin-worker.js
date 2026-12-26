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
const defaultsBlob = id(); blobs[defaultsBlob] = require('fs').readFileSync(path.join(__dirname, '../admin-worker/defaults.json')).toString('base64');
refs.main = makeCommit({ 'content.js': initBlob, 'admin-worker/defaults.json': defaultsBlob }, null, 'init');

function respond(status, body, raw) {
  if (raw !== undefined) return new Response(raw, { status });
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const method = opts.method || 'GET';
  if (u.hostname === 'script.google.com') {
    if (u.searchParams.get('key') !== global.ANALYTICS_KEY) return respond(200, { error: 'not allowed' });
    return respond(200, { columns: ['ts_server', 'activity_id', 'duration', 'dates_iso', 'num_people', 'total_price', 'outcome'], rows: global.LOG_ROWS || [['2026-12-01T00:00:00.000Z', 'beach']] });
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
  if (method === 'GET' && p === '/commits') {
    const out = [];
    for (let c = refs[u.searchParams.get('sha')]; c; c = commits[c].parent) {
      const now = trees[commits[c].tree]['content.js'], was = commits[c].parent && trees[commits[commits[c].parent].tree]['content.js'];
      if (now !== was) out.push({ sha: c, parents: commits[c].parent ? [{ sha: commits[c].parent }] : [], commit: { message: commits[c].message, committer: { date: '2026-12-26T09:00:00Z' } } });
    }
    return respond(200, out.slice(0, +u.searchParams.get('per_page')));
  }
  if (method === 'GET' && p === '/contents/apps-script/Code.gs') return respond(200, null, "var ANALYTICS_KEY = '__ANALYTICS_KEY__';\n");
  if (method === 'GET' && (m = p.match(/^\/contents\/(.+)$/))) {
    const at = u.searchParams.get('ref');
    const files = commits[at] ? trees[commits[at].tree] : filesAt(at);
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

  // ─── Simone's own Claude (26 Dec 2026 CLAUDE-CONNECTOR) ───────────────────
  const crypto2 = require('crypto');
  const B = 'https://w.test', CB = 'https://claude.ai/api/mcp/auth_callback';
  const raw = (method, p, opts = {}) => worker.fetch(new Request(B + p, { method, redirect: 'manual', ...opts }), env);
  const formPost = (p, o) => raw('POST', p, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });
  const r401 = await raw('POST', '/mcp', { body: '{}' });
  const metaUrl = (/resource_metadata="([^"]+)"/.exec(r401.headers.get('WWW-Authenticate')) || [])[1];
  check('Claude without a login is told where to log in', r401.status === 401 && metaUrl === B + '/.well-known/oauth-protected-resource/mcp');
  const rm = await (await raw('GET', new URL(metaUrl).pathname)).json();
  check('the resource is exactly the address Simone adds', rm.resource === B + '/mcp' && rm.authorization_servers[0] === B);
  const as = await (await raw('GET', '/.well-known/oauth-authorization-server')).json();
  check('login metadata offers S256 and registration', as.code_challenge_methods_supported[0] === 'S256' && as.registration_endpoint === B + '/register');
  const reg = async uris => raw('POST', '/register', { body: JSON.stringify({ client_name: 'Claude', redirect_uris: uris }) });
  check('only Claude can register', (await reg(['https://evil.test/cb'])).status === 400 && (await reg([CB, 'https://evil.test/cb'])).status === 400);
  const regRes = await reg([CB]);
  const client = (await regRes.json()).client_id;
  check('Claude can register', regRes.status === 201 && !!client);
  const verifier = 'v'.repeat(50), challenge = crypto2.createHash('sha256').update(verifier).digest('base64url');
  const q = { client_id: client, redirect_uri: CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st"><b>', resource: B + '/mcp' };
  const form = await raw('GET', '/authorize?' + new URLSearchParams(q));
  const formHtml = await form.text();
  check('the login page shows, cannot be framed, and escapes what it was given', form.status === 200 && formHtml.includes('type="password"') && !formHtml.includes('st"><b>') && form.headers.get('X-Frame-Options') === 'DENY');
  const evil = await raw('GET', '/authorize?' + new URLSearchParams({ ...q, redirect_uri: 'https://evil.test/cb' }));
  check('a login is never sent to another address', evil.status === 400 && !evil.headers.get('Location'));
  const noPkce = await raw('GET', '/authorize?' + new URLSearchParams({ ...q, code_challenge: '' }));
  check('a login without PKCE is refused', noPkce.status === 302 && noPkce.headers.get('Location').includes('error=invalid_request'));
  const wrong = await formPost('/authorize', { ...q, password: 'nope' });
  check('a wrong password stays on the page', wrong.status === 401 && (await wrong.text()).includes('That password is not right.'));
  const okLogin = await formPost('/authorize', { ...q, password: 'horse-pass-1' });
  const loc = new URL(okLogin.headers.get('Location'));
  check('the right password goes back to Claude with a code', okLogin.status === 302 && loc.href.startsWith(CB) && loc.searchParams.get('state') === q.state && !loc.href.includes('horse-pass'));
  const code = loc.searchParams.get('code');
  const tok = o => formPost('/token', { grant_type: 'authorization_code', code, redirect_uri: CB, client_id: client, code_verifier: verifier, ...o });
  check('a stolen code is useless without the verifier', (await tok({ code_verifier: 'x'.repeat(50) })).status === 400);
  const t = await (await tok({})).json();
  check('the code becomes a token', !!t.access_token && !!t.refresh_token && t.expires_in === 3600);
  const rt = await (await formPost('/token', { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client })).json();
  check('the token renews itself', !!rt.access_token && !!rt.refresh_token);
  const badRt = await formPost('/token', { grant_type: 'refresh_token', refresh_token: t.access_token, client_id: client });
  check('an access token cannot be used to renew', badRt.status === 400 && (await badRt.json()).error === 'invalid_grant');
  const rpcRaw = (method, params, tk = t.access_token, h = {}) => raw('POST', '/mcp', { headers: { Authorization: 'Bearer ' + tk, 'Content-Type': 'application/json', ...h }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const rpc = async (...a) => (await rpcRaw(...a)).json();
  check('the phone editor login does not work as a Claude login', (await rpcRaw('ping', {}, token)).status === 401);
  check('a Claude login does not work on the phone editor', (await call('GET', '/api/draft', null, t.access_token)).status === 401);
  check('the renewal token does not open the page', (await rpcRaw('ping', {}, t.refresh_token)).status === 401);
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
  check('Claude can start talking', init.result.protocolVersion === '2025-06-18' && !!init.result.instructions);
  check('a newer Claude is told to use the older handshake', (await rpcRaw('tools/list', {}, t.access_token, { 'MCP-Protocol-Version': '2026-07-28' })).status === 400);
  check('notifications get no answer', (await raw('POST', '/mcp', { headers: { Authorization: 'Bearer ' + t.access_token }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })).status === 202);
  const tools = (await rpc('tools/list')).result.tools;
  check('seven tools, and only publish and undo can change the page', tools.length === 7 && tools.filter(x => !x.annotations.readOnlyHint).map(x => x.name).join() === 'publish_changes,undo_last_change');
  const tool = async (name, args) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { err: !!r.isError, text: r.content[0].text }; };
  const codeOf = text => (/confirmation code: (\S+)$/.exec(text) || [])[1];

  const see = await tool('see_booking_page', {});
  check('Claude sees texts, prices, times and rules', ['[descs.beach]', '[prices.beach.1hr]', '[times.masterclass.1hr]', '[rules.weightMax]', '[hero]'].every(x => see.text.includes(x)) && !see.text.includes('times.whisper') && see.text.includes('[visible.dressage]') && !see.text.includes('descs.dressage') && !see.text.includes('undefined'), see.text.slice(0, 300));
  check('it sees live edits, not just the defaults', see.text.includes('IDR 1,700,000') && see.text.includes('Book your ride'));
  const grooming = await tool('see_booking_page', { activity: 'masterclass', translations: true });
  check('one activity, with its translations', grooming.text.includes('Ajak teman gratis') && !grooming.text.includes('descs.beach'));

  const chg = [
    { field: 'times.masterclass.1hr', value: '11am, 10:00 AM' },
    { field: 'prices.masterclass.1hr', value: '1300000' },
    { field: 'descs.masterclass', value: 'Grooming \u2014 mornings only.', indonesian: 'Perawatan, pagi saja.', russian: 'Груминг, только утром.' }
  ];
  const headA = refs.main;
  const pv = await tool('preview_changes', { changes: chg });
  check('a preview shows before and after and publishes nothing', !pv.err && pv.text.includes('Now: 10:00am, 11:00am, 3:00pm') && pv.text.includes('New: 10:00am, 11:00am') && pv.text.includes('New: IDR 1,300,000') && refs.main === headA, pv.text);
  check('long dashes are taken out', pv.text.includes('Grooming, mornings only.') && !pv.text.includes('\u2014'));
  const noCode = await tool('publish_changes', { changes: chg, confirmation_code: 'guess' });
  const other2 = await tool('publish_changes', { changes: [{ ...chg[1], value: '1400000' }], confirmation_code: codeOf(pv.text) });
  check('nothing publishes without the preview of those exact changes', noCode.err && other2.err && refs.main === headA);
  aiCalls.length = 0;
  const pub = await tool('publish_changes', { changes: chg, confirmation_code: codeOf(pv.text), summary: 'Grooming mornings only' });
  lc = readContent();
  check('publishing puts all of it live in one commit', !pub.err && commits[refs.main].parent === headA && lc.times.masterclass['1hr'].join() === '10:00am,11:00am' && lc.text.en.prices.masterclass.join() === 'IDR 1,300,000,IDR 1,875,000', pub.text);
  check('Claude\'s own Bahasa and Russian are used, not the automatic ones', lc.text.id.descs.masterclass === 'Perawatan, pagi saja.' && lc.text.ru.descs.masterclass === 'Груминг, только утром.' && aiCalls.length === 0);
  check('the history names the person and that it came from Claude', commits[refs.main].message === 'Content: Grooming mornings only (Simone, from Claude)');
  check('everything else on the page is untouched', lc.text.id.descs.whisper === 'Teks Simone sendiri' && lc.photos.categories.Rides === 'images/uploads/t.jpg');
  const again = await tool('publish_changes', { changes: chg, confirmation_code: codeOf(pv.text) });
  check('publishing the same thing twice does nothing', again.err && /nothing to change/.test(again.text));

  // The phone editor cannot see start times, so its saves must not lose them.
  dt = await call('GET', '/api/draft', null, token);
  const tc6 = JSON.parse(JSON.stringify(dt.body.content)); delete tc6.times; tc6.text.en.heroSub = 'From the phone';
  await call('POST', '/api/save', { content: tc6, uploads: [], baseSha: dt.body.sha }, token);
  check('a phone editor save keeps the start times', readContent().times.masterclass['1hr'].length === 2 && readContent().text.en.heroSub === 'From the phone');

  const pvStale = await tool('preview_changes', { changes: [{ field: 'heroSub', value: 'A', indonesian: 'B', russian: 'C' }] });
  dt = await call('GET', '/api/draft', null, token);
  const tc7 = JSON.parse(JSON.stringify(dt.body.content)); tc7.text.en.heroSub = 'Changed meanwhile';
  await call('POST', '/api/save', { content: tc7, uploads: [], baseSha: dt.body.sha }, token);
  check('a preview goes stale if someone saves in between', (await tool('publish_changes', { changes: [{ field: 'heroSub', value: 'A', indonesian: 'B', russian: 'C' }], confirmation_code: codeOf(pvStale.text) })).err && readContent().text.en.heroSub === 'Changed meanwhile');

  const publish = async changes => { const v = await tool('preview_changes', { changes }); return v.err ? v : tool('publish_changes', { changes, confirmation_code: codeOf(v.text) }); };
  await publish([{ field: 'descs.masterclass', indonesian: 'Hanya Bahasa.' }]);
  check('the Bahasa can be changed on its own', readContent().text.id.descs.masterclass === 'Hanya Bahasa.' && readContent().text.en.descs.masterclass === 'Grooming, mornings only.');
  await publish([{ field: 'hero', value: 'Come ride with us', indonesian: 'Ayo berkuda', russian: 'Покатайтесь с нами' }]);
  check('the heading is one line in every language', readContent().text.en.heroTitle1 === 'Come ride with us' && readContent().text.en.heroTitle2 === '' && readContent().text.id.heroTitle1 === 'Ayo berkuda' && readContent().text.ru.heroTitle2 === '');
  await publish([{ field: 'times.masterclass.1hr', value: '10:00am, 11:00am, 3:00pm' }]);
  check('back to the usual times leaves no override', readContent().times === undefined);

  for (const [what, c] of [
    ['a made-up field', { field: 'descs.unicorn', value: 'x' }], ['a prototype name', { field: 'constructor', value: 'x' }],
    ['a price that is not a full price', { field: 'prices.beach.1hr', value: '1.6' }], ['an unclear time', { field: 'times.beach.1hr', value: '9' }],
    ['a time in the night', { field: 'times.beach.1hr', value: '3:00am' }], ['no times at all', { field: 'times.beach.1hr', value: '' }],
    ['an unsafe weight limit', { field: 'rules.weightMax', value: '200' }], ['more heavier riders than riders', { field: 'rules.maxHeavy', value: '9' }],
    ['an empty text', { field: 'descs.beach', value: ' ' }]
  ]) check('refused: ' + what, (await tool('preview_changes', { changes: [c] })).err);
  const pr = await tool('preview_changes', { changes: [{ field: 'prices.groupclinic.1.5hr', value: 'IDR 6.500.000' }] });
  check('a price that is also in a description is pointed out', pr.text.includes('New: IDR 6,500,000') && /description \(descs.groupclinic\) still mentions 6,000,000/.test(pr.text), pr.text);

  // ─── Activities, session lengths, opening days, course, photos (CONNECTOR-SETUP) ───
  const pageOk = () => { const { JSDOM, VirtualConsole } = require('jsdom'); const { window } = new JSDOM(require('fs').readFileSync(path.join(__dirname, '../index.html'), 'utf8'), { url: 'https://book.saltycowboybali.com/?preview=1', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: new VirtualConsole() }); const c = readContent(), E = window.SC_ENGINE, problems = Array.from(E.setupProblems(c)); E.setContent(c); const st = JSON.parse(JSON.stringify(E.state())); window.close(); return { problems, act: id => st.activities.find(a => a.id === id), course: st.course }; };
  const cleanStart = JSON.stringify(readContent());
  const picnic = { category: 'Lessons', name: 'Sunset Picnic', name_indonesian: 'Piknik', name_russian: 'Пикник', description: 'Food on the sand \u2014 with ponies.', description_indonesian: 'Makan di pantai.', description_russian: 'Еда на пляже.', sessions: '45 min = 900000 @ 4pm; 90 minutes = IDR 1.200.000 @ 4:30pm, 8am', min_people: 2, max_people: 4, price_per_person: true };
  const headN = refs.main;
  const np = await tool('preview_changes', { new_activities: [picnic] });
  check('a new activity can be previewed without publishing', !np.err && np.text.includes('45min = IDR 900,000 @ 4:00pm; 1.5hr = IDR 1,200,000 @ 8:00am, 4:30pm') && !np.text.includes('\u2014') && refs.main === headN, np.text);
  check('its price cannot change between the preview and publishing', (await tool('publish_changes', { new_activities: [{ ...picnic, sessions: '45min = 100000 @ 4pm' }], confirmation_code: codeOf(np.text) })).err);
  aiCalls.length = 0;
  const nd = await tool('publish_changes', { new_activities: [picnic], confirmation_code: codeOf(np.text) });
  let pg = pageOk();
  check('a new activity goes live with its own translations', !nd.err && aiCalls.length === 0 && readContent().text.ru.activities.new_sunset_picnic === 'Пикник' && nd.text.includes('new_sunset_picnic'), nd.text);
  check('the page accepts it', !pg.problems.length && pg.act('new_sunset_picnic').prices.join() === '45 min IDR 900,000,1.5 hr IDR 1,200,000' && pg.act('new_sunset_picnic').max === 4, pg.problems);
  check('adding the same name again is refused', (await tool('preview_changes', { new_activities: [picnic] })).err);
  const picSee = await tool('see_booking_page', { activity: 'new_sunset_picnic' });
  check('Claude can read it back', ['[visible.new_sunset_picnic]', '[sessions.new_sunset_picnic]', '[people.new_sunset_picnic]', '[perPerson.new_sunset_picnic]'].every(x => picSee.text.includes(x)) && !picSee.text.includes('undefined'), picSee.text);
  await publish([{ field: 'prices.new_sunset_picnic.45min', value: '950000' }, { field: 'times.new_sunset_picnic.45min', value: '3pm' }, { field: 'people.new_sunset_picnic', value: '1 to 6' }, { field: 'includes.new_sunset_picnic', value: 'Drinks', indonesian: 'Minuman', russian: 'Напитки' }]);
  pg = pageOk();
  check('and change it afterwards', !pg.problems.length && pg.act('new_sunset_picnic').prices[0] === '45 min IDR 950,000' && pg.act('new_sunset_picnic').max === 6 && readContent().times.new_sunset_picnic['45min'].join() === '3:00pm' && readContent().text.en.includes.new_sunset_picnic === 'Drinks');

  await publish([{ field: 'sessions.beach', value: '1hr = 1700000 @ 8am, 5pm; 2hr = 2800000 @ 8am' }]);
  pg = pageOk();
  check('session lengths of an existing activity change', !pg.problems.length && pg.act('beach').durations.join() === '1hr,2hr' && pg.act('beach').prices[1] === '2 hr IDR 2,800,000', pg.act('beach'));
  // The phone editor sends neither setup nor the new activity's prices back.
  dt = await call('GET', '/api/draft', null, token);
  const tc8 = JSON.parse(JSON.stringify(dt.body.content)); delete tc8.setup; delete tc8.times; tc8.text.en.prices = {}; tc8.text.en.heroSub = 'Phone again';
  await call('POST', '/api/save', { content: tc8, uploads: [], baseSha: dt.body.sha }, token);
  pg = pageOk();
  check('a phone editor save keeps activities, lengths and their prices', !pg.problems.length && !!pg.act('new_sunset_picnic') && pg.act('beach').prices[1] === '2 hr IDR 2,800,000');
  await publish([{ field: 'sessions.beach', value: '1hr = 1600000 @ 8am, 5pm; 1.5hr = 2200000 @ 8am, 4:30pm' }]);
  check('the usual session lengths leave nothing behind', !readContent().setup.activities.beach && !(readContent().times || {}).beach && !readContent().text.en.prices.beach);

  await publish([{ field: 'visible.insta', value: 'no' }, { field: 'visible.dressage', value: 'yes' }]);
  pg = pageOk();
  check('activities can be hidden and shown', !pg.problems.length && !pg.act('insta') && !!pg.act('dressage') && readContent().setup.activities.insta.hidden === true);
  await publish([{ field: 'opening.closed_days', value: 'Sundays, wed' }, { field: 'opening.closed_dates', value: '2027-03-19 to 2027-03-21, 2027-05-01' }, { field: 'course.schedule', value: 'Friday 9am-12pm, Monday 8:30am to 12pm' }]);
  pg = pageOk();
  check('opening days and the course schedule change', !pg.problems.length && readContent().setup.opening.closedWeekdays.join() === '0,3' && readContent().setup.opening.closedDates.length === 4 && pg.course[1] === 'Mon 8:30am, Fri 9:00am', pg.course);
  for (const [what, args] of [
    ['a course on a closed day', { changes: [{ field: 'opening.closed_days', value: 'Sunday, Friday' }] }], ['a day that does not exist', { changes: [{ field: 'opening.closed_days', value: 'Funday' }] }],
    ['a date that does not exist', { changes: [{ field: 'opening.closed_dates', value: '2027-02-30' }] }], ['hiding the last ride', { changes: [{ field: 'visible.beach', value: 'no' }] }],
    ['a session with no price', { changes: [{ field: 'sessions.beach', value: '1hr @ 8am' }] }], ['an odd session length', { changes: [{ field: 'sessions.beach', value: '100min = 900000 @ 8am' }] }],
    ['prices in two places at once', { changes: [{ field: 'sessions.beach', value: '1hr = 900000 @ 8am' }, { field: 'prices.beach.1hr', value: '800000' }] }],
    ['a group size on a guided ride', { changes: [{ field: 'people.beach', value: '1 to 9' }] }], ['more riders than the rule', { new_activities: [{ ...picnic, name: 'Big Ride', category: 'Rides', max_people: 9 }] }],
    ['a new activity with no Russian', { new_activities: [{ ...picnic, name: 'Other', description_russian: '' }] }], ['a new activity in a made-up category', { new_activities: [{ ...picnic, name: 'Other', category: 'Food' }] }], ['nothing at all', {}]
  ]) check('refused: ' + what, (await tool('preview_changes', args)).err);

  // Photos: a signed link, no login.
  const linkOf = async p => (/https:\/\/\S+/.exec((await tool('get_photo_link', { photo: p })).text) || [])[0];
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]).toString('base64');
  const send = (link, o) => raw('POST', '/photo', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: new URL(link).searchParams.get('t'), jpg: big, ...o }) });
  const l1 = await linkOf('new_sunset_picnic');
  const pp = await raw('GET', l1.slice(B.length)), ph = await pp.text();
  check('the photo link opens a page for that photo', pp.status === 200 && ph.includes('Sunset Picnic, main photo') && /script-src 'nonce-/.test(pp.headers.get('Content-Security-Policy')) && pp.headers.get('Referrer-Policy') === 'no-referrer');
  const headP = refs.main;
  check('a photo that is not a photo is refused', (await send(l1, { jpg: Buffer.from('<svg onload=alert(1)>'.repeat(20)).toString('base64') })).status === 400 && refs.main === headP);
  check('a changed link is refused', (await raw('GET', l1.slice(B.length) + 'x')).status === 401 && (await raw('POST', '/photo', { body: JSON.stringify({ t: t.access_token, jpg: big }) })).status === 401);
  const sp = await send(l1, { y: 20 });
  const pic = readContent().photos.activities.new_sunset_picnic;
  check('the chosen photo goes live', sp.status === 200 && pic.imagePosition === 'center 20%' && !!filesAt('main')[pic.image] && commits[refs.main].message === 'Content: New photo: Sunset Picnic, main photo (Simone, from Claude)', pic);
  await send(await linkOf('photo_stable.gallery2'));
  const gal = readContent().photos.activities.photo_stable;
  check('a gallery photo changes only its own place', gal.gallery.length === 4 && gal.gallery.filter(g => g.startsWith('images/uploads/')).length === 1 && gal.gallery[1].startsWith('images/uploads/') && gal.image === undefined, gal);
  await send(await linkOf('Lessons'));
  check('a category photo changes', readContent().photos.categories.Lessons.startsWith('images/uploads/lessons-'));
  check('unknown photos have no link', (await tool('get_photo_link', { photo: 'beach.gallery1' })).err && (await tool('get_photo_link', { photo: 'constructor' })).err);
  const l2 = await linkOf('beach'), realNow = Date.now;
  Date.now = () => realNow() + 31 * 60000;
  check('the link stops working after 30 minutes', (await raw('GET', l2.slice(B.length))).status === 401);
  Date.now = realNow;

  // Booking requests: read only, no names.
  check('booking requests say so when they cannot be read', (await tool('booking_requests', {})).err);
  global.ANALYTICS_KEY = crypto2.createHmac('sha256', env.SESSION_SECRET).update('salty-cowboy-analytics-v1').digest('base64url');
  global.LOG_ROWS = [['2026-12-01T00:00:00.000Z', 'beach', '1hr', '2026-12-28', 2, 3200000, ''], ['2026-12-05T00:00:00.000Z', '', 'Sunset Picnic, 45min', '2027-01-04', 1, 900000, 'confirmed']];
  const br = await tool('booking_requests', {});
  check('booking requests are listed, newest first', !br.err && br.text.indexOf('Sunset Picnic, 45min') < br.text.indexOf('IDR 3,200,000') && br.text.includes('2 people') && br.text.includes('outcome: confirmed') && br.text.includes('not confirmed bookings'), br.text);
  const br2 = await tool('booking_requests', { visit_from: '2027-01-01', visit_to: '2027-01-31' });
  check('and can be narrowed to a week or month', br2.text.startsWith('1 booking request,') && br2.text.includes('Picnic'), br2.text);
  global.LOG_ROWS = global.ANALYTICS_KEY = undefined;

  await publish([{ field: 'visible.insta', value: 'yes' }, { field: 'visible.dressage', value: 'no' }, { field: 'visible.new_sunset_picnic', value: 'no' }, { field: 'opening.closed_days', value: 'Sunday' }, { field: 'opening.closed_dates', value: 'none' }, { field: 'course.schedule', value: 'Monday 8:30am to 12:00pm, Tuesday 8:30am to 12:00pm, Thursday 9:00am to 12:00pm' }]);
  pg = pageOk();
  check('putting it all back leaves only the hidden new activity', !pg.problems.length && Object.keys(readContent().setup).join() === 'activities' && Object.keys(readContent().setup.activities).join() === 'new_sunset_picnic' && !pg.act('new_sunset_picnic') && !!pg.act('insta'), readContent().setup);

  const beforeUndo = readAt('main');
  await publish([{ field: 'heroSub', value: 'Oops', indonesian: 'Ups', russian: 'Ой' }]);
  const rec = await tool('recent_changes', {});
  const lastId = /\[id (\S+)\]/.exec(rec.text)[1];
  check('recent changes are listed in Bali time', rec.text.includes('26 Dec') && rec.text.includes('5:00') && rec.text.includes('(Simone, from Claude)'), rec.text);
  check('undo needs the latest change', (await tool('undo_last_change', { change_id: 'sha1' })).err);
  const un = await tool('undo_last_change', { change_id: lastId });
  check('undo puts everything back exactly', !un.err && readAt('main') === beforeUndo, un.text);

  const keep = env.EDITORS;
  env.EDITORS = 'Simone:new-pass-9,Chloe:pony-pass-2';
  check('a new password disconnects the old Claude login', (await rpcRaw('ping')).status === 401 && (await formPost('/token', { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client })).status === 400);
  env.EDITORS = keep;
  check('and the right one still works', (await rpcRaw('ping')).status === 200);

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
