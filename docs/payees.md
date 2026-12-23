# Payees and logos

## Finance

Save a name, its bank aliases, a category and tags in Payees. Matching ignores case, common card processor prefixes and trailing store identifiers. A renamed payee keeps its previous name as an alias. Search matches the original description as well as the displayed name. The directory is stored in each workspace’s settings and is part of a portable backup.

For a new manual, imported or synced transaction, an explicit category wins. Finance checks the existing rules in priority order before filling a missing category from the payee. A saved default must match the transaction type. Omitting tags allows a payee default. A deliberately empty tags field stays empty. Transfers and splits keep their own assignments.

Correcting a transaction in the register offers to save the category as the payee’s default. This is optional. Undo also reverts a default saved in the same step, with revision checks for subsequent edits. Saving a default leaves historical transactions alone. An unreviewed pending hold with no category can be classified when the bank replaces its temporary description on settlement.

## Optional logo search

Both apps work without provider credentials. The demos use local artwork. In a live workspace an existing Budget icon or a Finance domain override takes priority. The apps check a local name and domain list derived from [MoneyMatter’s brand seed](https://github.com/benf2004/moneymatter/blob/88ae700c865fa3ffb174ea9c91571ebf210f864a/packages/shared/src/const/brand-logos-seed.json). A missing or ambiguous match shows initials.

To enable automatic search, check the [Logo.dev Brand API](https://www.logo.dev/docs/introduction), [image delivery terms](https://www.logo.dev/docs/platform/self-hosting) and [pricing](https://www.logo.dev/pricing) for the account. Configure the server secret `LOGO_DEV_SECRET_KEY` on each Finance workspace Worker and the Budget Worker, or once on a combined suite Worker. The hosted launch script accepts this optional key for Finance in the private providers.json file. The separate Budget Worker reads it from its private budget-secret.json file. Keep both files out of version control. The portal alone cannot enable this feature.

A signed-in browser calls its own Worker with a domain or a cleaned payee label. Unknown names can identify people. Finance limits name searches to saved or explicit payees and recognized bank formats. Plain transaction descriptions only qualify for a local domain match. The logo provider receives no transaction amounts, tags, account IDs, notes or login cookies. A unique name match supplies a domain for image lookup. The Worker returns a bounded raster image. Displaying a logo has no effect on categorization. Browser lookups are cached in memory by workspace or household. Only domain images are reused by the Worker.

Run `npm run check` to test payee recognition, imports, corrections, lookup failures and simulated provider responses. The tests do not call a live logo service.

### Adding a key to an existing hosted release

Use the [Logo.dev secret key](https://www.logo.dev/docs/platform/api-keys) that starts with `sk_`. Never place this key in a browser bundle, a URL, a shell command or a Git commit. The [public privacy page](https://getfinance.phooey.foo/business/privacy/) links to Logo.dev for [attribution](https://www.logo.dev/docs/platform/attribution).

For an existing deployment, run the following from the clean production checkout with its generated Wrangler configs. Enter the key at each hidden prompt. Each command immediately deploys a new Worker version. Repeat the Finance command for any additional slots, using the corresponding config path.

```sh
npx wrangler secret put LOGO_DEV_SECRET_KEY --config .private/launch/beta01.json
npx wrangler secret put LOGO_DEV_SECRET_KEY --config .private/launch/budget.json
```

Keep the same key in the private provider files described above for fresh provisioning. Preserve the original `BUDGET_SECRET`. Check a recognized business in each signed-in app after a full reload. Demos never contact the provider.
