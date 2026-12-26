// Salty Cowboy admin Worker (29 Nov 2026 ADMIN-EDITOR).
//
// The admin page (/admin/) talks only to this Worker. It checks each editor's
// password and holds the GitHub token, so neither ever reaches the browser.
// Every save goes straight onto main in one commit and is live in about a minute:
// text, photos, prices and rules (20 Dec 2026 ADMIN-ALL-LIVE, Ro). No approval step.
//
// Settings (see admin-worker/README.md):
//   GITHUB_TOKEN     secret. Fine-grained token for threshold-00/salty-cowboy
//                    only: Contents and Pull requests, read and write.
//   EDITORS          secret. "Simone:password1,Chloe:password2,Ro:password3"
//   SESSION_SECRET   secret. Any long random string; changing it logs everyone out.
//   NTFY_TOPIC       optional secret. ntfy.sh topic that gets a push on each save.
//   REPO, BASE_BRANCH, DRAFT_BRANCH, ALLOWED_ORIGINS, SITE_URL in wrangler.toml.

// Simone's own Claude connects at /mcp (26 Dec 2026 CLAUDE-CONNECTOR): see connector.js.
import { connectorRoute } from "./connector.js";

const CONTENT_PATH = "content.js";
const UPLOAD_RE = /^[a-z0-9_-]{1,80}\.jpg$/;
const DRAFT_FILE_RE = /^images\/uploads\/[a-z0-9_-]{1,80}\.jpg$/;
const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
const MAX_UPLOADS = 20;
const MAX_CONTENT_BYTES = 300 * 1024;
const SESSION_DAYS = 30;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try {
      const viaClaude = await connectorRoute(request, env, url, {
        HttpError, editors, sameSecret, sign, b64url, fromB64url, ghJson, readFile, readDraft, parseContentFile, commitContent, analytics, CONTENT_PATH, MAX_UPLOAD_BYTES
      });
      if (viaClaude) return viaClaude;
      const route = request.method + " " + url.pathname;
      switch (route) {
        case "POST /api/login": return json(await login(request, env), 200, cors);
        case "GET /api/draft": {
          const who = await requireEditor(request, env);
          return json({ editor: who, ...(await readDraft(env)) }, 200, cors);
        }
        case "POST /api/save": {
          const who = await requireEditor(request, env);
          return json(await save(request, env, who), 200, cors);
        }
        case "POST /api/discard": {
          const who = await requireEditor(request, env);
          return json(await discard(env, who), 200, cors);
        }
        // Public: the ?preview=draft link Ro opens from the pull request.
        case "GET /api/draft-public": {
          const d = await readDraft(env);
          return json({ content: d.content, source: d.pr ? "draft" : "live" }, 200, { ...cors, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
        }
        case "GET /api/draft-file": return await draftFile(url, env);
        case "GET /api/analytics": {
          await requireEditor(request, env);
          return json(await analytics(env), 200, { ...cors, "Cache-Control": "no-store" });
        }
        case "GET /api/analytics-setup": {
          const who = await requireEditor(request, env);
          if (who !== "Ro") throw new HttpError(403, "Only Ro can set this up.");
          return json(await analyticsSetup(env), 200, { ...cors, "Cache-Control": "no-store" });
        }
        default: return json({ error: "Not found" }, 404, cors);
      }
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e && e.stack || e);
      return json({ error: status === 500 ? "Something went wrong on our side. Please try again." : e.message }, status, cors);
    }
  }
};

// ─── HTTP helpers ────────────────────────────────────────────────────────────

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
}

function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return ok ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  } : { "Vary": "Origin" };
}

async function readJson(request, limit) {
  const text = await request.text();
  if (text.length > limit) throw new HttpError(413, "That is too much to save in one go. Try fewer photos at a time.");
  try { return JSON.parse(text); } catch (e) { throw new HttpError(400, "The request was not valid."); }
}

// ─── Login ───────────────────────────────────────────────────────────────────

