# Salty Cowboy Booking Engine

Front-end booking engine for Salty Cowboy Bali, a horse rescue sanctuary and riding centre run by director Simone. Streamlines Simone's booking intake (previously WhatsApp/email/Instagram DMs) without disrupting her workflow. Simone approves all bookings on WhatsApp and is the source of truth for pricing and operational rules.

## Handing Ro text to paste elsewhere

**Put it on the clipboard with `pbcopy`, never in the terminal for Ro to copy by hand.** Long lines are
rendered wrapped at the terminal width, and copying from that view silently drops the wrapped portions.
It is not obvious: the result still reads as sentences, so it can be pasted and sent before anyone
notices. A real example, a message for Simone that arrived as "Every photoshoot now shows a shoe
photographer add-on states how" instead of "shows a short \"Includes\" line, and the photographer add-on
states how many edited images you get at each length".

Write the text to a file, `pbcopy < file`, then verify with `pbpaste | wc -c` against the file's own byte
count and grep a few phrases from the middle of the long lines. Say it is on the clipboard rather than
printing it again. This applies to any generated text meant for another app, not just WhatsApp.

## Repo & file layout

```
/
├── index.html          # the app (single file, no build step)
├── content.js          # photo and text overrides written by the admin page, see "Editable content"
├── admin/index.html    # the admin page Simone and Chloe edit from (noindex, password via the Worker)
├── admin-worker/       # Cloudflare Worker behind the admin page; setup in its README.md
├── apps-script/        # Apps Script for the booking log endpoint, NOT deployed from here
├── CLAUDE.md           # this file
├── CHANGELOG.md        # dated list of shipped changes
├── tests/
│   ├── assert.js       # string-based assertion suite
│   ├── smoke.js        # jsdom render check
│   └── package.json    # test dependencies
└── .github/workflows/
    └── test.yml        # CI: runs tests on every push
```

**Repo:** `github.com/threshold-00/salty-cowboy`, **singular**, verified against the GitHub API on 8 Sep 2026. The repo was renamed from the plural at some point, matching the 3 Sep BRAND-NAME-SINGULAR decision. GitHub still 301-redirects the old plural path, so plural links and pushes keep working and the rename is easy to miss. An older `pursuit-098` owner reference in this file was stale.

**Deploy:** GitHub Pages serves `main` at **`https://threshold-00.github.io/salty-cowboy/`**, singular, returning 200 on 8 Sep 2026. Every push to `main` deploys automatically. No build step, no bundler, no framework config. Note the plural `.github.io/salty-cowboys` URL is **not** a redirect, it is a hard 404, so the singular one is the only address that works.

**Custom domain: PREPARED, NOT ACTIVE (15 Sep 2026).** `book.saltycowboybali.com` was attached in
4d39fe2 and **reverted the same day**, because the Wix DNS record it needs was not in place and
attaching a domain makes Pages redirect the github.io address to it, taking the site down in the gap.
There is deliberately **no `CNAME` file in this repo right now.** The live address is the github.io one
above.

To finish it later: add the DNS record FIRST, then recreate `CNAME` containing one line,
`book.saltycowboybali.com`, and push. Order matters; reversing it causes an outage.

The main site `saltycowboybali.com` is **Wix**, and Wix also runs the DNS (`ns0`/`ns1.wixdns.net`), so
the record lives in the Wix dashboard, not at a registrar. The apex and `www` are Wix's own and must not
be touched. Only the `book` subdomain is ours:

```
Type: CNAME   Host: book   Value: threshold-00.github.io
```

Note this needs DNS-record access in the Wix domain settings, which is not the same thing as admin on
the site editor. Someone can be a full site admin and still not see DNS.

**Every asset path is relative** (`images/...`), so the site works at both `/salty-cowboy/` and a domain
root with no changes. Keep it that way: a single root-absolute `/foo` path would break under one of the
two addresses. This was verified at 4d39fe2 and is the reason the switch needs no code change.

**Naming, in one place:** everything is singular "Salty Cowboy" as of 8 Sep 2026: the brand, the repo, the live URL, and the local folder `~/Documents/Salty Cowboy Booking Engine/salty-cowboy`. The single remaining plural is the `salty-cowboys-tests` package name in `tests/package.json`, left alone because renaming it would bust the CI npm cache key (`cache-dependency-path: tests/package.json`) for no benefit. Anything else plural is either a historical record or a mistake.

**Site tech:** React 18 UMD is inlined at the top of `index.html`; JSX is pre-compiled to `React.createElement` calls (no runtime Babel). All styles are in a single `<style>` block. Trilingual UI (English, Indonesian, Russian). The WhatsApp message sent to Simone is always English so she can read every request consistently.

**Booking flow (4 screens, 3 step-indicator dots):** the `screen` state runs `category | activity | riders | confirm`, starting at `"category"` since 13 Sep 2026. Choosing a category and choosing an activity are **both step 1** in the indicator, which is why there are four screens but still three dots. So: 1) choose a category, then an activity, 2) configure (duration, people, rider details, weight/experience/photographer as applicable) **and** pick a calendar date + time slot + notes, all on one scrollable screen, 3) confirmation. There is no separate calendar screen; both the "1. Book a date and time" and "2. Who's coming?" sections render unconditionally on Step 2 (no button click needed to reveal them). This applies uniformly, including the Horse Whisperer Course's 3-day picker and per-duration ride slot filtering, both of which are driven by component state rather than by screen.

**Step 2 accordions (progression-driven, manually toggleable):** sections "1. Book a date and time" and "2. Who's coming?" each collapse to a one-line summary once their own completion state is true (`section1Complete` = date(s) + time picked; `detailsComplete` = duration + numPeople + grooming-if-needed + all rider fields valid), and can be manually reopened and re-collapsed by clicking the numbered heading (shows a ▾/▴ arrow once clickable) or the collapsed summary line itself. Three override values, `section1Override`, `section2Override` and `section3Override` (`index.html:2725-2727`), track only the manual toggle. Each is **three-state, not boolean**: `null` means the user has never toggled that section, so the automatic default applies; `true` or `false` is an explicit manual choice that wins until it is reset. The collapsed state is therefore `sectionNOverride !== null ? sectionNOverride : <default>`, and each section has a **different** default:

- **Section 1** (`index.html:2929`): default is `section1Complete`. Open until its own fields are done, then collapsed.
- **Section 2** (`index.html:2938`): default is `!section1Complete || detailsComplete`. This is a sequential reveal, not a completion flag. Closed while section 1 is unfinished (nothing to work on yet), opens the moment section 1 completes, collapses again once its own fields are done.
- **Section 3** (`index.html:2951`): default is `!section3Complete`, where `section3Complete = section1Complete && detailsComplete`. Inverted from the other two, because section 3 has no fields of its own: it starts collapsed and auto-opens once both 1 and 2 are done.

There is no parallel completeness system, and clearing a required field always forces the section back open, because each section's reset effect sets its override back to `null` the moment its own precondition goes false.

**Section 3 IS collapsible** (this reverses the earlier "not collapsible" note, which is no longer true).

**Opening ahead of sequence is blocked, closing never is.** `toggleSection2` and `toggleSection3` (`index.html:2752-2766`) check the section's precondition only when it is currently collapsed. If it is not met they set `blockedSection` to 2 or 3, which renders a small dismissible note under that section's card and auto-clears after 3 seconds. Closing an already-open section is never blocked.

**The "Edit" link on the booking summary bypasses the guard deliberately**, opening sections 1 and 2 directly, because it is a request to review everything already filled in rather than sequential progression.

This is all purely presentational, CSS-hide (`display: none`) not unmount. `buildWhatsAppMessage`/`handleSend` read exclusively from React state, never the DOM, so collapsing or reopening a section can never blank a field out of the WhatsApp payload. The collapsed summary line filters out `duration` when it is null (Horse Whisperer Course has no duration selector) so it never prints the literal string "null".

**Companion data:** Google Sheet `1EJyp5EWQMLGXz3hOWc5_UK8_pNUdkjoer4Yi9GvYFAE`, "Customer Offerings" tab. This is Simone's human-readable source of truth. When code business rules change, generate a TSV paste block for Ro to paste into the sheet so both stay aligned.

## Conventions (non-negotiable)

