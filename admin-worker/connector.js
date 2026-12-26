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
    case "/photo": return photo(request, env, url, w);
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
function page(title, body, status = 200, csp = "") {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#f6f1ea;color:#2b2320;font:17px/1.5 system-ui,-apple-system,sans-serif}
main{width:100%;max-width:400px;background:#fff;border-radius:16px;padding:28px 24px;box-shadow:0 2px 16px rgba(60,40,20,.1)}
h1{font-size:23px;line-height:1.25;margin:0 0 10px}p{margin:0 0 16px}label{display:block;font-weight:600;margin-bottom:6px}
input{width:100%;font:inherit;padding:13px;border:1px solid #9b8d80;border-radius:10px}
button{width:100%;font:inherit;font-weight:600;padding:14px;margin-top:14px;border:0;border-radius:10px;background:#a84a14;color:#fff;cursor:pointer}
input:focus-visible,button:focus-visible{outline:3px solid #2b2320;outline-offset:2px}.err{color:#a3180f;font-weight:600}.small{font-size:14px;color:#655a52;margin:16px 0 0}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com; frame-ancestors 'none'; base-uri 'none'" + csp
  } });
}
function loginPage(p, error) {
  const hidden = FORM_FIELDS.map(k => `<input type="hidden" name="${k}" value="${esc(p[k])}">`).join("");
  return page("Connect Claude to the Salty Cowboy booking page",
    `<p>Use the same password as the booking page editor.</p><form method="post" action="/authorize">${hidden}
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
${error ? `<p class="err" role="alert" style="margin:10px 0 0">${esc(error)}</p>` : ""}<button type="submit">Connect</button></form>
<p class="small">Your Claude (${esc(new URL(p.redirect_uri).hostname)}) will be able to read and change the booking page: text, photos, prices, activities, start times, opening days and rider limits. It can also read the booking requests sent from the page. You only do this once.</p>`, error ? 401 : 200);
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
      capabilities: { tools: {} }, serverInfo: { name: "salty-cowboy-booking-page", title: "Salty Cowboy booking page", version: "1.1.0" }, instructions: INSTRUCTIONS
    });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      const run = Object.prototype.hasOwnProperty.call(RUN, params.name) ? RUN[params.name] : null;
      if (!run) return reply({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Unknown tool" } });
      try {
        return ok({ content: [{ type: "text", text: await run(params.arguments || {}, env, w, t.n, { issuer, pm: t.pm }) }] });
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
1. Call see_booking_page to get the current wording, prices, start times, activities and opening days, and the field name of each.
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
- Photos: a picture attached to this chat can't be sent to the page. Call get_photo_link and give the person the link. They tap it, choose the photo and press the button there. No confirmation code is needed.
- A new activity: ask for what is missing (name, what happens, session lengths with price and start times, how many people) in one short message, write the description yourself in the style of the others, then preview it. After it is published, offer the photo link for it.
- To take an activity off the page set visible to no. It can come back later. There is no permanent delete.
- booking_requests shows what customers sent from the page. A request is not a confirmed booking, and there are no names or phone numbers. Confirming, moving or cancelling happens on WhatsApp.
- The layout, colours and booking steps need Ro. The phone editor at ${EDITOR_URL} still works for texts, photos and prices.`;

const CHANGE_LIST = {
  type: "array", minItems: 1, maxItems: MAX_CHANGES, description: "The changes, one per field.",
  items: {
    type: "object", required: ["field"], additionalProperties: false,
    properties: {
      field: { type: "string", description: "Field name exactly as see_booking_page gives it, e.g. descs.beach, prices.beach.1hr, times.masterclass.1hr, rules.weightMax" },
      value: { type: "string", description: "The whole new value. Text: the full new English text. Price: e.g. \"IDR 1,600,000\". Times: every start time, comma separated, e.g. \"8:30am, 9:30am\". Rule: a whole number. Other fields: the format see_booking_page shows. Leave out only when changing just the Bahasa or Russian." },
      indonesian: { type: "string", description: "Text fields only: the full text in Bahasa Indonesia." },
      russian: { type: "string", description: "Text fields only: the full text in Russian." }
    }
  }
};
const NEW_LIST = {
  type: "array", maxItems: 5, description: "New activities to add to the page.",
  items: {
    type: "object", additionalProperties: false,
    required: ["category", "name", "name_indonesian", "name_russian", "description", "description_indonesian", "description_russian", "sessions", "max_people"],
    properties: {
      category: { type: "string", enum: ["Rides", "Photoshoots", "Lessons"], description: "Rides always ask for rider weight and experience, are priced per person, and follow the rider limits." },
      name: { type: "string" }, name_indonesian: { type: "string" }, name_russian: { type: "string" },
      description: { type: "string", description: "What a customer reads on the card, in English." }, description_indonesian: { type: "string" }, description_russian: { type: "string" },
      sessions: { type: "string", description: "Every session length with its price and start times, e.g. \"1hr = IDR 1,600,000 @ 8:00am, 5:00pm; 1.5hr = IDR 2,200,000 @ 8:00am\"" },
      min_people: { type: "integer", description: "Fewest people per booking. Default 1." },
      max_people: { type: "integer", description: "Most people per booking." },
      price_per_person: { type: "boolean", description: "Lessons and Photoshoots: true if the price is for each person, false if it is for the whole booking. Default false." },
      weight_check: { type: "boolean", description: "Lessons and Photoshoots: true if anyone sits on a horse, so the weight limit is asked. Default false." },
      ask_experience: { type: "boolean", description: "Lessons: true to ask each person's riding experience. Default false." },
      min_age: { type: "integer", description: "Minimum age, only if there is one." }
    }
  }
};
const TOOLS = [
  { name: "see_booking_page", title: "Read the booking page", description: "Read what the Salty Cowboy booking page says now: texts, prices, session lengths, start times, group sizes, opening days, the course schedule and rules, each with its field name. Call this before any change.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      activity: { type: "string", description: "Only this activity's id, e.g. masterclass (horse grooming). Leave out for everything." },
      translations: { type: "boolean", description: "Also show the Bahasa Indonesia and Russian texts." } } },
    annotations: { title: "Read the booking page", readOnlyHint: true, openWorldHint: false } },
  { name: "preview_changes", title: "Preview changes", description: "Check changes and see before and after, without publishing anything. Returns the confirmation code publish_changes needs. Show the result to the person and get their yes.",
    inputSchema: { type: "object", additionalProperties: false, properties: { changes: CHANGE_LIST, new_activities: NEW_LIST } },
    annotations: { title: "Preview changes", readOnlyHint: true, openWorldHint: false } },
  { name: "publish_changes", title: "Publish changes", description: "Put previewed changes on the live booking page, where customers see them within about a minute. Only after the person has seen the preview and said yes to it.",
    inputSchema: { type: "object", required: ["confirmation_code"], additionalProperties: false, properties: {
      changes: { ...CHANGE_LIST, description: "Exactly the changes that were previewed." },
      new_activities: { ...NEW_LIST, description: "Exactly the new activities that were previewed." },
      confirmation_code: { type: "string", description: "The code preview_changes returned." },
      summary: { type: "string", description: "A few words on what changed, for the history, e.g. \"Grooming mornings only\"." } } },
    annotations: { title: "Publish changes", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
  { name: "get_photo_link", title: "Get a link to change a photo", description: "Make a private link where the person can put a new photo on the booking page from their phone or computer. The link needs no password, works for 30 minutes and is for this one photo. Nothing changes until they choose a photo there and press the button.",
    inputSchema: { type: "object", required: ["photo"], additionalProperties: false, properties: {
      photo: { type: "string", description: "Which photo: an activity id for its main photo (e.g. beach), a photoshoot id with .gallery1 to .gallery4 for the small photos inside it (e.g. photo_stable.gallery2), or Rides, Photoshoots or Lessons for the category photo." } } },
    annotations: { title: "Get a link to change a photo", readOnlyHint: true, openWorldHint: false } },
  { name: "booking_requests", title: "See booking requests", description: "Read the booking requests customers sent from the page: when, which activity, dates, people and price. No names, and it does not know which ones were confirmed on WhatsApp.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      visit_from: { type: "string", description: "Only requests for visits on or after this date, YYYY-MM-DD." },
      visit_to: { type: "string", description: "Only requests for visits on or before this date, YYYY-MM-DD." },
      sent_in_last_days: { type: "integer", description: "Only requests sent in the last this many days." } } },
    annotations: { title: "See booking requests", readOnlyHint: true, openWorldHint: false } },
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

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const OPENING_FIELDS = {
  closedWeekdays: { name: "closed_days", label: "Days of the week the stable is closed (comma separated, or none)" },
  morningOnly: { name: "morning_only_days", label: "Days open in the morning only (comma separated, or none)" },
  closedDates: { name: "closed_dates", label: "Single dates with no bookings (YYYY-MM-DD, a range is 2027-03-19 to 2027-03-22, or none)" }
};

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
  // Activities, session lengths, opening days and the course schedule (26 Dec 2026
  // CONNECTOR-SETUP). applySetup in index.html reads the same shape.
  const setup = c.setup || {}, ownActs = setup.activities || {};
  const acts = d.activities.map(a => ({ ...a, ...(ownActs[a.id] || {}), base: a, baseDurations: a.durations }));
  for (const id of Object.keys(ownActs)) if (!d.activities.some(a => a.id === id)) acts.push({ minPeople: 1, ...ownActs[id], id, added: true, riding: ownActs[id].category === "Rides", photoshoot: ownActs[id].category === "Photoshoots" });
  const yes = b => b ? "yes" : "no";
  const livePrices = (c.text && c.text.en && c.text.en.prices) || {};
  for (const a of acts) {
    const { id } = a, name = activityName(id), ownLengths = a.added || !!(ownActs[id] && ownActs[id].durations);
    fields["visible." + id] = { kind: "visible", label: name + ": shown on the page (yes or no)", activity: id, get: () => yes(!a.hidden), initial: () => yes(!(a.base && a.base.hidden)) };
    for (const m of ["activities", "descs", "includes", "notIncluded", "groups"]) if (d.textMaps.includes(m)) addText(m + "." + id, name + ": " + MAP_LABELS[m], m + "|" + id, id);
    if (a.added) for (const m of ["includes", "notIncluded"]) fields[m + "." + id] = { kind: "text", label: name + ": " + MAP_LABELS[m], key: m + "|" + id, activity: id, get: lang => leaf(lang, m + "|" + id) || "", initial: () => undefined };
    const sessions = a.durations.map((len, i) => {
      const own = ownLengths ? null : d.text.en.prices[id][i];
      const live = Array.isArray(livePrices[id]) ? livePrices[id] : [];
      const usual = ownLengths ? null : d.times[id] && d.times[id][len];
      const set = c.times && c.times[id] && c.times[id][len];
      return { len, price: live[i] || own, own, times: Array.isArray(set) ? set : usual, usual };
    });
    a.sessions = sessions;
    if (!a.course) {
      const show = l => l.map(x => x.len + " = " + x.price + " @ " + x.times.join(", ")).join("; ");
      fields["sessions." + id] = { kind: "sessions", label: name + ": session lengths, each with its price and start times", activity: id, get: () => show(sessions),
        initial: () => a.added ? undefined : show(a.baseDurations.map((len, i) => ({ len, price: d.text.en.prices[id][i], times: d.times[id][len] }))) };
      if (!a.guidedRide) fields["people." + id] = { kind: "people", label: name + ": people per booking", activity: id, riding: a.riding, get: () => a.minPeople + " to " + a.maxPeople, initial: () => a.added ? undefined : a.base.minPeople + " to " + a.base.maxPeople };
    }
    if (a.added) {
      const flag = (k, label) => { fields[k + "." + id] = { kind: "flag", label: name + ": " + label + " (yes or no)", activity: id, key: k, get: () => yes(a[k]), initial: () => undefined }; };
      if (!a.riding) { flag("perPerson", "price is per person"); flag("weight", "asks for rider weight"); }
      if (!a.photoshoot) flag("experience", "asks for riding experience");
    }
    sessions.forEach((x, index) => {
      fields["prices." + id + "." + x.len] = { kind: "price", label: name + ": price, " + x.len, activity: id, index, get: () => x.price, initial: () => x.own };
      if (x.times && !a.course) fields["times." + id + "." + x.len] = { kind: "times", label: name + ": start times, " + x.len, activity: id, len: x.len, get: () => x.times.join(", "), initial: () => x.usual ? x.usual.join(", ") : undefined };
    });
  }
  const opening = { ...d.opening, ...(setup.opening || {}) };
  const dayList = l => l.length ? l.slice().sort((x, y) => (x || 7) - (y || 7)).map(x => DAYS[x]).join(", ") : "none";
  const show = { closedWeekdays: dayList, morningOnly: dayList, closedDates: l => l.length ? l.join(", ") : "none" };
  for (const k of Object.keys(OPENING_FIELDS)) fields["opening." + OPENING_FIELDS[k].name] = { kind: "opening", label: OPENING_FIELDS[k].label, key: k, get: () => show[k](opening[k]), initial: () => show[k](d.opening[k]) };
  const showCourse = l => l.map(x => DAYS[x.dow] + " " + x.start + " to " + x.end).join(", ");
  fields["course.schedule"] = { kind: "course", label: "Horse Whisperer Course: days and times, all in one week", get: () => showCourse(setup.course || d.course), initial: () => showCourse(d.course) };
  for (const k of Object.keys(d.rules)) fields["rules." + k] = { kind: "rule", label: RULE_LABELS[k] || k, rule: k, get: () => String(c.rules && Number.isInteger(c.rules[k]) ? c.rules[k] : d.rules[k]), initial: () => String(d.rules[k]) };
  return { d, content: c, sha: draft.sha, fields, acts };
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
  if (!list.length) fail(w, "There has to be at least one start time. To stop offering a length, change the activity's session lengths. To stop offering the activity, set visible to no.");
  if (list.length > 12) fail(w, "That is more than 12 start times. Please choose fewer.");
  return [...new Set(list)].sort((a, b) => minutes(a) - minutes(b)).join(", ");
}

function cleanLength(v, w) {
  const m = /^(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minutes)$/i.exec(v.trim());
  const mins = m ? Math.round(+m[1].replace(",", ".") * (/^h/i.test(m[2]) ? 60 : 1)) : 0;
  if (mins >= 60 && mins <= 720 && mins % 30 === 0) return mins / 60 + "hr";
  if (mins >= 10 && mins <= 99) return mins + "min";
  return fail(w, `"${v.trim()}" is not a session length the page can use. Use whole or half hours like 1hr or 1.5hr, or 10 to 99 minutes like 45min.`);
}
// "1hr = IDR 1,600,000 @ 8:00am, 5:00pm; 1.5hr = ..."
function parseSessions(v, w) {
  const list = v.split(/[;\n]/).map(x => x.trim()).filter(Boolean).map(x => {
    const m = /^([^=@]+)=([^=@]+)@([^=@]+)$/.exec(x);
    if (!m) fail(w, `"${x}" is not clear. Write each session as: 1hr = IDR 1,600,000 @ 8:00am, 5:00pm`);
    return { len: cleanLength(m[1], w), price: cleanPrice(m[2], w), times: cleanTimeList(m[3], w).split(", ") };
  });
  if (!list.length || list.length > 6) fail(w, "An activity needs 1 to 6 session lengths.");
  if (new Set(list.map(x => x.len)).size !== list.length) fail(w, "The same session length is in the list twice.");
  return list;
}
const sessionText = l => l.map(x => x.len + " = " + x.price + " @ " + x.times.join(", ")).join("; ");
function cleanPeople(min, max, riding, maxRiders, label, w) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min || max > 20) fail(w, `${label}: people per booking has to be 1 to 20, like "1 to 4".`);
  if (riding && max > maxRiders) fail(w, `${label}: a ride can take at most ${maxRiders} riders, the limit for all rides.`);
  return min + " to " + max;
}
function parseDays(v, w) {
  if (/^none$/i.test(v)) return [];
  return [...new Set(v.split(",").map(x => {
    const i = DAYS.findIndex(d => x.trim().length >= 3 && d.toLowerCase().startsWith(x.trim().toLowerCase().replace(/s$/, "")));
    return i < 0 ? fail(w, `"${x.trim()}" is not a day of the week.`) : i;
  }))];
}
function parseDates(v, w) {
  if (/^none$/i.test(v)) return [];
  const day = x => {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(x) ? Date.parse(x + "T00:00:00Z") : NaN;
    if (isNaN(t) || new Date(t).toISOString().slice(0, 10) !== x) fail(w, `"${x}" is not a date like 2027-03-19.`);
    return t;
  };
  const out = new Set();
  for (const part of v.split(",").map(x => x.trim()).filter(Boolean)) {
    const [a, b = a, more] = part.split(/\s+to\s+/);
    if (more !== undefined || day(b) < day(a) || day(b) - day(a) > 366 * 864e5) fail(w, `"${part}" is not a clear range of dates.`);
    for (let t = day(a); t <= day(b); t += 864e5) out.add(new Date(t).toISOString().slice(0, 10));
  }
  if (!out.size) fail(w, "Give the dates, or none.");
  if (out.size > 400) fail(w, "That is more than 400 closed dates. Leave out the ones in the past.");
  return [...out].sort();
}
function parseCourse(v, w) {
  const list = v.split(",").map(x => {
    const m = /^([a-z]+)\s+(.+?)\s*(?:-|to)\s*(.+)$/i.exec(x.trim());
    if (!m) fail(w, `"${x.trim()}" is not clear. Write each day like: Monday 8:30am to 12:00pm`);
    const r = { dow: parseDays(m[1], w)[0], start: cleanTimeList(m[2], w), end: cleanTimeList(m[3], w) };
    if (r.dow === undefined || minutes(r.end) <= minutes(r.start)) fail(w, `"${x.trim()}" has to end after it starts.`);
    return r;
  }).sort((a, b) => a.dow - b.dow);
  if (list.length < 2 || list.length > 6 || new Set(list.map(x => x.dow)).size !== list.length || list.some(x => !x.dow)) fail(w, "The course needs 2 to 6 different days, Monday to Saturday, all in one week.");
  return list;
}
const YES = v => /^(yes|y|true)$/i.test(v) ? "yes" : /^(no|n|false)$/i.test(v) ? "no" : null;
// The value of a setup field, always written the one way see_booking_page writes it.
function cleanSetupValue(f, v, s, w) {
  if (f.kind === "visible" || f.kind === "flag") return YES(v) || fail(w, `${f.label} has to be yes or no.`);
  if (f.kind === "sessions") return sessionText(parseSessions(v, w));
  if (f.kind === "people") {
    const m = /^(\d{1,2})(?:\s*(?:to|-)\s*(\d{1,2}))?$/.exec(v);
    // Checked against the limit for all rides once every change is known.
    return cleanPeople(m ? (m[2] ? +m[1] : 1) : NaN, m ? +(m[2] || m[1]) : NaN, false, 0, f.label, w);
  }
  if (f.kind === "opening") {
    if (f.key === "closedDates") return parseDates(v, w).join(", ") || "none";
    const l = parseDays(v, w);
    if (f.key === "closedWeekdays" && l.length === 7) fail(w, "The stable can't be closed every day of the week.");
    return l.sort((x, y) => (x || 7) - (y || 7)).map(x => DAYS[x]).join(", ") || "none";
  }
  return parseCourse(v, w).map(x => DAYS[x.dow] + " " + x.start + " to " + x.end).join(", ");
}
const SETUP_KINDS = ["visible", "flag", "sessions", "people", "opening", "course"];

// New activities, checked and in one fixed shape. The id is made from the name.
function checkNew(raw, s, w) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 5) fail(w, "Please add at most 5 activities at a time.");
  if (raw.length + s.acts.filter(a => a.added).length > 30) fail(w, "The page already has 30 added activities. Please ask Ro.");
  const taken = new Set(s.acts.flatMap(a => [a.id, a.slug || a.id.slice(4).replace(/_/g, "-")]));
  return raw.map(n => {
    if (!n || !s.d.categories.includes(n.category)) fail(w, "A new activity goes under " + s.d.categories.join(", ") + ".");
    const text = (k, max) => {
      const v = typeof n[k] === "string" ? cleanText(n[k]) : "";
      if (!v || v.length > max) fail(w, `The new activity needs ${k.replace(/_/g, " ")}, at most ${max} characters.`);
      return v;
    };
    const o = { category: n.category };
    for (const k of ["name", "name_indonesian", "name_russian"]) o[k] = text(k, 80).replace(/\s+/g, " ");
    for (const k of ["description", "description_indonesian", "description_russian"]) o[k] = text(k, 5000);
    if (s.acts.some(a => s.fields["activities." + a.id].get("en").toLowerCase() === o.name.toLowerCase())) fail(w, `There is already an activity called "${o.name}". If it is hidden, set visible to yes instead.`);
    const slug = (o.name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "activity").slice(0, 30).replace(/_+$/, "").padEnd(2, "x");
    let id = "new_" + slug;
    for (let i = 2; taken.has(id) || taken.has(id.slice(4).replace(/_/g, "-")); i++) id = "new_" + slug + "_" + i;
    taken.add(id).add(id.slice(4).replace(/_/g, "-"));
    o.id = id;
    o.sessions = parseSessions(String(n.sessions || ""), w);
    const riding = n.category === "Rides";
    o.min = n.min_people === undefined ? 1 : n.min_people;
    o.max = n.max_people;
    cleanPeople(o.min, o.max, false, 0, o.name, w);
    o.riding = riding;
    o.perPerson = riding || n.price_per_person === true;
    o.weight = riding || n.weight_check === true;
    o.experience = riding || (n.category === "Lessons" && n.ask_experience === true);
    if (n.min_age !== undefined && (!Number.isInteger(n.min_age) || n.min_age < 1 || n.min_age > 18)) fail(w, "The minimum age has to be 1 to 18.");
    if (n.min_age !== undefined && n.category === "Photoshoots") fail(w, "Photoshoots don't ask for ages, so a minimum age can't be checked. Put it in the description instead.");
    o.minAge = n.min_age || 0;
    return o;
  });
}
const newText = (o) => [
  `NEW ACTIVITY under ${o.category}: ${o.name}`, o.description, "Sessions: " + sessionText(o.sessions),
  `People per booking: ${o.min} to ${o.max}`, "Price is " + (o.perPerson ? "per person" : "for the whole booking"),
  "Asks for rider weight: " + (o.weight ? "yes" : "no") + ". Asks for riding experience: " + (o.experience ? "yes" : "no") + "." + (o.minAge ? " Minimum age: " + o.minAge + "." : ""),
  "Bahasa Indonesia: " + o.name_indonesian + ". " + o.description_indonesian, "Russian: " + o.name_russian + ". " + o.description_russian, ""
];

function checkChanges(raw, s, w, adding = []) {
  if (raw === undefined && adding.length) raw = [];
  if (!Array.isArray(raw) || !(raw.length || adding.length)) fail(w, "No changes were given.");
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
      const v = f.kind === "price" ? cleanPrice(c[k], w) : f.kind === "times" ? cleanTimeList(c[k], w) : SETUP_KINDS.includes(f.kind) ? cleanSetupValue(f, c[k].trim(), s, w) : cleanText(c[k]);
      if (f.kind === "rule" && !/^\d{1,3}$/.test(v)) fail(w, `${f.label} has to be a whole number.`);
      if (f.kind === "text" && !v) fail(w, `${f.label} can't be empty.`);
      if (v.length > 5000 && !SETUP_KINDS.includes(f.kind)) fail(w, `${f.label} is too long. The most is 5,000 characters.`);
      item[k] = f.kind === "rule" ? String(+v) : v;
    }
    if (item.value === undefined && item.indonesian === undefined && item.russian === undefined) fail(w, `${name} has no new value.`);
    const same = (item.value === undefined || item.value === f.get("en")) &&
      Object.keys(LANG_NAMES).every(k => item[k] === undefined || item[k] === f.get(LANG_NAMES[k]));
    if (!same) out.push(item);
  }
  if (!out.length && !adding.length) fail(w, "The page already says exactly that, so there is nothing to change.");
  const r = {};
  for (const k of Object.keys(s.d.rules)) { const c = out.find(x => x.field === "rules." + k); r[k] = +(c ? c.value : s.fields["rules." + k].get()); }
  // Same limits as cleanRules in index.html.
  if (r.weightMax < 40 || r.weightMax > 150) fail(w, "The maximum rider weight has to be between 40 and 150kg.");
  if (r.heavyFrom < 30 || r.heavyFrom > r.weightMax) fail(w, "The heavier rider weight has to be between 30kg and the maximum rider weight.");
  if (r.maxRiders < 1 || r.maxRiders > 10) fail(w, "Riders per ride has to be between 1 and 10.");
  if (r.maxHeavy > r.maxRiders) fail(w, "Heavier riders per booking can't be more than the riders per ride.");
  // The rest have to make sense together.
  const next = name => { const c = out.find(x => x.field === name); return c && c.value !== undefined ? c.value : s.fields[name].get("en"); };
  for (const c of out) {
    const f = s.fields[c.field];
    if (f.kind === "sessions" && out.some(x => ["price", "times"].includes(s.fields[x.field].kind) && s.fields[x.field].activity === f.activity)) fail(w, `${f.label}: put the prices and start times in this one change, not in separate ones.`);
    if (f.kind === "people" && f.riding) cleanPeople(...c.value.split(" to ").map(Number), true, r.maxRiders, f.label, w);
  }
  for (const o of adding) cleanPeople(o.min, o.max, o.riding, r.maxRiders, o.name, w);
  for (const cat of s.d.categories) {
    if (!s.acts.some(a => a.category === cat && next("visible." + a.id) === "yes") && !adding.some(o => o.category === cat)) fail(w, `${cat} would have nothing left to book. Keep at least one activity there, or ask Ro to take the whole category off.`);
  }
  const closed = parseDays(next("opening.closed_days"), w), clash = parseCourse(next("course.schedule"), w).find(x => closed.includes(x.dow));
  if (clash) fail(w, `The Horse Whisperer Course runs on ${DAYS[clash.dow]}, which would be closed. Change the course days in the same go.`);
  return out;
}

