// Lets Simone update the booking page by talking to her own Claude (26 Dec 2026 CLAUDE-CONNECTOR).
//
// Simone adds <this Worker>/mcp to Claude as a custom connector and logs in once, with the same
// password as the phone editor. Claude can then read the page, preview changes and publish them.
// Nothing is stored here: every code and token is signed with SESSION_SECRET and carries what it
// needs. Taking someone out of EDITORS, or changing their password, disconnects their Claude.
//
// Two halves: the login Claude expects (OAuth, claude.com/docs/connectors/building/authentication)
// and the tools (MCP over plain JSON responses, protocol versions below).

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
// Only Claude's own apps may receive a login.
const REDIRECTS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];
const CODE_SECONDS = 120, ACCESS_SECONDS = 3600, REFRESH_SECONDS = 180 * 86400;
const DEFAULTS_PATH = "admin-worker/defaults.json";
const EDITOR_URL = "https://book.saltycowboybali.com/admin/";
const MAX_CHANGES = 40;

export async function connectorRoute(request, env, url, w) {
  const issuer = url.origin, resource = url.origin + "/mcp";
  switch (url.pathname) {
    case "/.well-known/oauth-protected-resource":
    case "/.well-known/oauth-protected-resource/mcp":
      return reply({ resource, authorization_servers: [issuer], bearer_methods_supported: ["header"], resource_name: "Salty Cowboy booking page" });
    case "/.well-known/oauth-authorization-server":
      return reply({
        issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", registration_endpoint: issuer + "/register",
        response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"]
      });
    case "/register": return request.method === "POST" ? register(request, env, w) : reply({ error: "Not found" }, 404);
    case "/authorize": return authorize(request, env, url, w, resource);
    case "/token": return request.method === "POST" ? token(request, env, w, resource) : reply({ error: "Not found" }, 404);
    case "/mcp": return mcp(request, env, w, resource, issuer);
  }
  return null;
}

function reply(body, status = 200, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

// ─── Login ───────────────────────────────────────────────────────────────────

const now = () => Math.floor(Date.now() / 1000);
// The "mcp1:" prefix keeps these apart from the phone editor's own login tokens, which are signed
// with the same secret: neither is ever accepted in place of the other.
async function seal(data, env, w) {
  const payload = w.b64url(new TextEncoder().encode(JSON.stringify(data)));
  return payload + "." + await w.sign("mcp1:" + payload, env);
}
async function unseal(text, type, env, w) {
  const [payload, sig, extra] = String(text || "").split(".");
  if (!payload || !sig || extra !== undefined || !(await w.sameSecret(sig, await w.sign("mcp1:" + payload, env), env))) return null;
  let d;
  try { d = JSON.parse(new TextDecoder().decode(w.fromB64url(payload))); } catch (e) { return null; }
  return d.t === type && (!d.exp || d.exp > now()) ? d : null;
}
// Changes when the password changes, which disconnects every Claude that logged in with the old one.
async function passwordMark(password, env, w) { return (await w.sign("mcp1-pw:" + password, env)).slice(0, 16); }
async function stillAllowed(d, env, w) {
  const e = w.editors(env).find(x => x.name === d.n);
  return !!e && await w.sameSecret(d.pm, await passwordMark(e.password, env, w), env);
}

async function register(request, env, w) {
  let body;
  try { body = JSON.parse((await request.text()).slice(0, 20000)); } catch (e) { body = null; }
  const uris = body && Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || !uris.every(u => REDIRECTS.includes(u))) {
    return reply({ error: "invalid_redirect_uri", error_description: "Only Claude's own apps can connect." }, 400);
  }
  return reply({
    client_id: await seal({ t: "client", r: uris }, env, w), client_id_issued_at: now(), redirect_uris: uris,
    token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    client_name: String(body.client_name || "Claude").slice(0, 80)
  }, 201);
}

