# Phooey homepage

Static homepage source for [Phooey](https://www.phooey.foo/). The original homepage and help center history is preserved in the monorepo; public help now lives separately in `apps/docs`.

From the monorepo root, preview locally:

```sh
python3 -m http.server 8001 --directory apps/site
```

Open http://127.0.0.1:8001. The site needs no build step. Keep its relative URLs and assets intact. The existing homepage publishing arrangement and custom domain are unchanged; do not switch or republish them just because the source moved.