// Ties a yes to these exact changes, this person and the page as it was when they saw the preview.
async function confirmationCode(changes, adding, s, who, env, w) {
  return (await w.sign("mcp1-confirm:" + JSON.stringify([who, s.sha, changes.map(c => [c.field, c.value, c.indonesian, c.russian]), adding]), env)).slice(0, 10);
}

// New content.js, holding only what differs from the page's own values, like the phone editor.
function applyChanges(changes, adding, s) {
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
      const { sessions } = s.acts.find(a => a.id === f.activity);
      const live = content.text && content.text.en && content.text.en.prices && content.text.en.prices[f.activity];
      const list = sessions.map((x, i) => i === f.index ? c.value : (live && live[i]) || x.price);
      put(["text", "en", "prices", f.activity], list.every((v, i) => v === sessions[i].own) ? null : list, null);
    } else if (f.kind === "visible") {
      const own = f.initial();
      put(["setup", "activities", f.activity, "hidden"], c.value === own ? null : c.value === "no", null);
    } else if (f.kind === "flag") put(["setup", "activities", f.activity, f.key], c.value === "yes", null);
    else if (f.kind === "people") {
      const [min, max] = c.value.split(" to ").map(Number), back = c.value === f.initial();
      put(["setup", "activities", f.activity, "minPeople"], back ? null : min, null);
      put(["setup", "activities", f.activity, "maxPeople"], back ? null : max, null);
    } else if (f.kind === "sessions") {
      const list = parseSessions(c.value), a = s.acts.find(x => x.id === f.activity);
      const usual = !a.added && list.map(x => x.len).join() === a.baseDurations.join();
      put(["setup", "activities", f.activity, "durations"], usual ? null : list.map(x => x.len), null);
      const own = usual ? s.d.text.en.prices[f.activity] : [];
      put(["text", "en", "prices", f.activity], list.every((x, i) => x.price === own[i]) ? null : list.map(x => x.price), null);
      put(["times", f.activity], null, null);
      for (const x of list) if (!usual || x.times.join() !== s.d.times[f.activity][x.len].join()) put(["times", f.activity, x.len], x.times, null);
    } else if (f.kind === "opening") {
      put(["setup", "opening", f.key], c.value === f.initial() ? null : f.key === "closedDates" ? parseDates(c.value) : parseDays(c.value).sort(), null);
    } else if (f.kind === "course") {
      put(["setup", "course"], c.value === f.initial() ? null : parseCourse(c.value), null);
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
  for (const o of adding) {
    put(["setup", "activities", o.id], { category: o.category, durations: o.sessions.map(x => x.len), minPeople: o.min, maxPeople: o.max, perPerson: o.perPerson, weight: o.weight, experience: o.experience, ...(o.minAge ? { minAge: o.minAge } : {}) }, null);
    put(["text", "en", "prices", o.id], o.sessions.map(x => x.price), null);
    put(["times", o.id], Object.fromEntries(o.sessions.map(x => [x.len, x.times])), null);
    for (const [map, k] of [["activities", "name"], ["descs", "description"]]) {
      put(["text", "en", map, o.id], o[k], null);
      for (const l of Object.keys(LANG_NAMES)) given[LANG_NAMES[l]][map + "|" + o.id] = o[k + "_" + l];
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
      if (c.value.split(", ").every(t => minutes(t) >= 720)) notes.push("With no morning time this can't be booked on days that are open in the morning only.");
    }
    if (f.kind === "sessions" || f.kind === "people") {
      const k = "descs." + f.activity;
      if (texts.includes(k) && /\d/.test(s.fields[k].get("en"))) notes.push(`${s.fields[k].label} (${k}) has numbers in it. Check it still matches: "${s.fields[k].get("en")}"`);
    }
    if (f.kind === "opening") notes.push("This only stops new requests. Bookings already agreed on WhatsApp stay as they are.");
    if (f.kind === "visible" && c.value === "no") notes.push("Its texts, prices and photos are kept, so it can come back any time.");
    if (f.kind === "course") for (const k of ["descs.whisper", "includes.whisper"]) if (texts.includes(k)) notes.push(`${s.fields[k].label} (${k}) describes the schedule. Check it still matches: "${s.fields[k].get("en")}"`);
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
    if (only && !s.acts.some(a => a.id === only)) fail(w, "Unknown activity. The ids are: " + s.acts.map(a => a.id + " (" + s.fields["activities." + a.id].get("en") + ")").join(", ") + ".");
    const lines = ["What the booking page says now. Each line is: label [field name], then the value.", ""];
    for (const k of Object.keys(s.fields)) {
      const f = s.fields[k];
      if (only && f.activity !== only) continue;
      // A hidden activity is one line, unless it was asked for. Sessions already hold every price and time.
      if (!only && f.kind !== "visible" && s.acts.some(a => a.hidden && a.id === f.activity)) continue;
      lines.push(f.label + " [" + k + "]", f.get("en") || "(empty)");
      if (args.translations && f.kind === "text") lines.push("Bahasa Indonesia: " + (f.get("id") || "(empty)"), "Russian: " + (f.get("ru") || "(empty)"));
      lines.push("");
    }
    lines.push("On days that are open in the morning only, afternoon start times are hidden automatically. Photos are changed with get_photo_link.");
    return lines.join("\n");
  },

  async preview_changes(args, env, w, who) {
    const s = await site(env, w);
    const adding = checkNew(args.new_activities, s, w);
    const changes = checkChanges(args.changes, s, w, adding);
    const lines = ["Nothing is published yet.", "", ...adding.flatMap(newText)];
    for (const c of changes) {
      const f = s.fields[c.field];
      lines.push(f.label);
      if (c.value !== undefined) lines.push("Now: " + (f.get("en") || "(empty)"), "New: " + c.value);
      for (const k of Object.keys(LANG_NAMES)) if (c[k] !== undefined) lines.push("New " + k + ": " + c[k]);
      lines.push("");
    }
    const notes = alsoCheck(changes, s);
    if (notes.length) lines.push("Also check:", ...notes.map(n => "- " + n), "");
    lines.push("Show the person what changes and ask for a yes. Then call publish_changes with exactly the same input and this confirmation code: " + await confirmationCode(changes, adding, s, who, env, w));
    return lines.join("\n");
  },

  async publish_changes(args, env, w, who) {
    const s = await site(env, w);
    const adding = checkNew(args.new_activities, s, w);
    const changes = checkChanges(args.changes, s, w, adding);
    if (!(await w.sameSecret(String(args.confirmation_code || ""), await confirmationCode(changes, adding, s, who, env, w), env))) {
      fail(w, "Nothing was published. These are not exactly the changes that were previewed, or the page has changed since. Call preview_changes again and show the person the new preview.");
    }
    const { content, given } = applyChanges(changes, adding, s);
    const labels = [...adding.map(o => "New activity: " + o.name), ...changes.map(c => s.fields[c.field].label)].join("; ");
    const done = await w.commitContent(env, who, { content, given, baseSha: s.sha, from: "Claude", summary: String(args.summary || "").trim() || labels });
    return "Published: " + labels + ". It is live on the booking page in about a minute (a phone that already has the page open needs a refresh)." +
      (done.translated === "failed" ? " The automatic translation did not work, so the Bahasa and Russian still have the old text. Send your own translations as another change." : "") +
      (adding.length ? " A new activity shows its category's photo until it has its own: offer get_photo_link for " + adding.map(o => o.id).join(", ") + "." : "") +
      " If it is not right, undo_last_change puts it back.";
  },

  async get_photo_link(args, env, w, who, { issuer, pm }) {
    const s = await site(env, w);
    const place = photoPlace(String(args.photo || ""), s);
    if (!place) fail(w, "There is no photo with that name. Use one of: " + s.d.categories.join(", ") + ", " + s.acts.map(a => a.id + (galleryOf(a.id, s) ? " (also " + a.id + ".gallery1 to .gallery4)" : "")).join(", ") + ".");
    const link = issuer + "/photo?t=" + await seal({ t: "photo", n: who, pm, p: String(args.photo), exp: now() + PHOTO_SECONDS }, env, w);
    return `Link to change this photo: ${place.label}\n${link}\n\nGive the person this link as it is. They open it on their phone or computer, choose the photo, look at it and press the button. It works for 30 minutes and only for this photo. It is live about a minute after they press the button, and undo_last_change can put the old photo back.`;
  },

  async booking_requests(args, env, w) {
    for (const k of ["visit_from", "visit_to"]) if (args[k] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(args[k]))) fail(w, k + " has to be a date like 2027-03-19.");
    const [log, s] = await Promise.all([w.analytics(env), site(env, w)]);
    if (!log.rows) fail(w, "The booking requests can't be read right now. Try again in a minute, and tell Ro if it keeps happening.");
    const all = log.rows.map(r => Object.fromEntries(log.columns.map((c, i) => [c, r[i]]))).filter(o => !isNaN(Date.parse(o.ts_server)));
    const since = args.sent_in_last_days > 0 ? Date.now() - args.sent_in_last_days * 864e5 : 0;
    const list = all.filter(o => {
      const dates = String(o.dates_iso || "").split(",").filter(Boolean);
      return Date.parse(o.ts_server) >= since && (!(args.visit_from || args.visit_to) || dates.some(d => (!args.visit_from || d >= args.visit_from) && (!args.visit_to || d <= args.visit_to)));
    }).sort((a, b) => Date.parse(b.ts_server) - Date.parse(a.ts_server));
    if (!list.length) return "No booking requests" + (all.length ? " match that. There are " + all.length + " in total." : " yet.");
    const name = id => s.fields["activities." + id] ? s.fields["activities." + id].get("en") : id;
    const line = o => "- " + [
      "sent " + baliTime(o.ts_server), [o.activity_id && name(o.activity_id), o.duration].filter(Boolean).join(", "),
      "for " + (String(o.dates_iso || "").split(",").join(" and ") || "no date"), o.num_people + (+o.num_people === 1 ? " person" : " people"),
      o.total_price ? "IDR " + String(o.total_price).replace(/\D/g, "").replace(/\B(?=(\d{3})+$)/g, ",") : "", o.outcome ? "outcome: " + o.outcome : ""
    ].filter(Boolean).join("; ");
    return `${list.length} booking request${list.length === 1 ? "" : "s"}, latest first${list.length > 60 ? ", the first 60 shown" : ""}. These are requests sent from the page, not confirmed bookings. Names and what was agreed are in WhatsApp.\n` + list.slice(0, 60).map(line).join("\n");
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

// ─── Photos ──────────────────────────────────────────────────────────────────
// Claude can't pass on a picture from the chat, so it hands out a link instead. The link is
// signed, names one photo, and stops working after 30 minutes or when the password changes.

const PHOTO_SECONDS = 1800;
const SITE = "https://book.saltycowboybali.com/";
function galleryOf(id, s) {
  const own = s.d.photos.activities[id] && s.d.photos.activities[id].gallery;
  const live = s.content.photos && s.content.photos.activities && s.content.photos.activities[id] && s.content.photos.activities[id].gallery;
  return Array.isArray(own) && own.length ? own.map((g, i) => (Array.isArray(live) && live[i]) || g) : null;
}
function photoPlace(name, s) {
  const photos = s.content.photos || {}, own = s.d.photos;
  if (s.d.categories.includes(name)) return { cat: name, label: name + ", the photo on the first screen", now: (photos.categories || {})[name] || (own.categories || {})[name] };
  const [id, slot, more] = name.split(".");
  const a = s.acts.find(x => x.id === id);
  if (!a || more !== undefined) return null;
  const label = s.fields["activities." + id].get("en");
  if (slot === undefined) {
    const p = { ...own.activities[id], ...((photos.activities || {})[id] || {}) };
    return { id, label: label + ", main photo", now: p.image, position: p.imagePosition, crop: true };
  }
  const m = /^gallery([1-4])$/.exec(slot), gallery = m && galleryOf(id, s);
  return gallery && gallery[m[1] - 1] ? { id, slot: m[1] - 1, gallery, label: label + ", small photo " + m[1], now: gallery[m[1] - 1] } : null;
}

async function photo(request, env, url, w) {
  if (request.method !== "GET" && request.method !== "POST") return reply({ error: "Not found" }, 404);
  const saving = request.method === "POST";
  const stop = (msg, status) => saving ? reply({ error: msg }, status) : page("This link doesn't work any more", "<p>" + esc(msg) + "</p>", status);
  let body = null;
  if (saving) {
    const text = await request.text();
    if (text.length > w.MAX_UPLOAD_BYTES * 1.4) return stop("That photo is too large. Please choose another one.", 413);
    try { body = JSON.parse(text); } catch (e) { body = null; }
  }
  const t = await unseal(saving ? body && body.t : url.searchParams.get("t"), "photo", env, w);
  if (!t || !(await stillAllowed(t, env, w))) return stop("Please ask Claude for a new photo link.", 401);
  try {
    const s = await site(env, w);
    const place = photoPlace(t.p, s);
    if (!place) return stop("That photo is not on the booking page any more. Please ask Claude for a new link.", 404);
    if (!saving) return photoPage(url.searchParams.get("t"), place);
    const jpg = typeof body.jpg === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(body.jpg) ? body.jpg : "";
    if (!jpg.startsWith("/9j/") || jpg.length < 100) return stop("That is not a photo this page can use. Please choose another one.", 400);
    const name = t.p.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36) + ".jpg";
    const src = "images/uploads/" + name;
    const content = JSON.parse(JSON.stringify(s.content));
    const photos = content.photos = content.photos || {};
    if (place.cat) (photos.categories = photos.categories || {})[place.cat] = src;
    else {
      const acts = photos.activities = photos.activities || {}, p = acts[place.id] = acts[place.id] || {};
      if (place.gallery) p.gallery = place.gallery.map((g, i) => i === place.slot ? src : g);
      else { p.image = src; p.imagePosition = "center " + (Number.isInteger(body.y) && body.y >= 0 && body.y <= 100 ? body.y : 50) + "%"; }
    }
    await w.commitContent(env, t.n, { content, uploads: [{ name, base64: jpg }], baseSha: s.sha, from: "Claude", summary: "New photo: " + place.label });
    return reply({ ok: true });
  } catch (e) {
    if (!e.status) console.error(e && e.stack || e);
    return stop(e.status === 409 ? "Someone else saved a change at the same moment. Please press the button again." : e.status ? e.message : "Something went wrong. Please try again in a minute.", e.status || 500);
  }
}