function editors(env) {
  return String(env.EDITORS || "").split(",").map(pair => {
    const i = pair.indexOf(":");
    return i > 0 ? { name: pair.slice(0, i).trim(), password: pair.slice(i + 1) } : null;
  }).filter(e => e && e.name && e.password);
}

async function login(request, env) {
  const body = await readJson(request, 4096);
  const password = typeof body.password === "string" ? body.password : "";
  let match = null;
  for (const e of editors(env)) {
    if (await sameSecret(password, e.password, env)) match = e.name;
  }
  if (!match) {
    await new Promise(r => setTimeout(r, 800));
    throw new HttpError(401, "That password is not right.");
  }
  const exp = Date.now() + SESSION_DAYS * 86400000;
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ name: match, exp })));
  return { token: payload + "." + await sign(payload, env), editor: match };
}

async function requireEditor(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !(await sameSecret(sig, await sign(payload, env), env))) {
    throw new HttpError(401, "Please log in again.");
  }
  let data;
  try { data = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch (e) { throw new HttpError(401, "Please log in again."); }
  if (!data.exp || data.exp < Date.now()) throw new HttpError(401, "Please log in again.");
  // A name removed from EDITORS loses access even with a token still valid.
  if (!editors(env).some(e => e.name === data.name)) throw new HttpError(401, "Please log in again.");
  return data.name;
}

