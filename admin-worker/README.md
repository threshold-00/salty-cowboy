# Admin Worker setup

The admin page (`threshold-00.github.io/salty-cowboy/admin/`, later `book.saltycowboybali.com/admin/`) lets Simone and Chloe change photos and text on
the booking page. This small Cloudflare Worker sits behind it. It checks their passwords and holds
the GitHub access, so neither ever reaches a browser. Each save becomes a pull request on this repo.
Nothing goes live until Ro merges it.

Setup takes about 15 minutes, on Ro's Mac, once.

## 1. Make a GitHub token

1. Go to github.com → Settings → Developer settings → Personal access tokens → **Fine-grained
   tokens** → Generate new token.
2. Name it `salty-cowboy admin`. Set the expiry to the longest allowed and put a reminder in your
   calendar to renew it. When it expires, saving stops with "Something went wrong on our side".
3. Under Repository access, choose **Only select repositories** → `threshold-00/salty-cowboy`.
4. Under Permissions → Repository permissions, set **Contents** to Read and write and **Pull
   requests** to Read and write. Leave everything else at No access.
5. Generate it and keep the page open for step 3.

## 2. Deploy the Worker

```bash
cd ~/"Documents/Salty Cowboy Booking Engine/salty-cowboy/admin-worker"
npx wrangler login      # opens Cloudflare in the browser, use the RealDays account
npx wrangler deploy
```

The last line prints the Worker's address, like `https://salty-cowboy-admin.<name>.workers.dev`.
Copy it.

## 3. Add the secrets

Each command asks you to paste a value. None of them goes in a file.

```bash
npx wrangler secret put GITHUB_TOKEN     # the token from step 1
npx wrangler secret put SESSION_SECRET   # paste the output of: openssl rand -hex 32
npx wrangler secret put EDITORS          # see below
```

`EDITORS` is each person's name and password, separated by commas:

```
Simone:long-password-one,Chloe:long-password-two,Ro:long-password-three
```

Use long, different passwords (four random words works well) and no commas or colons in them.
The name is what appears on each saved change. To remove someone, set `EDITORS` again without
them: they are logged out at once. Changing `SESSION_SECRET` logs everyone out.

**Optional, recommended: a phone notification on every save.** GitHub does not notify you about
pull requests made with your own token, so without this you have to check for them. Install the
free **ntfy** app, subscribe to a topic name nobody would guess (for example
`salty-cowboy-` followed by random letters), then:

```bash
npx wrangler secret put NTFY_TOPIC       # that topic name
```

Each save then pings your phone. Tapping it opens the pull request.

## 4. Switch it on

Put the Worker's address from step 2 into `CONTENT_API` in `index.html` (search for
`const CONTENT_API`), copy `index.html` over `404.html`, run the tests, and push. Or ask Claude to
do it.

Then send Simone and Chloe the link `https://threshold-00.github.io/salty-cowboy/admin/` and their password.
When the custom domain goes live, change `SITE_URL` in `wrangler.toml` to it and run `npx wrangler deploy`
again, or the preview links in pull requests keep pointing at the github.io address (which still works).

## Approving changes

1. Open the pull request (from the ntfy notification, or github.com/threshold-00/salty-cowboy/pulls).
2. Open the **Preview** link in it. That is the live booking page with the waiting changes applied,
   with a black bar along the bottom to say so.
3. Check the **Checks** on the pull request. A red cross means something in the changes would break
   the page, or uses a long dash. The details name the problem.
4. **Merge pull request** publishes it. GitHub Pages can take up to 10 minutes to stop serving the
   old `content.js`. **Close pull request** throws the changes away.

Simone and Chloe can keep saving while a pull request is open: later saves are added to the same one.
Once it is merged or closed, the next save starts a new one.