function photoPage(t, place) {
  const nonce = crypto.randomUUID();
  const now = place.now ? `<p class="small" style="margin:0 0 6px">On the page now</p><img class="now" src="${esc(SITE + place.now)}" alt="The photo on the page now">` : "";
  return page("Change a photo", `<p id="which"><b>${esc(place.label)}</b></p>
<style>img.now,#view{width:100%;height:200px;object-fit:cover;border-radius:10px;display:block;background:#eee}#view{height:240px}[hidden]{display:none!important}
#pick{position:absolute;opacity:0;width:1px;height:1px;padding:0}label.btn{text-align:center;padding:14px;margin:14px 0 0;border:2px solid #a84a14;border-radius:10px;color:#8a3b0e;cursor:pointer}
#pick:focus-visible+label.btn{outline:3px solid #2b2320;outline-offset:2px}input[type=range]{padding:0;border:0;height:44px;accent-color:#a84a14}button:disabled{opacity:.6}</style>
<div id="old">${now}</div>
<div id="fresh" hidden><p class="small" style="margin:0 0 6px">Your new photo</p><img id="view" alt="Your new photo">
${place.crop ? '<label for="y" style="margin:14px 0 0">Move the photo up or down</label><input id="y" type="range" min="0" max="100" value="50">' : ""}</div>
<input id="pick" type="file" accept="image/*"><label class="btn" for="pick" id="pickText">Choose a photo</label>
<button id="save" type="button" hidden>Put it on the booking page</button>
<p id="msg" role="status" style="margin:14px 0 0"></p>
<script nonce="${nonce}">
(function () {
  var $ = function (id) { return document.getElementById(id); }, jpg = "", T = ${JSON.stringify(String(t)).replace(/</g, "\\u003c")};
  function say(text, bad) { $("msg").textContent = text; $("msg").className = bad ? "err" : ""; }
  $("pick").addEventListener("change", function () {
    var f = $("pick").files[0];
    if (!f) return;
    say("Getting your photo ready...");
    var u = URL.createObjectURL(f), img = new Image();
    img.onerror = function () { URL.revokeObjectURL(u); say("This photo can't be opened. Please choose another one.", true); };
    img.onload = function () {
      var k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      var x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      var data = c.toDataURL("image/jpeg", 0.85);
      jpg = data.slice(data.indexOf(",") + 1);
      $("view").src = data;
      $("old").hidden = true; $("fresh").hidden = false; $("save").hidden = false;
      $("pickText").textContent = "Choose a different photo";
      say("");
    };
    img.src = u;
  });
  if ($("y")) $("y").addEventListener("input", function () { $("view").style.objectPosition = "center " + $("y").value + "%"; });
  $("save").addEventListener("click", function () {
    $("save").disabled = true;
    say("Saving...");
    fetch("/photo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: T, jpg: jpg, y: $("y") ? +$("y").value : 50 }) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.error) throw new Error(d.error);
        ["save", "pickText"].forEach(function (id) { $(id).hidden = true; });
        $("pick").disabled = true;
        if ($("y")) { $("y").hidden = true; document.querySelector('label[for="y"]').hidden = true; }
        say("Done! It is on the booking page in about a minute. You can close this and go back to Claude.");
      })
      .catch(function (e) { $("save").disabled = false; say(e instanceof TypeError || e instanceof SyntaxError ? "No connection. Please try again." : e.message, true); });
  });
})();
</script>`, 200, `; script-src 'nonce-${nonce}'; img-src data: blob: https://book.saltycowboybali.com; connect-src 'self'`);
}