- **Never use em-dashes** anywhere in code, copy, prose responses, or commits. Applies across all three languages.
- **Prefer targeted patches over full-file rewrites.** Use `str_replace` style edits, not overwrites.
- **Batch clarifying questions upfront** with recommended defaults. Do not proceed mid-task on unconfirmed assumptions. Fold confirmations into both `index.html` and `CHANGELOG.md` in the same pass.
- **Validate every change before delivering:** run `tests/assert.js` and `tests/smoke.js`. Both must pass.
- **All prices are IDR.**
- **WhatsApp messages are always English** regardless of the UI language the user has selected.
- **Ro's preferred deliverable format:** an updated file plus a matching TSV paste block for the sheet, plus a CHANGELOG.md entry summarising what shifted and why.

## Editable content (29 Nov 2026 ADMIN-EDITOR)

Simone and Chloe change photos and text at `/admin/`. Ro chose: password login through a Cloudflare
Worker, **Ro approves before anything is live**, and all three languages edited side by side.

- **How it flows:** the admin page posts to the Worker (`admin-worker/worker.js`). The Worker checks the
  password (`EDITORS` secret), commits `content.js` and any new photos (`images/uploads/`) to the
  `content-draft` branch and opens a pull request into `main`. Ro merges it to publish, or closes it.
  Later saves add to the open pull request. The pull request body links `/?preview=draft`.
- **`content.js` wins.** It holds only what differs from the defaults in `index.html` (`T` and
  `ACTIVITIES`), and `applyContentOverrides` lays it on top at load. **Before changing copy or a photo in
  `index.html`, check `content.js` for that key**: if it is there, the edit in `index.html` will not show.
  When Ro asks for a copy change to a key that `content.js` overrides, change it in `content.js` (keep
  the JSON valid) or ask Ro which wins.
- **What is editable** is the two lists `EDITABLE_TEXT_KEYS` and `EDITABLE_TEXT_MAPS` in `index.html`,
  plus each activity's card photo, crop position and (photoshoots) four gallery photos, and each category's
  card photo. Prices, durations, time slots, group caps and weight rules are deliberately not editable;
  they drive the WhatsApp message and Simone's sheet, so they stay with Ro and this workflow.
  The `groups` lines are editable text, so a group-size or weight line can drift from the real rule: check
  them when reviewing a draft.
- **Tap-to-edit (20 Dec 2026 ADMIN-TAP-EDIT, replaced the form list).** The admin page shows the engine
  full screen in an iframe (`?preview=1`) and marks what is editable: **English** text by matching each
  field's current value against element text (whitespace and `**` ignored, longest match wins, nothing
  inside a button or link), photos by class (`.cat-card-media` by position, `.act-image`,
  `.detail-header-image`, `.gallery-thumb` by matching their background URL). A capture-phase click
  handler opens the edit sheet; `SC_ENGINE.setContent(content)` resets the engine to its defaults,
  applies the edits and calls `renderApp()`, so the customer screen and its state stay put. Text that is
  built from two keys (the heading, `heroTitle1 + " " + heroTitle2`) is edited as one pseudo-field,
  `hero`, which writes the whole line to `heroTitle1` and empties `heroTitle2`. Text that the engine
  transforms before showing it will not match and so is not tappable: check new editable keys on the
  page. Only English is edited now; the other languages keep their text.
- **The admin page copies nothing.** It loads the engine in an iframe with `?preview=1`, which exposes
  `window.SC_ENGINE` (defaults, activity list, editable keys). Adding a key to the lists makes it
  editable in the engine; the admin page also needs a `textField(...)` line to show it.
