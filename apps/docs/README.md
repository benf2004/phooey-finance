# Phooey! documentation

Markdown source for the Phooey help center at https://docs.phooey.foo/. This directory is part of the Phooey monorepo.

## Build and preview

No package installation is required for the included static renderer. From the monorepo root, use Python 3.10+:

```sh
python3 apps/docs/tools/build.py
python3 -m http.server 8000 --directory apps/docs/site
```

Open http://127.0.0.1:8000. The strict builder verifies navigation targets, internal links, anchors and assets, then generates searchable static HTML in `site/`. Source Markdown is also usable in Obsidian. The optional MkDocs configuration remains available for a standard renderer without the custom styling.

Inside `apps/docs`, edit pages under `docs/` and use relative image and article links. Add new page entries in `tools/build.py` and `mkdocs.yml`. Images use fictional data or explicitly labeled illustrations. The supported Markdown subset includes headings, paragraphs, bold/italic, inline code, links/images, numbered/bulleted lists, fenced code and pipe tables.

## Deploy

The dedicated Cloudflare Worker `phooey-docs` serves static assets only; its sole custom domain is `docs.phooey.foo`. It has no backend, account data, secrets or application bindings.

```sh
python3 apps/docs/tools/build.py
(cd apps/docs && ../../node_modules/.bin/wrangler deploy --dry-run)
# Only after an explicit docs release is approved:
(cd apps/docs && ../../node_modules/.bin/wrangler deploy)
```

Review screenshots and all public content before each deployment. Check the docs homepage, guides, search, assets and 404 after the release. To roll back, use the dedicated Worker's deployment history. No Finance, Budget or Invoicer application release is required to update help. The repository move did not change the existing production publishing arrangement; do not deploy as part of a source-only move.
