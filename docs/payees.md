# Payees and logos

## Finance

Save a name, its bank aliases, a category and tags in Payees. Matching ignores case, common card processor prefixes and trailing store identifiers. A renamed payee keeps its previous name as an alias. Search matches the original description as well as the displayed name. The directory is stored in each workspace’s settings and is part of a portable backup.

For a new manual, imported or synced transaction, an explicit category wins. Finance checks the existing rules in priority order before filling a missing category from the payee. A saved default must match the transaction type. Omitting tags allows a payee default. A deliberately empty tags field stays empty. Transfers and splits keep their own assignments.

Correcting a transaction in the register offers to save the category as the payee’s default. This is optional. Undo also reverts a default saved in the same step, with revision checks for subsequent edits. Saving a default leaves historical transactions alone. An unreviewed pending hold with no category can be classified when the bank replaces its temporary description on settlement.

## Statement descriptions

Finance and Budget read the SimpleFIN payee separately from the statement description. Budget also keeps Lunch Flow’s merchant and description and can map both columns in CSV files. An explicit note wins. Otherwise, the register shows the original statement text as the note when the payee differs. Saved aliases take precedence over removing a location. For example, “Chili’s Orem UT” displays as “Chili's” with the original statement in Note. Location detection is a best effort for US city and state suffixes. It does not perform fuzzy matching against saved payees.

## Optional web logos

Both apps work without provider credentials. Demos use local artwork. A Budget icon or a Finance domain override takes priority. The local domain list started with [MoneyMatter’s brand seed](https://github.com/benf2004/moneymatter-cloudflare-workers/blob/88ae700c865fa3ffb174ea9c91571ebf210f864a/packages/shared/src/const/brand-logos-seed.json).

The browser loads images directly from the [Logo.dev CDN](https://www.logo.dev/docs/introduction). Known businesses use a domain. Eligible unmatched payees use a URL-encoded name, which can identify a person. Finance limits name lookups to saved or explicit payees and recognized card processor formats. The CDN returns the closest brand for a name, which may be incorrect. A missing or failed image shows initials. The browser sends no page referrer. Images use stable URLs, lazy loading and normal browser caching. No Worker search or download is needed. These requests count against the [CDN allowance](https://www.logo.dev/pricing).

### Configuration

Set `LOGO_DEV_PUBLISHABLE_KEY` to a [publishable key](https://www.logo.dev/docs/platform/api-keys) starting with `pk_` on the Finance and Budget Workers, or once for a combined suite Worker. For hosted releases, set `logoDevPublishableKey` in the private `.private/launch/resources.json` manifest and regenerate configs with `npm run hosted:configure -- .private/launch/resources.json .private/launch`. This sets the variable on Finance and Budget only. Avoid defining the same binding in a secrets file. Keep the manifest and generated configs out of Git.

The previous secret key is unused. Never put a secret key in the publishable setting. Only publishable keys pass through authenticated sessions. After a separately authorized release, reload each app and verify that logo images load from `img.logo.dev`. The [privacy page](https://getfinance.phooey.foo/business/privacy/) links to Logo.dev for [attribution](https://www.logo.dev/docs/platform/attribution).