- **Previews:** `?preview=1` reads `localStorage.sc_preview_content` (the admin page's own live preview);
  `?preview=draft` fetches the draft from the Worker before the first render and shows a black bar.
  Both turn off the booking log and never open WhatsApp.
- **`CONTENT_API`** in `index.html` is the Worker's address. Empty means not set up: the live site is
  unaffected, the admin page says it is not switched on yet, and `?preview=draft` shows live content.
  **Switched on 20 Dec 2026 (ADMIN-SWITCH-ON):** the Worker is `https://salty-cowboy-admin.rowenabaulch.workers.dev`,
  on Ro's Cloudflare account (the RealDays one). The admin page is `https://book.saltycowboybali.com/admin/`
  (the custom domain is live and `CNAME` is in the repo, despite the older "not active" note above).
- **Tests:** `tests/content-check.js` validates `content.js` (shape, known keys, no em-dashes, every photo
  exists) and runs in CI on every pull request, so a bad draft shows a red cross before Ro merges.
  `tests/admin-worker.js` runs the Worker against a fake GitHub. Both run in CI.
- Uploaded photos are resized in the browser to 2000px on the long edge, JPEG quality 0.85.
- **Bahasa and Russian follow the English (26 Dec 2026 ADMIN-AUTO-TRANSLATE, Ro).** On save the Worker
  translates each English line that changed versus live `content.js` into `text.id` / `text.ru` with
  Workers AI (`env.AI`, `[ai]` binding in `wrangler.toml`, model in `TRANSLATE_MODEL`). It ignores
  id/ru sent by the admin page and keeps live id/ru for untouched lines, so hand-written Bahasa or
  Russian in `content.js` survives until its English changes. A failed translation keeps the old line
  and the save still goes through (`translated: "failed"`). Prices are not translated.
- **Simone's own Claude can edit too (26 Dec 2026 CLAUDE-CONNECTOR, Ro).** `admin-worker/connector.js`
  serves a Claude custom connector at `<Worker>/mcp`: OAuth login with the `EDITORS` passwords (stateless,
  signed with `SESSION_SECRET`, Claude's callback addresses only) and seven tools (read, preview, publish,
  photo link, booking requests, recent changes, undo). Publishing needs the code from a preview of the same changes. It commits through
  the same `commitContent` as the editor.
  - **Start times are now content:** `content.js` `times[id][duration]` wins over the slot tables in
    `index.html` (`cleanTimes`, `slotsFor`). **Before changing a start time in code, check `content.js`
    for `times`.** Only the connector writes them; an editor save keeps whatever is live.
  - **`admin-worker/defaults.json` is generated.** After changing any editable text, price, slot, duration
    or rule default in `index.html`, run `cd tests && node editable-defaults.js --write`. CI fails if you
    forget, and the connector would otherwise show Simone old values. The Worker reads it from `main`.
- **Simone can add activities and change the structure from Claude (26 Dec 2026 CONNECTOR-SETUP, Ro: "she
  can do all of this").** `content.js` `setup` holds it: `activities[id]` (`hidden`, `durations`,
  `minPeople`/`maxPeople`; an added one has an id starting `new_`), `opening` (closed weekdays,
  morning-only days, closed dates) and `course` (the Horse Whisperer days and times). **Before changing
  any of those in code, check `content.js` for `setup`.** This supersedes "durations, time slots, group
  caps are not editable" above.
  - `cleanSetup` / `applySetup` in `index.html` read it. Every override is checked whole: changed session
    lengths need one price (`text.en.prices[id]`) and start times (`times[id]`) per length, in the same
    order, or the activity stays as it is in code. `SC_ENGINE.setupProblems(content)` says what is wrong,
    and `content-check.js` fails on it.
  - `applyCourse` writes every sentence that states the course schedule, in three languages, but the
    Horse Whisperer description and Includes line are ordinary texts; the connector points them out.
  - `DRESSAGE_LISTED` can now change at run time: Simone can show Dressage from Claude.
  - An added activity has no gallery, shows its category's photo until it gets its own, and goes into the
    booking log with a blank `activity_id` and "Name, length" as `duration` (the Apps Script refuses ids
    it does not know).
  - Photos: Claude cannot pass a chat picture to a custom connector, so `get_photo_link` returns a signed
    30-minute link (`<Worker>/photo`) that needs no login and changes that one photo.
  - The phone editor carries `setup` and `times` along and the Worker keeps the live ones on its saves.
- **Everything goes live on save (20 Dec 2026 ADMIN-ALL-LIVE, Ro: "It all goes live once you save").**
  The Worker commits `content.js` and any new photos to `main` in one commit; there is no `content-draft`
  pull request and no approval step any more. This supersedes every "wait for Ro" / "Ro approves" /
  "Ro merges" line in this section, including the ADMIN-TEXT-LIVE note below and "wait for Ro like
  photos" under ADMIN-RULES. An old open draft PR is closed on the next save.
- **Text goes live on save, photos and prices wait for Ro (20 Dec 2026 ADMIN-TEXT-LIVE, Ro).** The Worker
  commits the text part of `content.js` straight to `main`; photos and `text.en.prices` go to the
  `content-draft` pull request, rebuilt on top of `main` each save. This supersedes "Ro approves before
  anything is live" above, for text only.
- **Prices are editable (20 Dec 2026 ADMIN-PRICES):** `text.en.prices[id]` is the whole list of
  `"IDR 1,600,000"` strings for that activity, applied to every language. Totals parse the digits from
  these, so keep the `SC_PRICE_RE` shape check. This makes the "prices are not editable" line above
  out of date for card prices; the photographer add-on and prices inside descriptions are still code or text.
- **Analytics page (20 Dec 2026 ADMIN-ANALYTICS):** the admin menu's Analytics reads the booking log
  through the Worker (`/api/analytics`), which calls the log's Apps Script `doGet` with
  `key = HMAC(SESSION_SECRET, "salty-cowboy-analytics-v1")`. The repo's `Code.gs` keeps the placeholder
  `'__ANALYTICS_KEY__'`; never commit a real key. `LOG_ENDPOINT` in `wrangler.toml` must match
  `index.html`'s. `doGet` returns no ages, weights, notes or names.
- **Rules for all rides (20 Dec 2026 ADMIN-RULES):** `DEFAULT_RULES` in `index.html` (weightMax 78,
  heavyFrom 70, maxHeavy 2, maxRiders 5) is overridden by `content.js` `rules`, and wait for Ro like
  photos. **Before changing a weight or group rule in code, check `content.js` for `rules`.** Changing a
  default means changing `DEFAULT_RULES` AND the sentences, because `ruleText` only rewrites the
  default numbers it finds in `RULE_TEXT_KEYS` / `RULE_TEXT_GROUPS`; a new sentence that states a rule
  must be added to those lists.

## Default change workflow (automatic, no need to ask)

For every spec or pricing change, always do ALL of the following steps in order without being prompted:

1. **Edit `index.html`** with the required code change (targeted patch, not a rewrite).
2. **Update `tests/assert.js`** so assertions reflect the new spec.
3. **Update the "Business rules" section of this file** to match the new spec.
4. **Prepend a dated entry to `CHANGELOG.md`** summarising what changed and why.
5. **Generate a fresh `customer-offerings.tsv` paste block** covering all current offerings, ready for Ro to paste into the Google Sheet "Customer Offerings" tab.
6. **Run both tests** from inside `tests/` (`cd tests && node assert.js && node smoke.js`). Both resolve `../index.html`, so they fail with ENOENT if run from the repo root. Stop and report if either fails; do not continue.
7. **Show a summary** of all changes made and wait for Ro's explicit approval before running `git commit` and `git push`.

## Commands

```bash
# Install test deps (once)
cd tests && npm install

# Run tests (from inside tests/, both resolve ../index.html)
cd tests
node assert.js           # string assertions
node smoke.js            # jsdom render check
node content-check.js    # content.js from the admin page
node admin-worker.js     # admin Worker and Claude connector against a fake GitHub
node editable-defaults.js  # connector's defaults.json matches index.html (--write to refresh)

# Syntax-check the inlined JSX (from the repo root)
cd ..
node --check /dev/stdin < <(node -e "const fs=require('fs'); const html=fs.readFileSync('index.html','utf8'); const m=html.match(/<script>[\s\S]*?<\/script>[\s\S]*?<script>[\s\S]*?<\/script>[\s\S]*?<script>([\s\S]*?)<\/script>/); process.stdout.write(m[1])")
```

## gstack skills (installed 8 Sep 2026)

[gstack](https://github.com/garrytan/gstack) is installed globally at `~/.claude/skills/gstack`, prefixed, so every command is `/gstack-*` and never the bare name. It is an execution accelerator only. It has no opinion on whether the thing being built is right, and no user research skills, so it never decides product direction for this repo.

**The "Default change workflow" above always wins.** gstack skills do not replace steps 1 to 7. In particular they do not override the em-dash ban, the "update assert.js and CHANGELOG.md in the same pass" rule, or the requirement to wait for Ro's explicit approval before `git commit` and `git push`. If a gstack skill wants to commit, push, or deploy on its own, stop and ask.

Worth reaching for here:

- `/gstack-qa` drives a real browser through the booking flow and fixes what it finds. The closest thing to a genuine end-to-end check, since `smoke.js` only does a jsdom render.
- `/gstack-investigate` for tracing a bug through `index.html`, which is one large single file.
- `/gstack-review` for a second pass on a change before it goes to Ro.
- `/gstack-spec` for turning a new batch of client feedback into a written spec before touching code.

Not applicable:

- Every `/gstack-ios-*` skill. There is no iOS app.
- `/gstack-setup-deploy` and `/gstack-land-and-deploy`. GitHub Pages already serves `main` on push, there is no build step, and nothing here needs a deploy pipeline.

**Machine constraint:** the browser skills (`/gstack-qa`, `/gstack-browse`, `/gstack-scrape`, `/gstack-landing-report`) drive a bundled Chromium. Ro's Mac has 8GB of RAM and the OS kills these first under pressure. Run them with other apps closed, and expect to retry.

## Business rules (current, as of last CHANGELOG entry)

**Heavier-rider band is 70 to 78kg (11 Dec 2026, WEIGHT-78-TWO-HORSES, Ro).** Raised from 75kg the same day it was restored. Wherever this file says 75kg for the band or the cap, read 78kg: `weightBucket` is <50 w1, <=70 w2, <=78 w3, else w4, max 2 riders in w3. Note that Othello is recorded below as carrying 77kg at all gaits; flagged to Ro.

**Top-level order:** Rides, Photoshoots, Lessons (in that tab order; Rides is the default-selected category on load).

**Universal weight cap: 75 kg** (blanket max, max 2 riders/mounted people over 70 kg). **Restored 11 Dec 2026 (WEIGHT-75-TWO-HORSES, Ro): only 2 horses can take riders up to 75kg, so 70 to 75kg riders can book again, at most 2 per booking (`w3` band, warning, WhatsApp heavy-rider line and `tooManyHeavy` are back); over 75kg (`w4`) stays blocked. This supersedes the 11 Nov 2026 WEIGHT-70 rule (70kg blanket cap, w3 always 0, `tooManyHeavy` gone), whose history is kept in CHANGELOG.md.** This is enforced everywhere in the actual booking flow: the weight selector, the rejection screens, and every `groups`/`notIncluded` line, for every riding activity (Beach & Rice Field Ride, Insta Ride, Dressage Masterclass). No photoshoot asks for weight, nor does any ground-based lesson. (Beach Photoshoot carried a weight cap until the 7 Oct 2026 BEACH-RICEFIELD-MERGE, since riders used to mount a horse for the walk to the sand; the merged Beach & Ricefields copy no longer puts anyone on a horse, so the cap was dropped along with it.)

**Activity-list card images (`act-image`) now read `item.imagePosition`** (9 Oct 2026, DRESSAGE-CROP-FIX), same `backgroundPosition` pattern `detail-header-image` already used via `actObj.imagePosition`. Was hardcoded to plain `"center"`; the new Dressage Masterclass photo (9 Oct 2026 DRESSAGE-NEW-PHOTO, a tall portrait shot) cropped the rider's head off the top of the card. `dressage` now carries `imagePosition: "center 20%"`, tuned empirically via a headless-Chrome screenshot at both desktop and mobile widths, same approach as beach ride's `"center 28%"` and insta ride's `"center 80%"`. Any activity's card image can take this field if a future photo needs the same fix; it only affects the `act-card` thumbnail in the activity list, not the Step 1 detail header band, which already had its own `imagePosition` support.

**Known inconsistency, SUPERSEDED 11 Dec 2026 (WEIGHT-75-TWO-HORSES): `introRides` now reads "Weight limit: 70kg, and 2 of our horses can take riders up to 75kg.", which matches the flow (the 11 Nov 2026 WEIGHT-70 note that resolved it by making everything 70kg is itself superseded).** Original note (7 Oct 2026): `introRides`, the Rides category card text, now reads "Weight limit: 70kg" at Ro's explicit instruction, given after I flagged that 70kg was the exact figure this file's 16 Sep 2026 entry called "the stale side" of a resolved 70-vs-75 conflict (Simone's old WhatsApp template said 70kg; 75kg was confirmed correct and is what the booking flow actually enforces). Ro chose to use 70kg on the card as given rather than 75kg or dropping the line. The card now disagrees with the weight selector and rejection screens a customer hits moments later in the same flow. This is a real, live inconsistency, not a documentation gap, flagging for Ro/Simone to resolve, not for Claude to silently correct in a future pass.

**Wording:** "Morning" and "golden hour" (not Sunrise/Sunset) used everywhere the time-of-day is mentioned, in all three languages. "Golden hour" is capitalized only when it starts a sentence (2 Sep 2026 CLIENT-COPY-FEEDBACK: the client's given copy for the Rides intro and Insta Ride used lowercase "golden hour" mid-sentence, so that's now the standard rather than treating it as a capitalized proper noun everywhere).

**"Stable", not "sanctuary"** (8 Oct 2026, SANCTUARY-STABLE-ALONG, Ro's explicit instruction: "it's not a sanctuary, it's better if you just say horse rescue stable"). Every instance of "sanctuary" across the site (the meta description, `heroSub` in all three languages, and one code comment) is now "stable" or the equivalent local word: EN "Horse rescue stable", ID "Kandang penyelamatan kuda" (kandang = stable/stall, replacing the vaguer "Tempat penyelamatan" = "rescue place"), RU "Конюшня для спасённых лошадей" (конюшня = stable, replacing "Приют" = shelter/sanctuary).

**"Along" the rice fields, not "through"** (8 Oct 2026, same commit, Ro's explicit instruction: Simone prefers "along"). Where a sentence says only "through the rice fields" that becomes "along" outright (`descs.beach`, all three languages). Where "through" also governs another noun in the same clause ("through the village and rice fields", "through the village, beach and rice fields", in `introPhotoshoots`, `includes.photo_beach`, `descs.photo_beach`, `descs.insta`, all three languages), only the rice fields part changes: the village (and beach, for Insta) stay reachable "through", the rice fields are walked or ridden "along", per Ro's explicit choice (offered as one option among a few, she picked the split over changing every "through" in the sentence). `introRides` already said "along the rice fields" from the 7 Oct 2026 client-copy pass and needed no change here.

**Calendar range:** the Step 2 date picker opens on the real current month (derived from `new Date()`, not a hardcoded month), and every date before today is unavailable and unclickable, same greyed-out treatment as a closed Sunday. Today itself is bookable. The "‹" prev-month arrow disables once the calendar is already showing the current month, so there is no way to page back into a fully-past month either. Applies uniformly across every activity, including the Horse Whisperer Course's multi-day picker.

### Photoshoots

| Shoot | Duration | Pricing | Time slots | Group cap |
|---|---|---|---|---|
| Beach & Ricefields | 1, 1.5 or 2 hr | Flat per hour (IDR 1,750,000 / 2,250,000 / 2,750,000) | Same as the rides: 8:00am, or 5:00pm (1hr), 4:30pm (1.5hr), 4:00pm (2hr), all finishing by 18:00. Saturday 8:00am only (Simone, 8 Nov 2026) | 5 people on the team. Helmets required on the walk to and from the beach. No swimwear or bikinis |
| Stable | 1, 1.5, 2 or 3 hr | Flat per hour (IDR 1,750,000 / 2,250,000 / 2,750,000 / 3,750,000) | Morning 08:30-11:30 or afternoon 14:30-17:30 | 5 people. The horses stay in their stables; private horses are not available for pictures |
| Paddock | 1, 1.5, 2 or 3 hr | Same as Stable | Same as Stable | 5 people. No entering the paddock or touching the horses |
| Cottages | 1 session (3 hr) | IDR 4,500,000 per session | Morning 08:30-11:30 or afternoon 14:30-17:30 | 6 people on the team. Garden, pool and indoor area included; choice of cottage upon availability |

**Beach absorbed the standalone Rice Field activity** (7 Oct 2026 BEACH-RICEFIELD-MERGE, at Ro's direction, client copy): there is no longer a separate `photo_ricefield` id. One activity now covers the whole walk from the stables, through the village and rice fields, to the beach. This dropped Beach's old per-horse pricing and 75kg weight cap (group cap raised 3 → 5 to match) and picked up Rice Field's duration set and flat per-hour pricing (1/1.5/2hr), including the 2hr tier Beach never had. Rice Field's old `RICEFIELD_SLOTS` table and its dedicated `slotsFor` branch are gone; Beach now resolves through the generic `actObj.photoshoot` branch to `PHOTO_SLOTS` (any start 08:00-16:00), same as it always did (until 8 Nov 2026, when Beach moved to `RIDE_SLOTS` and `PHOTO_SLOTS` was removed). Stable and Paddock pricing/durations are unaffected. The whole Photoshoots category intro and every shoot's own description were rewritten to the client's shorter copy in the same pass. (7 Oct 2026, same-day follow-up: Cottages' own description reverted to the client's fuller wording, which brought the entry/touching restriction back; it now appears on both Paddock and Cottages again, not just Paddock.) (7 Oct 2026, second same-day follow-up, PHOTO-INSTA-PHOTO-SWAP: Beach & Ricefields' card image (also the Photoshoots category card's own thumbnail, since it falls back to `items[0].image`) reverted from the sunset-rider-in-white-dress photo back to the original `images/photo-beach.avif` restored from git history. That sunset-rider photo moves to Insta Ride instead, saved as `images/insta-ride.jpg` (AVIF-to-JPEG workaround, no local encoder); it replaces the old `images/insta-ride.avif`, which is removed from the repo.) (9 Oct 2026, third same-day-pattern follow-up, BEACH-INSTA-NEW-PHOTOS: both card images replaced again, this time with two new client photos. Beach & Ricefields (and the Photoshoots category card) now uses `images/photo-beach.jpg`, a portrait shot of a rider in white on a black-and-white horse at sunset, replacing the restored `images/photo-beach.avif`, which is removed from the repo. Insta Ride now uses a new `images/insta-ride.jpg`, a silhouetted rider on a chestnut horse at sunset with a red saddle pad, replacing the sunset-rider-in-white-dress photo from the prior swap.)

**Each photoshoot's `gallery` array is read by a hardcoded `[0, 1, 2, 3].map(...)`** (the `gallery-row` thumbnail grid shown when a customer taps into a photoshoot activity): exactly 4 thumbnails, for every photoshoot, with no per-activity override. A 5th photo for any one photoshoot means either dropping one of its existing 4 or extending the grid to 5 everywhere; it's not just a config change. Cottages' main card image was swapped to a new client photo on 9 Oct 2026 (COTTAGES-PHOTO-SWAP); the old main photo (`images/photo-cottages.jpg`'s prior content) was added to the gallery in place of `gallery-cottages-1`, dropped because it was a near-duplicate composition (same window-seat scene) of the old main photo now taking its slot. Ro chose this over extending the grid to 5, since every other photoshoot would then show an unused 5th slot.

**Photoshoots gained its own `categoryImage`** (9 Oct 2026, PHOTOSHOOTS-CATEGORY-IMG, Ro's explicit request), pinned to Paddock's card photo (`images/photo-paddock-card.jpg`), same pattern Lessons already used. Before this, the Photoshoots category card fell back to `items[0].image` (Beach & Ricefields'), so the category card and Beach & Ricefields' own activity card were forced to show the same photo and couldn't be swapped independently, same problem Lessons' `categoryImage` solved on 7 Oct 2026. Rides still has no `categoryImage` and still falls back to `items[0].image` (`beach`'s).
**Shoot details, required** (29 Nov 2026 SHOOT-DETAILS, Chloe via Ro): after "Number of models", every photoshoot asks "People coming in total, including models" (`shootInfo.team`, pills from the model count up to `maxPeople`; lowering below the model count is impossible and raising the model count above it clears it), then, before "Who's taking the photos?", "What's the shoot for?" (`SHOOT_PURPOSES`: personal, prewedding, fashion, brand, other). Other needs a short text; brand needs a name, and takes an optional website or Instagram. All of it lives in one `shootInfo` state object, reset with `EMPTY_SHOOT_INFO` beside every `setPhotographerAddon(null)`, and `shootInfoComplete` gates `detailsComplete`. The WhatsApp message replaces "Group size" with "Models: N" and "People coming in total: N" for photoshoots, then "Shoot for", "Brand" and "Website/socials" ("not given" when empty). None of it is logged; the booking log schema is unchanged.

Every photoshoot card and the step-2 detail screen show: "BYO Photographer or add a Salty Cowboy photographer" (descriptive text only, not a selectable). Riding-experience selector is never shown for photoshoots (unchanged).

**Photographer choice, required** (8 Nov 2026, Simone: she must know whether they bring their own): every photoshoot asks "Who's taking the photos?" with two rows, "We're bringing our own photographer" and "Add a Salty Cowboy photographer: IDR ... (N photos)". `photographerAddon` is null until one is picked, and `detailsComplete` waits for it. Own photographer adds "Photographer: bringing their own" to the WhatsApp message. Photoshoot people are "Models" in the form and the message. Every photoshoot description except Cottages and Paddock carries Ro's static line: "All photoshoots are static. No riding except in Walk to the beach, for the Beach Shoot only, and you can wear a suitable dress." (Cottages dropped it on 29 Nov 2026, COTTAGES-NO-STATIC: Chloe said it made people think the Cottages shoot involves a horse, and it has none. The Photoshoots intro still carries it.) (Paddock dropped it on 11 Dec 2026, PADDOCK-COPY-TRIM, Simone crossing it out on the live page, along with "You can also shoot outside the paddock in designated areas with beautiful backdrops". Its description is now just the green-and-lush line and the no entering or touching restriction.) The Salty Cowboy row was originally a single checkbox, Sits at the bottom of **"2. Who's coming?"**, directly after the "I'm booking for someone else" checkbox, hidden with `section2Collapsed`. Price and photo count auto-match whichever duration the customer already picked for their own shoot. Flat rate of IDR 2,000,000 and 20 photos per hour (1 Sep 2026 PHOTOG-PRICE-FLAT, replacing the old IDR 2,500,000-anchored block formula): 1hr = IDR 2,000,000 (20 photos), 1.5hr = IDR 3,000,000 (30 photos), 2hr = IDR 4,000,000 (40 photos), 3hr = IDR 6,000,000 (60 photos). The 1/1.5/2hr figures are Ro's exact given values; the 3hr figure (Stable, Paddock, and Cottages' only duration) extrapolates the same flat rate, per Ro's explicit confirmation, awaiting Simone's sign-off like the other derived prices below. There is no way to add a photographer package for a duration longer or shorter than the shoot itself. Checkbox label shows price and photo count only, no duration; duration still appears in the confirm summary and WhatsApp message. When checked, the computed price is added to the displayed total and included in the WhatsApp message and booking summary.

### Rides

- **Rides no longer share a duration set** (1 Sep 2026 RIDE-DURATION-SPLIT): both still read from the same shared `RIDE_SLOTS` table keyed by duration (8:00am, plus one fixed afternoon start per duration: 1hr → 5:00pm, 1.5hr → 4:30pm, 2hr → 4:00pm), but each activity's own `durations` array now points at a disjoint subset of it, so the two rides no longer offer any of the same duration options. `RIDE_SLOTS` itself is unchanged and still shared infrastructure; only which of its entries each activity draws from has split.
- **Beach & Rice Field Ride:** 1 or 1.5 hr only (2hr removed), per person (IDR 1,600,000 / 2,200,000).
- **Insta Ride:** 2 hr only (1hr/1.5hr removed), per person (IDR 2,700,000, unchanged from before the split). Copy now emphasizes that the full 2 hours means more time and more stops for photos along the way, since it's now our longest ride.
- Both rides are now bookable on Saturdays again, at 8:00am only (Saturday afternoons are still closed sanctuary-wide, so the afternoon slot still drops on a Saturday date for both).
- **Weight warnings link through to Lessons** (6 Sep 2026 WEIGHT-LESSONS-LINK): in both the over-70kg (`w3`) and over-75kg (`w4`) warnings, the quoted word 'Lessons' is a button that calls `goToLessons`, switching `activeCat` to Lessons and returning to step 1 with the same state reset the category tabs perform. The linked substring per language lives in `lessonsToken`, because the word and its quote marks differ ('Lessons', 'Pelajaran', «Уроки»); `bodyWithLessonsLink` splits the body on it and falls back to the plain string if absent. The minimum-age warning is unaffected. `.ww-title` is font-weight 500.
- **Weight rules in the UI:** blanket 75 kg max, max 2 riders over 70 kg (restored 11 Dec 2026, WEIGHT-75-TWO-HORSES; the 11 Nov 2026 WEIGHT-70 blanket 70 kg max is superseded). Per-horse allocation (Lundstar walk-only max 1 hr, Othello all gaits at 77, Whiskey max 50 kg, others under 70) is handled by Simone on WhatsApp confirmation and intentionally NOT enforced in code. Othello's own 77kg figure is the horse's actual physical capability, not the site's UI cap, and is unaffected by the UI cap moving to 75kg.
- **"I'm booking for someone else" checkbox** (29 Aug 2026 BOOKING-FOR-OTHER, relocated 1 Sep 2026 RIDER-INFO-MODAL): riding activities only (Beach & Rice Field Ride, Insta Ride, Dressage Masterclass, i.e. every activity with `riding: true`). Lives at the bottom of **"2. Who's coming?"**, alongside the photographer add-on, both wrapped in `addon-group` (10 Sep 2026 CHECKBOXES-UNDER-WHOS-COMING, per Ro, reversing the 1 Sep move to its own card under the booking summary). **Consequence to keep in mind:** it now hides with `section2Collapsed`, so once the rider fields are complete and section 2 auto-collapses, the checkbox is off screen until the user reopens section 2 (one tap on the heading, or the summary card's Edit link, which reopens sections 1 and 2). That visibility is exactly what the 1 Sep move was protecting and what this change trades away. The two checkboxes never appear together, since `isRiding` and `isPhotoshoot` are mutually exclusive. Unchecked by default; resets to unchecked both explicitly on every activity-change path and defensively whenever `isRiding` goes false. When checked, adds one line to the WhatsApp payload after the "Group size" line: "Booking on behalf of another rider. 75kg weight guideline shown to the person booking." Unchecked, the payload is unaffected. Not shown for photoshoots or non-riding lessons.
- **Rider info popup** (1 Sep 2026 RIDER-INFO-MODAL): checking the box above opens a popup automatically. It covers everything the actual rider (not the booker) needs to know: arrival time (new copy, "please arrive 15 minutes before the start time"), the 75kg weight guideline, and where the booking cost funds (reusing the existing "What your booking cost funds" copy, not duplicating it). Below that sits a ready-to-copy message, in whichever of the three site languages the booker currently has selected (not always English, unlike the WhatsApp message to Simone), opening with a greeting and a one-line activity/date/time summary, then the same three sections, then a closing line. A "Copy message" button copies it via the same clipboard-then-textarea-fallback pattern already used for the WhatsApp message. Closing the popup (✕ or backdrop click) does not uncheck the box; instead the checkbox's own card shows a short reopen prompt ("We've prepared everything they need to know...") that reopens the same popup on click, so the booker can view or copy it again without unchecking and rechecking. Unchecking the box removes the reopen prompt and closes the popup if it's open (one shared effect keyed on the checkbox state, not scattered across every reset call site). Ten new translation keys (`riderInfo*`), all prefixed to avoid colliding with the existing `bookingForOtherNote` used elsewhere. No pricing or offering data changed, so no Google Sheet update was needed for this one.

### Lessons

Order: Join Up, Horse Whisperer Course, Horse grooming, Group Clinic, Dressage Masterclass.

**Dressage Masterclass is hidden for now** (11 Nov 2026 DRESSAGE-HIDDEN, Ro: "hide the dressage option under lessons for now"). It carries `hidden: true`, and `ACTIVITIES` drops hidden items as it is built, so it appears in no list, no category card preview and no lookup; customers see four Lessons. Its deep link `/dressage-masterclass` falls back to the normal picker (`activityIdForSlug` only resolves listed activities). The Lessons intro switches from `introLessons` ("Every session except the Dressage Masterclass is off-saddle") to `introLessonsGround` ("Every session is off-saddle") via `DRESSAGE_LISTED`, in all three languages. Its slots, price, copy and image are all untouched, so bringing it back is deleting the one `hidden: true` line. Everything below that describes Dressage is how it behaves when listed.

| Lesson | Max duration | Pricing basis | Price |
|---|---|---|---|
| Join Up | 1.5 hr | Per person | IDR 2,500,000 (1hr) / IDR 3,150,000 (1.5hr) |
| Horse Whisperer Course | 3 days | Flat, 1 or 2 people same price | IDR 22,500,000 total |
| Horse grooming (wet or dry) | 1.5 hr | Per booking (flat) | IDR 1,250,000 (1hr) / IDR 1,875,000 (1.5hr) |
| Group Clinic (Leadership/horsemanship class) | 1.5 hr (fixed) | Flat per session, 3 to 6 people | IDR 6,000,000 |
| Dressage Masterclass | 50 min | Per rider (private) | IDR 2,900,000 |

Lunge Lesson has been removed entirely (activity, pricing, copy, all three languages).

**Lesson start times (each activity has its own flat, duration-independent list, 29 Aug 2026 LESSON-SLOTS-SPLIT):**
- Join Up: 8:30am, 9:30am
- Horse grooming (26 Dec 2026 GROOMING-UPDATE, Simone): only 10:00-12:00 and 15:00-16:00, and the session must finish inside the window. So `GROOMING_SLOTS` is keyed by duration: 1hr 10:00am, 11:00am, 3:00pm; 1.5hr 10:00am, 10:30am. The 3:00pm start drops on Saturdays (closed Saturday afternoon). Any older line here that calls grooming's slots flat, morning-only or 8:30/9:30/10:30am is superseded.
- Group Clinic: 8:30am only
- Dressage Masterclass: 8:30am, 9:30am

These replace the old shared three-times table (9:30am/10:30am/3:00pm) that Join Up, Horse grooming and Group Clinic all used to draw from, and Dressage's old four-slot table (9:00am/10:00am/4:00pm/5:00pm). All the new slots sit before noon, so the existing Saturday-afternoon closure filter no longer removes anything from any of these four activities, Saturday availability now equals weekday availability for them. Horse grooming's 1.5hr price (IDR 1,875,000) is calculated as 1.5× the 1hr price, per Ro; awaiting Simone's sign-off like the other derived prices below.

**Horse grooming** (26 Dec 2026 GROOMING-UPDATE, Simone): price is per horse for 1 person, a friend joins free, always 1 horse, max 2 people. `noExperience: true` removes the riding experience question (`asksExperience`), so the WhatsApp message and booking log carry none for it. `friendFree: true` shows the "Bring a friend for free" chip, shared with the Horse Whisperer Course. The description states the times, so change it and `GROOMING_SLOTS` together. Activity descriptions go through `formatIntro`, so `**text**` is bold there too (GROOMING-BOLD); Simone wants "Bring a friend for free!" bold in all three languages.

**Group Clinic:** the C31 leadership-through-horses copy. 3 to 6 people, 1.5 hr fixed, IDR 6,000,000 flat per session, single 8:30am start time. No riding experience required (ground-based, no weight selector). Title is "Group Clinic (Leadership/horsemanship class)" in all three languages (29 Aug 2026 GROUPCLINIC commit; the parenthetical stays in English in every language). Minimum group size of 3 is enforced by `peopleOptions()`, which now reads a `minPeople` field alongside `maxPeople`, so "1" and "2" are never offered as selectable group-size pills for this activity; `initRiders()` also clamps defensively to the activity's `minPeople` when set. Card image: `images/group-clinic.jpg` (7 Oct 2026 GROUPCLINIC-PHOTO-SWAP), the groundwork-in-arena photo that previously sat on the Horse Whisperer card. Replaces `images/group-clinic.avif`, which is removed from the repo entirely, not kept as a fallback.

**Horse Whisperer Course:** card image reverted to `images/horse-whisperer.jpg`'s original photo (stable-doorway shot of the brown and white pony) on 7 Oct 2026 (GROUPCLINIC-PHOTO-SWAP), undoing the 6 Oct 2026 swap that had put the groundwork-in-arena photo there; that photo now sits on the Group Clinic card instead, see above. 10 hrs total across 3 days (two 3.5 hr sessions + a closing 3 hr session, including 2 hrs choice of grooming or another related activity). Shrunk from 4 days to 3, and Friday dropped, on 29 Aug 2026 (WHISPER-3DAY commit); the old shape was three 3 hr sessions + a closing 1 hr session across Mon/Tue/Thu/Fri. Bookable days restricted to Monday, Tuesday, Thursday only (no Wednesday, no Friday, no Saturday), all inside a single week. Because that leaves **exactly one valid set of days per week**, the picker books a week at a time (10 Sep 2026 COURSE-WEEK-PICKER): tapping any offered day selects all three via `courseWeekDates`, tapping a selected day clears the week, and removing one chip removes all three. A week is only offered when `courseWeekBookable` says all three of its days are still ahead, which is what stops a part-past week from being tapped into a state it can never complete. **Times are FIXED, not chosen** (10 Sep 2026 WHISPER-FIXED-SCHEDULE, from Simone's own message): **Monday 8:30am to 12:00pm, Tuesday 8:30am to 12:00pm, Thursday 9:00am to 12:00pm.** Thursday starts later than the other two. Step 1 renders these read-only instead of pickable slot cards, since there is nothing to choose, and tells the customer to message Simone if they need different times, which is her stated fallback. `WHISPER_SLOTS` is a one-entry list holding `WHISPER_TIME` (`"Mon & Tue 8:30am, Thu 9:00am"`) so `availableSlots`, the slot-drop effect and `section1Complete` need no special cases; an effect auto-selects it once the course week is picked, and that string is what reaches the WhatsApp payload, the summary line and the booking log's `time` column. The previous 8:30/9:30am pair was a choice she does not offer, applied one time to all three days, and hid Thursday's later start; it was also still described that way in the customer-facing activity description in all three languages. Open to all rider levels, explicitly stated in the copy. Only one course booking taken per week (wording changed from "accepted" to "taken" in the same commit). Minimum age 8. Mucking out is no longer listed as an inclusion. Simone rejects duplicate bookings on WhatsApp.

The WhatsApp payload reflects the new shape too: the course-schedule line now reads "Course runs Mon, Tue & Thu within one week" (was "...Thu & Fri..."), and the Activity line's duration suffix is overridden to "3 to 3.5 hr/day" specifically for this activity, since its `durations: ["3hr"]` value doesn't reflect the actual per-day session lengths. Every other activity's payload is unaffected, since the override only fires when `actObj.id === "whisper"`.

### Client copy feedback (2 Sep 2026 CLIENT-COPY-FEEDBACK)

A round of client feedback replaced several customer-facing copy blocks across all three languages, no operational rules (durations, prices, group caps, slots) changed as part of this pass:

- **Rides intro** (`introRides`): dropped "emerald rice fields" and "especially magical" as too AI-sounding, in favor of plainer language. Still said Morning/golden hour, not Sunrise/Sunset, until 7 Oct 2026 when the client's next copy pass dropped that sentence entirely and added the 70kg weight-limit line; since 11 Dec 2026 it also says 2 horses take riders up to 75kg (see the weight-cap note above).
- **Insta Ride description** (`descs.insta`): rewritten to lead with "our longest ride at 2 hours" and "more stops for photos", client-supplied copy adopted closely to verbatim.
- **"Who's coming?" subtitle** (`section2Subtitle`): now "A few details to help us prep for your group." (was "...so we can ensure you have the best experience").
- **Funding copy** (`moneyGoesBody`, used by both the Step 2 cost-funds-card and the rider-info modal): rewritten to cover the two outcomes for a recovered horse, back to gentle riding, or adopted out to a family, dropping the "Salty Cowboys began as a rescue and it still is one" framing. **Updated again 3 Sep 2026 (MONEYGOES-VERBATIM):** switched from an editorially-smoothed paraphrase to the client's exact given wording ("Some go back to gentle riding to make money for their friends, others can go to a family that is curated by us..."), at the client's explicit request for the literal text rather than the polished version.
- **Photoshoots intro** (`introPhotoshoots`): opening sentence simplified to "Photos with our rescue horses at our best spots around the property" (was "Beautiful, story-telling photos... most scenic backdrops"); rest of the paragraph (BYO/add-on note, per-horse pricing note) unchanged in substance. **Updated again 3 Sep 2026 (BEACH-SHOOT-MOUNTED):** the Beach shoot sentence changed from "you'll walk alongside your horse down to the sand" to "you'll sit on your horse for the walk down to the sand" in all three languages, so the copy matches what actually happens; no operational rule changed, the Beach shoot was already the only photoshoot where people mount a horse. Caught and fixed in the same pass: this paragraph's stated photographer add-on price was still the old IDR 2,500,000/25-photo figure from before PHOTOG-PRICE-FLAT, now corrected to IDR 2,000,000/20.
- **"Photographer" capitalization** (`byoPhotographer`, English only): lowercased the mid-sentence "Photographer" in "Bring your own Photographer or add a..." per the client's report of inconsistent capitalization in the photoshoot tab.
- **Brand name consistency**: every remaining singular "Salty Cowboy [noun]" adjectival use (`addonTitle` in all 3 languages, `introPhotoshoots` in id/ru, the WhatsApp payload's add-on line) changed to "Salty Cowboys", matching `byoPhotographer` and the funding copy, which already said "Salty Cowboys". The client separately flagged that the hero logo image itself still reads "SALTY COWBOY" (singular). **Superseded 3 Sep 2026 (BRAND-NAME-SINGULAR):** Ro confirmed "Salty Cowboy" singular, not "Salty Cowboys", is the correct brand name, the logo was right all along. Every remaining "Salty Cowboys" in the app, the 6 changed by this bullet plus everywhere else it already said "Salty Cowboys" before this pass (page `<title>`, meta description, loading-screen label, `byoPhotographer`, `notesPlaceholder`, `notice`, `riderInfoMsgIntro`, `introPhotoshoots` in en, the WhatsApp message title, logo `alt` text), 24 occurrences total, was changed back to "Salty Cowboy". See Open Items.
- **Lessons intro** (`introLessons`): simplified to two direct sentences, dropped the "natural horsemanship" flourish.
- **Horse Whisperer Course description** (`descs.whisper`): rewritten in plainer, more direct language; the closing line changed from "Bring a friend for free" to "This course is for two people, so bring your friend!" (the `friendFree` gift-chip badge on the Step 1 card is unchanged and still accurate, since the course price is flat for 1 or 2 people either way).
- **Group Clinic description** (`descs.groupclinic`): closing clause changed from "the same skills that carry into any team or boardroom... business teams and horse people alike" to "...any team setting... business teams, and friend groups that ride."

### Notes section

Every activity's notes field shows a small hint above the textarea: "We want you to have a memorable experience. If the times are not suitable, or you have an additional request, please let us know here."

### Main page

**Hero heading** (12 Nov 2026 HERO-ACCOMMODATION, Ro): "Book your experience and accommodation" (`heroTitle1` + `heroTitle2`; id "Pesan pengalaman dan akomodasi Anda", ru "Забронируйте впечатление и проживание"). `.hero-title` was `white-space: nowrap`, which clipped the longer line, so it is now `text-wrap: balance` and sits on two lines. The `<title>` tag still reads "Book your experience".

Step 1 (the activity picker) opens directly on the "Choose an activity" heading, no card or mission paragraph above it (batch 4, Commit 1 removed the dark "Where the money goes" card, since Step 2's own light "What your booking cost funds" card already carries that copy). Navigation off Step 1 is via each activity card's own "Book →" button only; the global bottom "Next" bar was removed as redundant (Book already sets the activity and advances the screen in one click). Tapping a card still just selects/previews it without navigating.

## Activity browsing (13 Sep 2026 USER-TESTING-ROUND-1)

**`screen` starts at `"category"`, not `"activity"`.** Choosing a category is its own step, because a
watched tester scrolled straight past the Rides/Photoshoots/Lessons tabs. The tabs still exist on the
activity screen for switching. Both screens are step 1 in the indicator, so there are still three dots.

**Activity cards and category cards share one format, at every width:** a fixed-width image column
flush against the card edge (`.act-media` / `.cat-card-media`), then a text column carrying the card's
padding (`.act-info` / `.cat-card-body`) and ending in a pill button pinned to the bottom
(`.act-book-btn` / `.cat-next-btn`). The old `act-left`/`act-right` names are gone and asserted gone,
since they described the opposite layout, and the pre-13-Sep Figma card spec (233px image, full-width
Book bar, mobile-first stacked column) is superseded: those assertions are marked SUPERSEDED in place
rather than deleted, so the old spec is not restored from an old note.

**Category cards are horizontal at every width and equal height.** `grid-auto-rows: 1fr` does the
equalising; the 3-line clamp on `.cat-card-desc` stops one long intro setting that height for all
three. Each card previews the activity names inside it and carries its own Next button.

**`inclusionBlock(t, id)` renders Includes / Not included** from `t.includes[id]` / `t.notIncluded[id]`,
and returns null when an id has no entry, so covering a new activity is a copy change only. Currently
`includes` covers the five photoshoots and `whisper`; `notIncluded` covers **`whisper` only**, since Ro
removed the Not-included band from photoshoots on 13 Sep 2026.

**`guidedRide: true` scopes ride-specific copy, and is NOT the same as `riding: true`.** Three
activities are `riding: true` (`beach`, `insta`, `dressage`); only the first two are guided beach rides.
The lead-rope / trot / canter / no-gallop note and the ride Includes line are gated on `guidedRide`,
because Simone's wording describes staff walking alongside and assessing riders at the beach, which is
not what a dressage masterclass is. Widening the gate to `riding` would put invented claims on dressage.

**Weight limit note: the 11 Nov 2026 WEIGHT-70 change to 70kg was itself superseded on 11 Dec 2026 (WEIGHT-75-TWO-HORSES), so `w3Body` exists again and the policy lives in four keys.** **The weight limit is RESOLVED at 75kg (16 Sep 2026).** Simone's WhatsApp template saying "max. 70 kg"
is the stale side; the page was right. Her supplied wording now runs through all four weight keys
(`w3Body`, `w4Body`, `bookingForOtherNote`, `riderInfoWeightBody`) in all three languages, and hardens
two things beyond the number: the limit is **with clothes on**, and riders **will** be weighed at the
stables rather than "may be confirmed if needed". Over 75kg cannot ride, and is not refunded.

Keep these four in step. They are the same policy stated to four different audiences, and softening one
of them puts a contradiction one screen away from the firm version. The previous softer strings are kept
as SUPERSEDED comments in `tests/assert.js` so they are not restored from an old note.

**Before deleting anything from a description or a band, check it is stated somewhere else.** The
paddock "do not enter, do not touch the horses" restriction existed in exactly one place at the moment
the band was removed, and would have vanished from the site with it. It now lives in the paddock
description, asserted in all three languages. This is a safety restriction, not marketing copy.

**Every line in that block is sourced from the activity description that already existed.** Do not add
a line asserting what a package contains without checking with Simone first: it is commercial
information, and a customer who turns up expecting a horse that is not there is a real cost. Where the
existing copy did not say, the line was left out rather than guessed. `photo_stable` in particular does
not state whether a horse is included, so its Includes line does not claim one.

**Collapsed sections 1 and 2 show their selection, or `t.nothingSelected`.** This reverses the earlier
"hint line is permanent" decision; see the superseded-assertion comment in `tests/assert.js`. Section 3
already behaved this way.

**`tests/smoke.js` reads `#root`, never `document.body`.** body.innerHTML contains the inline script
source, so substring checks against it match the JavaScript text and pass no matter what renders. That
bug hid in the suite until the first screen changed and the checks did not notice.

**Type scale (13 Sep 2026).** Three tiers, and new CSS should pick one rather than inventing a size:
**14px** for body copy, meaning any prose sentence a customer reads. **11px** for everything that is
not body copy and not a heading: chips, pills, tag labels, counts, chrome. Headings keep their own
sizes (16/18/20, plus `.rider-info-section-title` at 13). Before adding a rule, check the audit
one-liner in the CHANGELOG entry: several classes carrying font sizes are dead CSS with no JSX user
(`.session-note`, `.byo-note`, `.act-meta`, `.price-note`, `.match-rider-name`, `.cat-intro-text`).

**Read more / Read less** lives on `.act-desc` and `.cat-card-desc`. The toggle renders only where the
text actually overflows, measured per element in a ref callback rather than guessed from a character
count, because a character threshold is wrong the moment the column width or the language changes.
Two things will break it if touched carelessly: the measurement must stay skipped while expanded (an
expanded element reports no overflow, so the toggle would remove itself on first click), and
`toggleDesc` must keep `stopPropagation` (both descriptions sit inside a card whose click navigates).
`.cat-grid` also has to drop `grid-auto-rows: 1fr` while anything is expanded, or one expansion
stretches every card.

## Booking log (10 Sep 2026 BOOKING-LOG)

Write-only. One row per Send click, `navigator.sendBeacon` to an Apps Script `/exec` endpoint, into a
**separate** spreadsheet from Simone's Customer Offerings sheet. Nothing is ever read back. No
availability, capacity or pricing logic depends on it, and the site must keep working with the endpoint
unreachable.

**The endpoint URL is committed, and public.** GitHub Pages serves `index.html` from a public repo, so
the live page cannot log without it; it is also readable from the page source by anyone. `doPost`
validates `activity_id` against the twelve real ids, so junk rows need a lucky guess and are cheap to
delete. If it is ever abused, create a NEW deployment (which issues a new URL) and update
`LOG_ENDPOINT`. Setting it to `""` turns logging off locally without touching anything else. An
assertion pins the exact URL, so a typo or an accidental blanking fails loudly rather than silently
logging nothing.

**Rules that are easy to break by accident:**

- `logEvent(type, build)` takes a **thunk**. Never `logEvent("booking", bookingLogRow(ref))`: that
  evaluates the builder as an argument, outside the try/catch, and a throw lands between
  `openWhatsApp` and `setScreen("confirm")`, stranding the customer on a dead screen with no copy
  fallback. Logging must never be able to cost a booking.
- `bookingLogRow` is a **whitelist**, not a filter. Rider **names** and free-text notes must never
  reach it; `notes` contributes only a `has_notes` boolean. `tests/assert.js` cannot scope an
  assertion to a function body, so nothing automated can prove this. The pinned source block is the
  only defence and it only catches an edit to that one function. Ages, weights and experience ARE
  logged as of schema v2 (11 Sep 2026), names still are not, and `missing('riderList("name")')` is
  what keeps it that way.
- Dates come from `sortedDates` with `s.m + 1`, never from `formattedDates` (English prose).
  `sortedDates` months are **zero-indexed**. No test can catch an off-by-one; read the sheet by eye.
- `duration` logs the **raw** state value (`"3hr"`), not the WhatsApp display suffix
  (`"3 to 3.5 hr/day"`), so the column stays groupable.
- **There is no `weight_asked` column and there should not be one.** It existed from 10 Sep to 11 Sep
  on the stated grounds that four zero counts could not be told apart from "asked, everyone was
  light". That was false: `index.html:2958` makes `r.weight` mandatory for every rider whenever
  `showWeight` is on, so "everyone light" is `w1 = num_people` and four zeros only ever meant not
  asked. Do not re-add it.
- **Schema v2 (11 Sep 2026 LOG-RIDER-PROFILE)** adds `ages`, `weights` and `experience`: comma-joined,
  **index-aligned** per-rider lists, so position `i` is the same person in all three. `riderList`
  returns `""` rather than `",,"` when a field was never asked (photoshoots collect neither age nor
  experience), so an empty cell reads as "not collected" and a populated one always has `num_people`
  entries. It also **drops three derived columns**: `is_course` (true only for `whisper`, so it
  restated `activity_id`), `weight_asked` and `date_count`. `w1`-`w4` stay, redundant with `weights`
  on purpose.
- **The test for a derived column is how painful the derivation is in a sheet formula**, not whether
  it is technically redundant. Only `w1`-`w4` pass it: counting "bookings with anyone over 70kg" from
  the string `"w2,w3,w1"` means splitting and matching per row in Sheets, versus `=SUM(w3:w4)`, and
  that number is the one telling Simone she has a horse problem. The three that failed and were
  removed on 11 Sep: `is_course` (`=activity_id="whisper"`), `weight_asked` (`=SUM(w1:w4)>0`, or just
  an empty `weights`), `date_count` (`=COUNTA(SPLIT(dates_iso,","))`). Apply this test to any column
  proposed in future; two of those three were added by me without being asked for.
- **`booking_for_other`** covers Rides AND Lessons as of 11 Sep 2026 (`canBookForOther = !isPhotoshoot`,
  Ro's request). The weight guidance inside that flow (the modal section, the copyable message and the
  WhatsApp line) is gated separately on `showWeight`, because four of the five Lessons are groundwork
  and never ask for weight. Do not re-couple the two: opening the gate without gating the copy tells
  someone booking a Join Up session their friend must be under 75kg.
- **`grooming_type`** (renamed from `grooming`, 11 Sep 2026) is `wet`, `dry` or blank. It is which
  grooming STYLE was chosen on the one activity that offers a choice, whose id is `masterclass` and
  whose customer-facing name is "Horse grooming (wet or dry)". It is NOT "did they groom": Horse
  Whispering includes 2 hours of grooming and is correctly blank here. The old name was ambiguous
  enough that Ro asked what it meant twice.
- **New columns go at the END of `COLUMNS`.** `setupHeaders()` rewrites row 1 in place and does not
  touch the rows under it, so inserting mid-list shifts the headers off the data and silently
  mislabels every existing row. This is why `ages`/`weights`/`experience` sit after the manual
  `outcome` and `horse` columns rather than next to `w1`-`w4` where they belong logically.
- **Changing `COLUMNS` is a two-part deploy.** `doPost` maps the payload onto whatever headers the
  sheet currently has, so a client that sends a key with no matching header **drops it silently**.
  Push the site and re-run `setupHeaders()`, or the new fields go nowhere and nothing reports it.
- The `Ref: SC-XXXXXX` line appended in `handleSend` is the **join key** between a sheet row and
  Simone's WhatsApp thread. `outcome` and `horse` ship as empty columns and are only fillable because
  of it.
- `apps-script/Code.gs` appends **by header name**, never by position, and its `VALID_ACTIVITY_IDS`
  must be kept in sync with `ACTIVITIES` in `index.html`.

**The two silent failure modes.** A deployment set to "Anyone with a Google account" instead of
"Anyone" redirects the POST to a login page while `sendBeacon` still returns `true`. And creating a
*new* deployment issues a *new* `/exec` URL, orphaning the old one. Both produce a spreadsheet
identical to "no bookings", for weeks. `setupDeadLogTrigger()` is the only thing that tells them apart.

**Phase 2 (funnel events on step 2) is designed but not built.** See the design doc in
`~/.gstack/projects/rowenabaulch/`.

## Open items (not yet resolved)

- **The booking log endpoint is live but unproven on a real device** (10 Sep 2026): spreadsheet, Apps Script deployment and `LOG_ENDPOINT` are all wired up and verified by curl, but no booking has been made from an actual phone yet. The acceptance gate (7 steps, including reading the date cell by eye for the zero-indexed month) has not been run.
- **Is Salty Cowboy supply-constrained or demand-constrained?** Unconfirmed and load-bearing for what the booking log is for. One question to Simone settles it: is she turning bookings away for lack of horse-hours, or does she have empty hours she wants filled?
- **Both rides regained Saturday availability on 29 Aug 2026** (BEACH-8AM commit, corrected same day to cover Insta Ride too): the new shared 8:00am slot is bookable on Saturdays; each ride's afternoon slot still drops on a Saturday date, same as before. Previously both rides showed zero Saturday availability at all, confirmed acceptable by Ro at the time (consistent with the Horse Whisperer Course also having no Saturday availability); that constraint no longer applies now that both rides have a morning option.
- ~~**Weight selector added to Beach Photoshoot only**~~ Superseded 7 Oct 2026 (BEACH-RICEFIELD-MERGE): Beach Photoshoot no longer mounts riders, so `needsWeight` was dropped and no photoshoot asks for weight any more.
- **Paddock/Stable 3 hr price (IDR 3,750,000)** is derived from Simone's existing +500K per 30 min pattern. Awaiting her final sign-off. Rice Field no longer exists as its own activity (merged into Beach 7 Oct 2026 BEACH-RICEFIELD-MERGE), so this never applied to it anyway.
- **Insta Ride's 1hr/1.5hr prices are moot as of 1 Sep 2026 (RIDE-DURATION-SPLIT)**: Insta Ride is now 2hr-only, so its former 1hr (IDR 1,600,000) and 1.5hr (IDR 2,000,000) price points, previously flagged here as copied from Beach & Rice Field Ride and awaiting sign-off, no longer exist and don't need one.
- **Horse grooming 1.5hr price** (IDR 1,875,000) was calculated as 1.5× the 1hr price, per Ro's explicit instruction. Awaiting Simone's sign-off.
- **Photographer add-on now auto-matches the shoot's own duration** (29 Aug 2026 redesign, per Ro's explicit correction), replacing the old independent 4-tier picker. The underlying rate moved from an IDR 2,500,000-anchored block formula to a flat IDR 2,000,000/20-photos per hour rate on 1 Sep 2026 (PHOTOG-PRICE-FLAT), per Ro's exact figures for 1/1.5/2hr. Awaiting Simone's sign-off on the 3hr figure (IDR 6,000,000, 60 photos), which extrapolates that same flat rate since Ro didn't give a 3hr figure directly, only confirmed the extrapolation approach; this is the only tier without a directly-given number.
- **Dressage Masterclass position:** the new Lessons order only specified 4 items; Dressage was appended at the end (5th position) per Ro's confirmation. No change to its pricing or copy (its slots did change later, see LESSON-SLOTS-SPLIT above).
- **RESOLVED 3 Sep 2026 (BRAND-NAME-SINGULAR):** the hero logo image reading "SALTY COWBOY" (singular) was flagged 2 Sep 2026 as a possible mismatch against copy that said "Salty Cowboys" elsewhere. Ro confirmed "Salty Cowboy" (singular) is the correct brand name, so the logo asset was right all along; every text instance of the plural was changed to match it instead (see CLIENT-COPY-FEEDBACK below), no image asset ever needed fixing.

## Working with Simone

Simone is not technical. Do not expect her to review code. She reviews:
- The live site (or a preview URL) end-to-end as a booker would experience it
- The Google Sheet "Customer Offerings" tab
- Prose summaries of what's changing, no jargon

Deliverables are always: updated `index.html` (deployed), a TSV paste block for the sheet, and a CHANGELOG entry summarising what shifted.