const FORM_FIELDS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"];
async function authorize(request, env, url, w, resource) {
  if (request.method !== "GET" && request.method !== "POST") return page("Not found", "", 404);
  const form = request.method === "POST" ? new URLSearchParams((await request.text()).slice(0, 20000)) : null;
  const src = form || url.searchParams;
  const p = {};
  for (const k of FORM_FIELDS) p[k] = src.get(k) || "";
  const client = await unseal(p.client_id, "client", env, w);
  // Before these two are known to be good, nothing is ever sent back to the address given.
  if (!client || !client.r.includes(p.redirect_uri) || !REDIRECTS.includes(p.redirect_uri)) {
    return page("This link didn't work", "<p>Please go back to Claude and tap <b>Connect</b> again. If it keeps happening, tell Ro.</p>", 400);
  }
  const back = q => {
    const to = new URL(p.redirect_uri);
    for (const k of Object.keys(q)) to.searchParams.set(k, q[k]);
    if (p.state) to.searchParams.set("state", p.state);
    return new Response(null, { status: 302, headers: { Location: to.href, "Cache-Control": "no-store" } });
  };
  if (p.response_type !== "code") return back({ error: "unsupported_response_type" });
  if (p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)) return back({ error: "invalid_request" });
  if (p.resource && p.resource !== resource) return back({ error: "invalid_target" });
  if (!form) return loginPage(p, "");

  const password = form.get("password") || "";
  let match = null;
  for (const e of w.editors(env)) if (await w.sameSecret(password, e.password, env)) match = e;
  if (!match) {
    await new Promise(r => setTimeout(r, 800));
    return loginPage(p, "That password is not right.");
  }
  return back({ code: await seal({
    t: "code", n: match.name, pm: await passwordMark(match.password, env, w), c: p.code_challenge, r: p.redirect_uri,
    id: (await w.sign("mcp1-client:" + p.client_id, env)).slice(0, 16), exp: now() + CODE_SECONDS
  }, env, w) });
}

async function token(request, env, w, resource) {
  const f = new URLSearchParams((await request.text()).slice(0, 20000));
  const bad = (error, d) => reply({ error, error_description: d }, 400);
  if (f.get("resource") && f.get("resource") !== resource) return bad("invalid_target", "Unknown resource.");
  const clientId = f.get("client_id") || "";
  if (!(await unseal(clientId, "client", env, w))) return bad("invalid_client", "Unknown client.");
  const id = (await w.sign("mcp1-client:" + clientId, env)).slice(0, 16);
  let who;
  if (f.get("grant_type") === "authorization_code") {
    who = await unseal(f.get("code"), "code", env, w);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(f.get("code_verifier") || ""));
    // A code is only any use to whoever holds the matching verifier, and only for two minutes.
    if (!who || who.id !== id || who.r !== f.get("redirect_uri") || who.c !== w.b64url(new Uint8Array(digest))) return bad("invalid_grant", "Please connect again.");
  } else if (f.get("grant_type") === "refresh_token") {
    who = await unseal(f.get("refresh_token"), "refresh", env, w);
    if (!who || who.id !== id) return bad("invalid_grant", "Please connect again.");
  } else return bad("unsupported_grant_type", "Not supported.");
  if (!(await stillAllowed(who, env, w))) return bad("invalid_grant", "Please connect again.");
  const base = { n: who.n, pm: who.pm, id };
  return reply({
    access_token: await seal({ t: "access", ...base, aud: resource, exp: now() + ACCESS_SECONDS }, env, w),
    token_type: "Bearer", expires_in: ACCESS_SECONDS,
    refresh_token: await seal({ t: "refresh", ...base, exp: now() + REFRESH_SECONDS }, env, w)
  });
}