async function hmacKey(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) throw new Error("SESSION_SECRET is not set");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
async function sign(text, env) {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), new TextEncoder().encode(text));
  return b64url(new Uint8Array(sig));
}
// Compares HMACs of both values, so timing reveals nothing about either.
async function sameSecret(a, b, env) {
  const [x, y] = await Promise.all([sign("cmp:" + a, env), sign("cmp:" + b, env)]);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.min(x.length, y.length); i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

// ─── GitHub ──────────────────────────────────────────────────────────────────

async function gh(env, method, path, body, accept) {
  const res = await fetch("https://api.github.com/repos/" + env.REPO + path, {
    method,
    headers: {
      "Authorization": "Bearer " + env.GITHUB_TOKEN,
      "Accept": accept || "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "salty-cowboy-admin",
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return res;
}
async function ghJson(env, method, path, body) {
  const res = await gh(env, method, path, body);
  if (!res.ok) {
    const err = new Error("GitHub " + method + " " + path + " returned " + res.status + ": " + (await res.text()).slice(0, 300));
    err.ghStatus = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

async function openPr(env) {
  const owner = env.REPO.split("/")[0];
  const list = await ghJson(env, "GET", "/pulls?state=open&head=" + encodeURIComponent(owner + ":" + env.DRAFT_BRANCH) + "&base=" + encodeURIComponent(env.BASE_BRANCH));
  return list && list[0] ? { number: list[0].number, url: list[0].html_url } : null;
}

// content.js is a script so the live site can load it without waiting; the
// object inside it is plain JSON.
function parseContentFile(text) {
  const marker = "window.SC_CONTENT =";
  const i = text.indexOf(marker);
  if (i < 0) return {};
  const start = text.indexOf("{", i);
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return {};
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return {}; }
}
function contentFile(content) {
  return "// Photos and text changed from the admin page (/admin/). Written by the admin\n" +
    "// Worker, not by hand. Holds only what differs from the defaults in index.html,\n" +
    "// and anything here wins over them. See \"Editable content\" in CLAUDE.md.\n" +
    "window.SC_CONTENT = " + JSON.stringify(content, null, 2) + ";\n";
}

async function readFile(env, path, ref) {
  const res = await gh(env, "GET", "/contents/" + path + "?ref=" + encodeURIComponent(ref), null, "application/vnd.github.object");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("GitHub read " + path + " returned " + res.status);
  const data = await res.json();
  const text = new TextDecoder().decode(Uint8Array.from(atob(String(data.content || "").replace(/\n/g, "")), c => c.charCodeAt(0)));
  return { text, sha: data.sha };
}

async function readDraft(env) {
  const pr = await openPr(env);
  const file = await readFile(env, CONTENT_PATH, pr ? env.DRAFT_BRANCH : env.BASE_BRANCH);
  return { content: file ? parseContentFile(file.text) : {}, sha: file ? file.sha : null, pr };
}

// ─── Save ────────────────────────────────────────────────────────────────────

function validateContent(content) {
  if (!content || typeof content !== "object" || Array.isArray(content)) throw new HttpError(400, "The changes were not in the expected shape.");
  const keys = Object.keys(content);
  if (keys.some(k => k !== "text" && k !== "photos" && k !== "rules" && k !== "times" && k !== "setup")) throw new HttpError(400, "The changes were not in the expected shape.");
  const walk = (v, depth) => {
    if (depth > 6) throw new HttpError(400, "The changes were not in the expected shape.");
    if (typeof v === "string") {
      if (v.startsWith("data:")) throw new HttpError(400, "A photo was not uploaded properly. Please choose it again.");
      return;
    }
    if (v === null || typeof v === "number" || typeof v === "boolean") return;
    if (typeof v === "object") { for (const k of Object.keys(v)) walk(v[k], depth + 1); return; }
    throw new HttpError(400, "The changes were not in the expected shape.");
  };
  walk(content, 0);
}

// Same JSON whatever order the keys are in.
function canon(v) {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  return JSON.stringify(v === undefined ? null : v);
}
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function save(request, env, who) {
  const body = await readJson(request, MAX_UPLOADS * MAX_UPLOAD_BYTES * 1.4 + MAX_CONTENT_BYTES);
  const content = body.content;
  validateContent(content);
  const uploads = Array.isArray(body.uploads) ? body.uploads : [];
  if (uploads.length > MAX_UPLOADS) throw new HttpError(413, "Please save at most " + MAX_UPLOADS + " new photos at a time.");
  for (const u of uploads) {
    if (!u || !UPLOAD_RE.test(String(u.name)) || typeof u.base64 !== "string") throw new HttpError(400, "A photo was not uploaded properly. Please choose it again.");
    if (u.base64.length * 0.75 > MAX_UPLOAD_BYTES) throw new HttpError(413, "One of the photos is too large.");
  }
  return commitContent(env, who, { content, uploads, summary: body.summary, baseSha: body.baseSha, from: "/admin/", keepTimes: true });
}

// Shared by the admin page and the Claude connector.
//   given      { id: { "descs|beach": "..." }, ru: {...} } text already in that language: used
//              as it is, instead of the automatic translation.
//   keepTimes  the admin page cannot edit start times or the setup (activities, session
//              lengths, opening days, course schedule), so whatever is live stays.
//   exact      put back an earlier version as it was, translations included (undo).
async function commitContent(env, who, { content, uploads = [], summary: rawSummary, baseSha, from, given, keepTimes, exact }) {
  const summary = String(rawSummary || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const conflict = "Someone else saved changes while you were editing. Reload the page to see them, then make your changes again.";

  // Someone else saved since this editor loaded the page: theirs would be lost.
  let pr = await openPr(env);
  const current = await readFile(env, CONTENT_PATH, pr ? env.DRAFT_BRANCH : env.BASE_BRANCH);
  if ((current ? current.sha : null) !== (baseSha || null)) throw new HttpError(409, conflict);

  // Everything goes live on save (20 Dec 2026 ADMIN-ALL-LIVE, Ro): text, photos, prices and
  // rules are committed to main in one commit. No pull request, no approval step.
  const liveFile = pr ? await readFile(env, CONTENT_PATH, env.BASE_BRANCH) : current;
  const live = liveFile ? parseContentFile(liveFile.text) : {};
  // Bahasa and Russian follow the English (26 Dec 2026 ADMIN-AUTO-TRANSLATE, Ro).
  if (keepTimes) {
    for (const k of ["times", "setup"]) if (live[k]) content[k] = live[k]; else delete content[k];
    // Where Claude set the session lengths, there has to be one price for each of them.
    const acts = (live.setup && live.setup.activities) || {}, livePrices = (live.text && live.text.en && live.text.en.prices) || {};
    for (const id of Object.keys(acts)) {
      if (!acts[id].durations || !livePrices[id]) continue;
      const en = (content.text = content.text || {}).en = content.text.en || {};
      en.prices = en.prices || {};
      if (!Array.isArray(en.prices[id]) || en.prices[id].length !== acts[id].durations.length) en.prices[id] = livePrices[id];
    }
  }
  const translated = exact ? "none" : await translateChanges(env, live, content, given);
  const fileText = contentFile(content);
  if (fileText.length > MAX_CONTENT_BYTES) throw new HttpError(413, "That is too much text to save.");
  const changed = uploads.length > 0 || canon(content) !== canon(live);
  let sha = liveFile ? liveFile.sha : null;

  if (changed) {
    const main = await ghJson(env, "GET", "/git/ref/heads/" + env.BASE_BRANCH);
    const mainCommit = await ghJson(env, "GET", "/git/commits/" + main.object.sha);
    const tree = [];
    if (pr) {
      // Photos from an older draft that was waiting for approval: content.js may point at them.
      const draftHead = (await ghJson(env, "GET", "/git/ref/heads/" + env.DRAFT_BRANCH)).object.sha;
      const draftCommit = await ghJson(env, "GET", "/git/commits/" + draftHead);
      const draftTree = await ghJson(env, "GET", "/git/trees/" + draftCommit.tree.sha + "?recursive=1");
      for (const t of draftTree.tree || []) {
        if (t.type === "blob" && DRAFT_FILE_RE.test(t.path)) tree.push({ path: t.path, mode: "100644", type: "blob", sha: t.sha });
      }
    }
    for (const u of uploads) {
      const blob = await ghJson(env, "POST", "/git/blobs", { content: u.base64, encoding: "base64" });
      tree.push({ path: "images/uploads/" + u.name, mode: "100644", type: "blob", sha: blob.sha });
    }
    const contentBlob = await ghJson(env, "POST", "/git/blobs", { content: fileText, encoding: "utf-8" });
    tree.push({ path: CONTENT_PATH, mode: "100644", type: "blob", sha: contentBlob.sha });
    const newTree = await ghJson(env, "POST", "/git/trees", { base_tree: mainCommit.tree.sha, tree });
    const message = "Content: " + (summary || "changes") + " (" + who + ", from " + from + ")";
    const commit = await ghJson(env, "POST", "/git/commits", { message, tree: newTree.sha, parents: [main.object.sha] });
    const moved = await gh(env, "PATCH", "/git/refs/heads/" + env.BASE_BRANCH, { sha: commit.sha, force: false });
    if (!moved.ok) throw new HttpError(409, conflict);
    sha = contentBlob.sha;
  }

  if (pr) {
    // An older draft is now part of what went live, so there is nothing left to approve.
    await ghJson(env, "POST", "/issues/" + pr.number + "/comments", { body: "**" + who + "** saved again and everything here is now live, so this is closed." });
    await ghJson(env, "PATCH", "/pulls/" + pr.number, { state: "closed" });
    const del = await gh(env, "DELETE", "/git/refs/heads/" + env.DRAFT_BRANCH);
    if (!del.ok && del.status !== 404 && del.status !== 422) throw new Error("GitHub delete branch returned " + del.status);
  }
  return { ok: true, live: changed, pr: null, sha, translated };
}

// ─── Bahasa and Russian follow the English (26 Dec 2026 ADMIN-AUTO-TRANSLATE) ──────
// Simone edits English only. On save, every English line that changed since what is live
// is translated into Indonesian and Russian, and those replace the old id/ru lines.
// English lines that were not touched keep whatever id/ru is live now, including text
// Simone supplied herself. An English line put back to the default drops its id/ru
// override too, so all three languages show their defaults again. The client's own
// id/ru is ignored: the admin page only edits English.
// Returns "none" (nothing to translate), "ok", or "failed" (English saved, the others
// left as they were, so a broken translator never costs a save).
const TRANSLATE_LANGS = { id: "Indonesian (Bahasa Indonesia)", ru: "Russian" };
const TRANSLATE_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
// Words the model gets wrong without help: "ride" came back as cycling ("bersepeda") in a test.
const TRANSLATE_GLOSSARY = {
  id: "Every ride on this site is on a horse: ride is berkuda or menunggang kuda, rider is penunggang kuda, never bersepeda or bersepeda motor. " +
    "Stable is kandang kuda, rice fields are sawah, grooming is grooming (merawat kuda), lesson is pelajaran, photoshoot is sesi foto.",
  ru: "Every ride on this site is on a horse: ride is верховая прогулка or кататься верхом, rider is всадник, never велосипед. " +
    "Stable is конюшня, rice fields are рисовые поля, grooming is груминг (уход за лошадью), lesson is урок, photoshoot is фотосессия."
};

function textLeaves(en) {
  const out = {};
  for (const k of Object.keys(en || {})) {
    if (k === "prices") continue; // prices apply to every language already
    const v = en[k];
    if (typeof v === "string") out[k] = v;
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const id of Object.keys(v)) if (typeof v[id] === "string") out[k + "|" + id] = v[id];
    }
  }
  return out;
}
function setLeaf(obj, path, v) {
  const [a, b] = path.split("|");
  if (b === undefined) { if (v === undefined) delete obj[a]; else obj[a] = v; return; }
  if (v === undefined) { if (obj[a]) { delete obj[a][b]; if (!Object.keys(obj[a]).length) delete obj[a]; } return; }
  obj[a] = obj[a] || {};
  obj[a][b] = v;
}
function getLeaf(obj, path) {
  const [a, b] = path.split("|");
  if (!obj) return undefined;
  return b === undefined ? obj[a] : obj[a] && obj[a][b];
}

async function translateChanges(env, live, content, given = {}) {
  const liveText = (live && live.text) || {};
  content.text = content.text || {};
  const before = textLeaves(liveText.en), after = textLeaves(content.text.en);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => before[k] !== after[k]);
  const out = {};
  for (const lang of Object.keys(TRANSLATE_LANGS)) out[lang] = JSON.parse(JSON.stringify(liveText[lang] || {}));
  let status = changed.length ? "ok" : "none";
  for (const key of changed) {
    const en = after[key];
    for (const lang of Object.keys(TRANSLATE_LANGS)) {
      if (en === undefined) { setLeaf(out[lang], key, undefined); continue; }
      if (given[lang] && typeof given[lang][key] === "string") { setLeaf(out[lang], key, given[lang][key]); continue; }
      if (en.trim() === "") { setLeaf(out[lang], key, ""); continue; }
      try {
        setLeaf(out[lang], key, await translate(env, en, lang));
      } catch (e) {
        status = "failed"; // keep the live id/ru line for this key
      }
    }
  }
  // Only the Bahasa or Russian was changed, with its English left alone.
  for (const lang of Object.keys(TRANSLATE_LANGS)) {
    for (const key of Object.keys(given[lang] || {})) if (!changed.includes(key)) setLeaf(out[lang], key, given[lang][key]);
  }
  for (const lang of Object.keys(TRANSLATE_LANGS)) {
    if (Object.keys(out[lang]).length) content.text[lang] = out[lang];
    else delete content.text[lang];
  }
  if (!Object.keys(content.text).length) delete content.text;
  return status;
}

async function translate(env, text, lang) {
  if (!env.AI) throw new Error("no AI binding");
  const res = await env.AI.run(TRANSLATE_MODEL, {
    messages: [
      { role: "system", content:
        "You translate short pieces of website copy for Salty Cowboy, a horse rescue stable and riding centre in Bali, " +
        "from English into " + TRANSLATE_LANGS[lang] + ". The reader is a tourist booking a ride, photoshoot or lesson. " +
        "Write natural, friendly " + TRANSLATE_LANGS[lang] + ", the way a local business would. " +
        "Reply with the translation only: no quotes, no notes, no English. " +
        "Keep exactly as they are: the name Salty Cowboy, **bold** markers, line breaks, numbers, prices such as IDR 1,500,000, times, and emoji. " +
        "Never use long dashes; use a comma or a full stop instead. " +
        TRANSLATE_GLOSSARY[lang] },
      { role: "user", content: text }
    ],
    max_tokens: Math.min(2048, 200 + text.length * 3),
    temperature: 0.2
  });
  let t = String((res && (res.response !== undefined ? res.response : res.result && res.result.response)) || "").trim();
  t = t.replace(/^["\u201c\u00ab]+|["\u201d\u00bb]+$/g, "").trim();
  t = t.replace(/\s*[\u2014\u2013]\s*/g, ", ");
  if (!t || t.length > text.length * 4 + 200) throw new Error("bad translation");
  return t;
}

async function discard(env, who) {
  const pr = await openPr(env);
  if (pr) {
    await ghJson(env, "POST", "/issues/" + pr.number + "/comments", { body: "Discarded from the admin page by **" + who + "**." });
    await ghJson(env, "PATCH", "/pulls/" + pr.number, { state: "closed" });
  }
  const del = await gh(env, "DELETE", "/git/refs/heads/" + env.DRAFT_BRANCH);
  if (!del.ok && del.status !== 404 && del.status !== 422) throw new Error("GitHub delete branch returned " + del.status);
  return { ok: true };
}

async function notify(env, title, message, click) {
  if (!env.NTFY_TOPIC) return;
  try {
    await fetch("https://ntfy.sh/" + encodeURIComponent(env.NTFY_TOPIC), {
      method: "POST",
      headers: { "Title": title, "Click": click, "Tags": "horse" },
      body: message
    });
  } catch (e) { /* a missed push never blocks a save */ }
}

// Photos uploaded since the last merge exist only on the draft branch, so the
// previews fetch them through here.
async function draftFile(url, env) {
  const path = url.searchParams.get("path") || "";
  if (!DRAFT_FILE_RE.test(path)) return new Response("Not found", { status: 404 });
  for (const ref of [env.DRAFT_BRANCH, env.BASE_BRANCH]) {
    const res = await gh(env, "GET", "/contents/" + path + "?ref=" + encodeURIComponent(ref), null, "application/vnd.github.raw");
    if (res.ok) {
      return new Response(res.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" } });
    }
  }
  return new Response("Not found", { status: 404 });
}

// ─── Analytics (20 Dec 2026 ADMIN-ANALYTICS) ────────────────────────────────
// The booking log's Apps Script answers GET only with this key. It is derived from
// SESSION_SECRET, so nothing extra is stored; changing SESSION_SECRET means pasting
// the setup code again.
async function analyticsKey(env) {
  return sign("salty-cowboy-analytics-v1", env);
}
async function analytics(env) {
  if (!env.LOG_ENDPOINT) return { setup: true };
  let data = null;
  try {
    const res = await fetch(env.LOG_ENDPOINT + "?key=" + encodeURIComponent(await analyticsKey(env)), { redirect: "follow" });
    data = await res.json();
  } catch (e) { data = null; }
  if (!data || !Array.isArray(data.rows) || !Array.isArray(data.columns)) return { setup: true };
  return { columns: data.columns, rows: data.rows };
}
async function analyticsSetup(env) {
  const res = await gh(env, "GET", "/contents/apps-script/Code.gs?ref=" + encodeURIComponent(env.BASE_BRANCH), null, "application/vnd.github.raw");
  if (!res.ok) throw new Error("GitHub read Code.gs returned " + res.status);
  const code = (await res.text()).replace("'__ANALYTICS_KEY__'", "'" + (await analyticsKey(env)) + "'");
  return { code };
}

// For a translation check with wrangler dev (see CHANGELOG ADMIN-AUTO-TRANSLATE); not a route.
export { translate };
