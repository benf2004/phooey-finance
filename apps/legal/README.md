# Phooey legal site

The static site at `legal.phooey.foo` serves a directory, `/privacy/`, `/terms/` and `/contact/`. Edit the policy fragments in this directory. The shared page template, contact details and effective date are in `build.mjs`. The build copies only the selected Phooey brand assets and public files. Keep review material outside `dist/`.

From the repository root, run locally with Node 24 and Python.

```sh
node --test apps/legal/site.test.mjs
python3 -m http.server 8002 --bind 127.0.0.1 --directory apps/legal/dist
```

Open <http://127.0.0.1:8002/>. To validate the static Worker without publishing, run `(cd apps/legal && ../../node_modules/.bin/wrangler deploy --config wrangler.jsonc --dry-run)`. The Worker has no account, database or secret bindings.

See [review notes](REVIEW.md) before any release. Publish only after separate approval, and verify the legal domain before releasing clients that link here. The hosted gateway permanently redirects the old Privacy and Terms URLs to the matching document and redirects the previous contact URL to Contact. Finance static redirects cover the legacy /business/ paths. HTML fallbacks handle static hosts without redirect rules.