const esc = s => String(s).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
function page(title, body, status = 200) {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#f6f1ea;color:#2b2320;font:17px/1.5 system-ui,-apple-system,sans-serif}
main{width:100%;max-width:400px;background:#fff;border-radius:16px;padding:28px 24px;box-shadow:0 2px 16px rgba(60,40,20,.1)}
h1{font-size:23px;line-height:1.25;margin:0 0 10px}p{margin:0 0 16px}label{display:block;font-weight:600;margin-bottom:6px}
input{width:100%;font:inherit;padding:13px;border:1px solid #9b8d80;border-radius:10px}
button{width:100%;font:inherit;font-weight:600;padding:14px;margin-top:14px;border:0;border-radius:10px;background:#a84a14;color:#fff;cursor:pointer}
input:focus-visible,button:focus-visible{outline:3px solid #2b2320;outline-offset:2px}.err{color:#a3180f;font-weight:600}.small{font-size:14px;color:#655a52;margin:16px 0 0}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com; frame-ancestors 'none'; base-uri 'none'"
  } });
}
function loginPage(p, error) {
  const hidden = FORM_FIELDS.map(k => `<input type="hidden" name="${k}" value="${esc(p[k])}">`).join("");
  return page("Connect Claude to the Salty Cowboy booking page",
    `<p>Use the same password as the booking page editor.</p><form method="post" action="/authorize">${hidden}
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
${error ? `<p class="err" role="alert" style="margin:10px 0 0">${esc(error)}</p>` : ""}<button type="submit">Connect</button></form>
<p class="small">Your Claude (${esc(new URL(p.redirect_uri).hostname)}) will be able to read and change the text, prices, start times and rider limits on the booking page. You only do this once.</p>`, error ? 401 : 200);
}

// ─── The connection itself ───────────────────────────────────────────────────

async function mcp(request, env, w, resource, issuer) {
  const auth = request.headers.get("Authorization") || "";
  const t = /^Bearer /i.test(auth) ? await unseal(auth.slice(7).trim(), "access", env, w) : null;
  if (!t || t.aud !== resource || !(await stillAllowed(t, env, w))) {
    return reply({ error: "unauthorized" }, 401, { "WWW-Authenticate": `Bearer ${auth ? 'error="invalid_token", ' : ""}resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"` });
  }
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405, { Allow: "POST" });
  const version = request.headers.get("MCP-Protocol-Version");
  if (version && !PROTOCOLS.includes(version)) return reply({ error: "Unsupported protocol version. Supported: " + PROTOCOLS.join(", ") }, 400);
  const text = await request.text();
  if (text.length > 400000) return reply({ error: "Too large" }, 413);
  let m;
  try { m = JSON.parse(text); } catch (e) { return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  if (!m || Array.isArray(m) || m.jsonrpc !== "2.0") return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
  if (m.id === undefined || m.id === null || typeof m.method !== "string") return new Response(null, { status: 202 });
  const ok = result => reply({ jsonrpc: "2.0", id: m.id, result });
  const params = m.params || {};
  switch (m.method) {
    case "initialize": return ok({
      protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
      capabilities: { tools: {} }, serverInfo: { name: "salty-cowboy-booking-page", title: "Salty Cowboy booking page", version: "1.0.0" }, instructions: INSTRUCTIONS
    });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      const run = Object.prototype.hasOwnProperty.call(RUN, params.name) ? RUN[params.name] : null;
      if (!run) return reply({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Unknown tool" } });
      try {
        return ok({ content: [{ type: "text", text: await run(params.arguments || {}, env, w, t.n) }] });
      } catch (e) {
        if (!e.status) console.error(e && e.stack || e);
        return ok({ isError: true, content: [{ type: "text", text: e.status ? e.message : "Something went wrong on the booking page's side. Check recent_changes to see whether anything was published, try once more, then suggest telling Ro." }] });
      }
    }
    default: return reply({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
  }
}

const INSTRUCTIONS = `This connects to the live booking page of Salty Cowboy, a horse rescue stable in Bali (book.saltycowboybali.com). The person you are talking to runs or helps run the stable and is not technical.

How to make a change:
1. Call see_booking_page to get the current wording, prices and start times, and the field name of each.
2. Call preview_changes. Then show the person, in plain words, what it says now and what it will say, and ask if that is right. Publishing is immediate and customers see it, so wait for a clear yes to those exact changes.
3. After the yes, call publish_changes with the same changes and the confirmation code. Say it is live in about a minute.

Rules:
- Every text appears in English, Bahasa Indonesia and Russian. Give all three yourself for each text change: value, indonesian and russian. Translate naturally, like a local business would write. Only show the English unless asked.
- Change only what was asked. Keep the rest of a text word for word, including emoji, line breaks and **bold** marks.
- The same fact can appear in several places (a price or time inside a description, for example). preview_changes points out likely ones; offer to update them together.
- Never use long dashes in any text. Use a comma or a full stop.
- Do not guess prices, times, weight limits or what is included. If the request is unclear, ask one short question.
- Weight and group limits are about the safety of horses and riders. Repeat the new number back clearly before publishing.
- Talk about "the grooming price" or "the text on the beach ride", never field names, codes or tools.
- New photos go in the phone editor, ${EDITOR_URL}: tap the photo there to replace it. Anything else, such as a new activity, a new session length, opening days, the course schedule or the design, needs Ro.`;

const CHANGE_LIST = {
  type: "array", minItems: 1, maxItems: MAX_CHANGES, description: "The changes, one per field.",
  items: {
    type: "object", required: ["field"], additionalProperties: false,
    properties: {
      field: { type: "string", description: "Field name exactly as see_booking_page gives it, e.g. descs.beach, prices.beach.1hr, times.masterclass.1hr, rules.weightMax" },
      value: { type: "string", description: "The whole new value. Text: the full new English text. Price: e.g. \"IDR 1,600,000\". Times: every start time, comma separated, e.g. \"8:30am, 9:30am\". Rule: a whole number. Leave out only when changing just the Bahasa or Russian." },
      indonesian: { type: "string", description: "Text fields only: the full text in Bahasa Indonesia." },
      russian: { type: "string", description: "Text fields only: the full text in Russian." }
    }
  }
};
const TOOLS = [
  { name: "see_booking_page", title: "Read the booking page", description: "Read what the Salty Cowboy booking page says now: texts, prices, start times and rules, each with its field name. Call this before any change.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      activity: { type: "string", description: "Only this activity's id, e.g. masterclass (horse grooming). Leave out for everything." },
      translations: { type: "boolean", description: "Also show the Bahasa Indonesia and Russian texts." } } },
    annotations: { title: "Read the booking page", readOnlyHint: true, openWorldHint: false } },
  { name: "preview_changes", title: "Preview changes", description: "Check changes and see before and after, without publishing anything. Returns the confirmation code publish_changes needs. Show the result to the person and get their yes.",
    inputSchema: { type: "object", required: ["changes"], additionalProperties: false, properties: { changes: CHANGE_LIST } },
    annotations: { title: "Preview changes", readOnlyHint: true, openWorldHint: false } },
  { name: "publish_changes", title: "Publish changes", description: "Put previewed changes on the live booking page, where customers see them within about a minute. Only after the person has seen the preview and said yes to it.",
    inputSchema: { type: "object", required: ["changes", "confirmation_code"], additionalProperties: false, properties: {
      changes: { ...CHANGE_LIST, description: "Exactly the changes that were previewed." },
      confirmation_code: { type: "string", description: "The code preview_changes returned." },
      summary: { type: "string", description: "A few words on what changed, for the history, e.g. \"Grooming mornings only\"." } } },
    annotations: { title: "Publish changes", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
  { name: "recent_changes", title: "See recent changes", description: "List the latest changes to the booking page: when, who and what. Needed before undo_last_change.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    annotations: { title: "See recent changes", readOnlyHint: true, openWorldHint: false } },
  { name: "undo_last_change", title: "Undo the last change", description: "Put the booking page back to how it was before the latest change. Undoing twice brings the change back. Tell the person which change will be undone and get their yes first.",
    inputSchema: { type: "object", required: ["change_id"], additionalProperties: false, properties: { change_id: { type: "string", description: "The id of the latest change, from recent_changes." } } },
    annotations: { title: "Undo the last change", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } }
];

// ─── What the page says now ──────────────────────────────────────────────────

const LANG_NAMES = { indonesian: "id", russian: "ru" };
const MAP_LABELS = { categories: "category name", activities: "name", descs: "description", includes: "\"Includes\" line", notIncluded: "\"Not included\" line", groups: "group size line" };
const KEY_LABELS = {
  hero: "Main heading", heroSub: "Line under the heading", byoPhotographer: "Photographer line on photoshoots", notesTimeHint: "Hint above the notes box",
  costFundsTitle: "\"What your booking funds\" title", moneyGoesBody: "\"What your booking funds\" text"
};
const RULE_LABELS = { weightMax: "Maximum rider weight in kg", heavyFrom: "Riders above this many kg count as heavier riders", maxHeavy: "Heavier riders allowed per booking", maxRiders: "Riders per ride" };

async function site(env, w) {
  const [file, draft] = await Promise.all([w.readFile(env, DEFAULTS_PATH, env.BASE_BRANCH), w.readDraft(env)]);
  if (!file) throw new Error(DEFAULTS_PATH + " is missing");
  const d = JSON.parse(file.text), c = draft.content;
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  // Reads "a|b" from the live overrides, else from the page's own text.
  const leaf = (lang, key) => {
    const [a, b] = key.split("|");
    for (const t of [c.text && c.text[lang], d.text[lang]]) {
      const v = b === undefined ? (has(t, a) ? t[a] : undefined) : (has(t, a) && has(t[a], b) ? t[a][b] : undefined);
      if (typeof v === "string") return v;
    }
    return undefined;
  };
  const activityName = id => leaf("en", "activities|" + id) || id;
  const fields = {};
  const skip = Object.values(d.introKeys);
  const addText = (field, label, key, activity) => {
    if (leaf("en", key) !== undefined) fields[field] = { kind: "text", label, key, activity, get: lang => leaf(lang, key), initial: lang => initialText(d, lang, key) };
  };
  fields.hero = { kind: "text", label: KEY_LABELS.hero, key: "hero",
    get: lang => ((leaf(lang, "heroTitle1") || "") + " " + (leaf(lang, "heroTitle2") || "")).trim(),
    initial: lang => (d.text[lang].heroTitle1 + " " + d.text[lang].heroTitle2).trim() };
  for (const k of d.textKeys) if (KEY_LABELS[k]) addText(k, KEY_LABELS[k], k);
  for (const cat of d.categories) {
    addText("categories." + cat, cat + ": " + MAP_LABELS.categories, "categories|" + cat);
    if (skip.includes(d.introKeys[cat])) addText(d.introKeys[cat], cat + ": introduction", d.introKeys[cat]);
  }
  for (const { id } of d.activities) {
    const name = activityName(id);
    for (const m of ["activities", "descs", "includes", "notIncluded", "groups"]) if (d.textMaps.includes(m)) addText(m + "." + id, name + ": " + MAP_LABELS[m], m + "|" + id, id);
    d.durations[id].forEach((len, i) => {
      const own = (d.text.en.prices[id] || [])[i];
      const live = c.text && c.text.en && c.text.en.prices && c.text.en.prices[id];
      if (own) fields["prices." + id + "." + len] = { kind: "price", label: name + ": price, " + len, activity: id, index: i, get: () => (Array.isArray(live) && live[i]) || own, initial: () => own };
      const times = d.times[id] && d.times[id][len];
      const set = c.times && c.times[id] && c.times[id][len];
      if (times) fields["times." + id + "." + len] = { kind: "times", label: name + ": start times, " + len, activity: id, len, get: () => (Array.isArray(set) ? set : times).join(", "), initial: () => times.join(", ") };
    });
  }
  for (const k of Object.keys(d.rules)) fields["rules." + k] = { kind: "rule", label: RULE_LABELS[k] || k, rule: k, get: () => String(c.rules && Number.isInteger(c.rules[k]) ? c.rules[k] : d.rules[k]), initial: () => String(d.rules[k]) };
  return { d, content: c, sha: draft.sha, fields };
}
function initialText(d, lang, key) {
  const [a, b] = key.split("|");
  const t = d.text[lang] || {};
  return b === undefined ? t[a] : t[a] && t[a][b];
}

// ─── Checking a change ───────────────────────────────────────────────────────

const fail = (w, msg) => { throw new w.HttpError(400, msg); };
function cleanText(v) {
  return v.replace(/\r\n?/g, "\n").replace(/[ \t]*\u2014[ \t]*/g, ", ").trim();
}
function cleanPrice(v, w) {
  const n = v.trim().replace(/^IDR\s*/i, "").replace(/[\s.,]/g, "");
  if (!/^[1-9]\d{4,8}$/.test(n)) fail(w, `"${v}" is not a full price in rupiah. Write it out, like IDR 1,600,000.`);
  return "IDR " + n.replace(/\B(?=(\d{3})+$)/g, ",");
}
function minutes(t) {
  const m = /^(\d+):(\d+)(am|pm)$/.exec(t);
  return (m[1] % 12 + (m[3] === "pm" ? 12 : 0)) * 60 + +m[2];
}
function cleanTimeList(v, w) {
  const list = v.split(",").map(s => s.trim()).filter(Boolean).map(s => {
    const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(s);
    let h = m ? +m[1] : 99;
    const min = m && m[2] ? m[2] : "00";
    let half = m && m[3] ? m[3].toLowerCase() : null;
    if (m && !half && m[2] && h <= 23) { half = h >= 12 ? "pm" : "am"; h = h % 12 || 12; }
    if (!half || h < 1 || h > 12 || +min > 59) fail(w, `"${s}" is not a clear time. Write times like 8:30am or 3:00pm.`);
    const t = h + ":" + min + half;
    if (minutes(t) < 300 || minutes(t) > 1200) fail(w, `${t} is outside 5:00am to 8:00pm, so it looks like a mistake.`);
    return t;
  });
  if (!list.length) fail(w, "There has to be at least one start time. To stop offering an activity or a length, ask Ro.");
  if (list.length > 12) fail(w, "That is more than 12 start times. Please choose fewer.");
  return [...new Set(list)].sort((a, b) => minutes(a) - minutes(b)).join(", ");
}

function checkChanges(raw, s, w) {
  if (!Array.isArray(raw) || !raw.length) fail(w, "No changes were given.");
  if (raw.length > MAX_CHANGES) fail(w, "Please make at most " + MAX_CHANGES + " changes at a time.");
  const seen = new Set(), out = [];
  for (const c of raw) {
    const name = c && String(c.field);
    const f = c && Object.prototype.hasOwnProperty.call(s.fields, name) ? s.fields[name] : null;
    if (!f) fail(w, `There is no field "${name}". Use the field names from see_booking_page. If what was asked for is not there, it needs Ro.`);
    if (seen.has(name)) fail(w, `"${name}" is in the list twice.`);
    seen.add(name);
    const item = { field: name };
    for (const k of ["value", "indonesian", "russian"]) {
      if (c[k] === undefined || c[k] === null) continue;
      if (typeof c[k] !== "string") fail(w, `${name}: ${k} has to be text.`);
      if (k !== "value" && f.kind !== "text") continue; // prices, times and rules are the same in every language
      const v = f.kind === "price" ? cleanPrice(c[k], w) : f.kind === "times" ? cleanTimeList(c[k], w) : cleanText(c[k]);
      if (f.kind === "rule" && !/^\d{1,3}$/.test(v)) fail(w, `${f.label} has to be a whole number.`);
      if (f.kind === "text" && !v) fail(w, `${f.label} can't be empty.`);
      if (v.length > 5000) fail(w, `${f.label} is too long. The most is 5,000 characters.`);
      item[k] = f.kind === "rule" ? String(+v) : v;
    }
    if (item.value === undefined && item.indonesian === undefined && item.russian === undefined) fail(w, `${name} has no new value.`);
    const same = (item.value === undefined || item.value === f.get("en")) &&
      Object.keys(LANG_NAMES).every(k => item[k] === undefined || item[k] === f.get(LANG_NAMES[k]));
    if (!same) out.push(item);
  }
  if (!out.length) fail(w, "The page already says exactly that, so there is nothing to change.");
  const r = {};
  for (const k of Object.keys(s.d.rules)) { const c = out.find(x => x.field === "rules." + k); r[k] = +(c ? c.value : s.fields["rules." + k].get()); }
  // Same limits as cleanRules in index.html.
  if (r.weightMax < 40 || r.weightMax > 150) fail(w, "The maximum rider weight has to be between 40 and 150kg.");
  if (r.heavyFrom < 30 || r.heavyFrom > r.weightMax) fail(w, "The heavier rider weight has to be between 30kg and the maximum rider weight.");
  if (r.maxRiders < 1 || r.maxRiders > 10) fail(w, "Riders per ride has to be between 1 and 10.");
  if (r.maxHeavy > r.maxRiders) fail(w, "Heavier riders per booking can't be more than the riders per ride.");
  return out;
}

// Ties a yes to these exact changes, this person and the page as it was when they saw the preview.
async function confirmationCode(changes, s, who, env, w) {
  return (await w.sign("mcp1-confirm:" + JSON.stringify([who, s.sha, changes.map(c => [c.field, c.value, c.indonesian, c.russian])]), env)).slice(0, 10);
}

// New content.js, holding only what differs from the page's own values, like the phone editor.
function applyChanges(changes, s) {
  const content = JSON.parse(JSON.stringify(s.content));
  const given = { id: {}, ru: {} };
  const put = (path, v, initial) => {
    let o = content;
    const parents = [];
    for (const k of path.slice(0, -1)) { parents.push([o, k]); o = o[k] = o[k] || {}; }
    const last = path[path.length - 1];
    if (v === initial) delete o[last]; else o[last] = v;
    for (const [p, k] of parents.reverse()) if (!Object.keys(p[k]).length) delete p[k];
  };
  for (const c of changes) {
    const f = s.fields[c.field];
    if (f.kind === "rule") put(["rules", f.rule], +c.value, +f.initial());
    else if (f.kind === "price") {
      const own = s.d.text.en.prices[f.activity];
      const live = content.text && content.text.en && content.text.en.prices && content.text.en.prices[f.activity];
      const list = own.map((v, i) => i === f.index ? c.value : (live && live[i]) || v);
      put(["text", "en", "prices", f.activity], list.every((v, i) => v === own[i]) ? null : list, null);
    } else if (f.kind === "times") {
      put(["times", f.activity, f.len], c.value === f.initial() ? null : c.value.split(", "), null);
    } else {
      const whole = f.key === "hero";
      if (c.value !== undefined) {
        const back = c.value === f.initial("en");
        if (whole) {
          put(["text", "en", "heroTitle1"], back ? null : c.value, null);
          put(["text", "en", "heroTitle2"], back ? null : "", null);
        } else put(["text", "en", ...f.key.split("|")], back ? null : c.value, null);
      }
      for (const k of Object.keys(LANG_NAMES)) {
        if (c[k] === undefined) continue;
        const g = given[LANG_NAMES[k]];
        if (whole) { g.heroTitle1 = c[k]; g.heroTitle2 = ""; } else g[f.key] = c[k];
      }
    }
  }
  return { content, given };
}

// The same fact is often written out in a description too.
function alsoCheck(changes, s) {
  const notes = [];
  const changed = new Set(changes.map(c => c.field));
  const texts = Object.keys(s.fields).filter(k => s.fields[k].kind === "text" && !changed.has(k));
  for (const c of changes) {
    const f = s.fields[c.field];
    if (f.kind === "price") {
      const old = f.get().replace("IDR ", "");
      for (const k of texts) if (s.fields[k].get("en").includes(old)) notes.push(`${s.fields[k].label} (${k}) still mentions ${old}.`);
    }
    if (f.kind === "times") {
      const k = "descs." + f.activity;
      if (texts.includes(k) && /\d\s?(am|pm)\b/i.test(s.fields[k].get("en"))) notes.push(`${s.fields[k].label} (${k}) mentions times. Check it still matches: "${s.fields[k].get("en")}"`);
      for (const o of Object.keys(s.fields)) if (o.startsWith("times." + f.activity + ".") && !changed.has(o)) notes.push(`${s.fields[o].label} stays at ${s.fields[o].get()}.`);
      if (c.value.split(", ").every(t => minutes(t) >= 720)) notes.push("Saturday afternoons are closed, so with no morning time this can't be booked on a Saturday.");
    }
    if (f.kind === "rule") notes.push("Sentences on the page that state this rule update by themselves, unless someone has rewritten them. Check the ride group size lines and the Rides introduction.");
    if (f.kind === "text" && c.value !== undefined && c.value !== f.initial("en")) for (const k of Object.keys(LANG_NAMES)) if (c[k] === undefined) notes.push(`${f.label}: no ${k} text was given, so it will be translated automatically. Better to give your own.`);
  }
  return [...new Set(notes)];
}

// ─── Tools ───────────────────────────────────────────────────────────────────

const RUN = {
  async see_booking_page(args, env, w) {
    const s = await site(env, w);
    const only = args.activity === undefined || args.activity === "" ? null : String(args.activity);
    if (only && !s.d.activities.some(a => a.id === only)) fail(w, "Unknown activity. The ids are: " + s.d.activities.map(a => a.id + " (" + s.fields["activities." + a.id].get("en") + ")").join(", ") + ".");
    const lines = ["What the booking page says now. Each line is: label [field name], then the value.", ""];
    for (const k of Object.keys(s.fields)) {
      const f = s.fields[k];
      if (only && f.activity !== only) continue;
      lines.push(f.label + " [" + k + "]", f.get("en"));
      if (args.translations && f.kind === "text") lines.push("Bahasa Indonesia: " + f.get("id"), "Russian: " + f.get("ru"));
      lines.push("");
    }
    lines.push("Closed on Sundays and on Saturday afternoons: afternoon start times are hidden on a Saturday automatically. The Horse Whisperer Course days and times are fixed and need Ro to change.");
    return lines.join("\n");
  },

  async preview_changes(args, env, w, who) {
    const s = await site(env, w);
    const changes = checkChanges(args.changes, s, w);
    const lines = ["Nothing is published yet.", ""];
    for (const c of changes) {
      const f = s.fields[c.field];
      lines.push(f.label);
      if (c.value !== undefined) lines.push("Now: " + f.get("en"), "New: " + c.value);
      for (const k of Object.keys(LANG_NAMES)) if (c[k] !== undefined) lines.push("New " + k + ": " + c[k]);
      lines.push("");
    }
    const notes = alsoCheck(changes, s);
    if (notes.length) lines.push("Also check:", ...notes.map(n => "- " + n), "");
    lines.push("Show the person what changes and ask for a yes. Then call publish_changes with the same changes and this confirmation code: " + await confirmationCode(changes, s, who, env, w));
    return lines.join("\n");
  },

  async publish_changes(args, env, w, who) {
    const s = await site(env, w);
    const changes = checkChanges(args.changes, s, w);
    if (!(await w.sameSecret(String(args.confirmation_code || ""), await confirmationCode(changes, s, who, env, w), env))) {
      fail(w, "Nothing was published. These are not exactly the changes that were previewed, or the page has changed since. Call preview_changes again and show the person the new preview.");
    }
    const { content, given } = applyChanges(changes, s);
    const labels = changes.map(c => s.fields[c.field].label).join("; ");
    const done = await w.commitContent(env, who, { content, given, baseSha: s.sha, from: "Claude", summary: String(args.summary || "").trim() || labels });
    return "Published: " + labels + ". It is live on the booking page in about a minute (a phone that already has the page open needs a refresh)." +
      (done.translated === "failed" ? " The automatic translation did not work, so the Bahasa and Russian still have the old text. Send your own translations as another change." : "") +
      " If it is not right, undo_last_change puts it back.";
  },

  async recent_changes(args, env, w) {
    const list = await history(env, w);
    if (!list.length) return "No changes yet.";
    return "Latest first, times in Bali:\n" + list.map(c => "- " + baliTime(c.date) + ": " + c.what + " [id " + c.id + "]").join("\n");
  },

  async undo_last_change(args, env, w, who) {
    const last = (await history(env, w))[0];
    if (!last) fail(w, "There is nothing to undo.");
    if (String(args.change_id || "") !== last.id) fail(w, "Nothing was undone. That is not the latest change any more. Call recent_changes and check with the person which change to undo.");
    if (!last.editable || !last.parent) fail(w, "The latest change was made by Ro in the site itself, so it can't be undone from here. Please ask Ro.");
    const [before, draft] = await Promise.all([w.readFile(env, w.CONTENT_PATH, last.parent), w.readDraft(env)]);
    if (!before) fail(w, "There is nothing to go back to. Please ask Ro.");
    await w.commitContent(env, who, { content: w.parseContentFile(before.text), exact: true, baseSha: draft.sha, from: "Claude", summary: "Undid: " + last.what });
    return "Undone: " + last.what + ". The page is back to how it was before that, live in about a minute.";
  }
};

async function history(env, w) {
  const list = await w.ghJson(env, "GET", "/commits?path=" + w.CONTENT_PATH + "&sha=" + encodeURIComponent(env.BASE_BRANCH) + "&per_page=8");
  return list.map(c => {
    const first = String(c.commit.message).split("\n")[0];
    return { id: c.sha.slice(0, 10), parent: c.parents[0] && c.parents[0].sha, date: c.commit.committer.date, editable: first.startsWith("Content: "), what: first.replace(/^Content: /, "") };
  });
}
function baliTime(iso) {
  return new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Makassar", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
}
