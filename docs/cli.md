# Command-line usage

Everything the web UI does is also available as npm scripts, reading the same
`apps.config.json`. Pass script arguments after `--`.

## Fetch metadata from App Store Connect

```bash
npm run fetch:metadata -- --app myapp
```

Downloads your existing metadata for the app via Fastlane and writes it into the
app's metadata folder. Overwrites local files. Needs a bundle ID, credentials,
and Fastlane installed.

## Translate

```bash
npm run translate:metadata -- --app myapp --locales uk,de-DE,ja
npm run translate:metadata -- --app myapp --all-apps   # every configured app
```

Machine-translates from `en-US` into the given locales using your configured AI
provider and model (Settings, or env vars). Without `--locales`, it does all
supported target locales.

## Publish (deliver)

```bash
npm run deliver:metadata -- --app myapp --locales en-US,uk --confirm
```

Uploads the listed locales to your editable App Store Connect version as a
draft. Requires `--confirm`, and each locale must be marked reviewed. It does
**not** submit for review. Fastlane output streams live and is also written to a
timestamped file in `logs/`.

## In-app purchases

```bash
npm run fetch:iap -- --app myapp                 # App Store Connect -> in_app_purchases.json
npm run deliver:iap -- --app myapp               # dry run: list what would change
npm run deliver:iap -- --app myapp --confirm     # upload those changes
npm run deliver:iap -- --app myapp --prices              # dry run: price changes
npm run deliver:iap -- --app myapp --prices --confirm    # change the prices
```

In-app purchase display names (30 characters) and descriptions (45 characters)
live in `in_app_purchases.json`, next to the app's `fastlane/metadata` folder.
fastlane cannot edit them, so metafill calls the App Store Connect API directly
with the same `.p8` key (a raw `.p8` path is required, plus Key ID and Issuer
ID). `fetch:iap` replaces the file with what App Store Connect has.
`deliver:iap` creates missing localizations and updates changed ones; it never
deletes anything, and `--locales a,b` limits it to some locales.

Each product's price lives in the same file under `pricing`: the base country
(`baseTerritory`, an App Store code such as `USA` or `DEU`) and the prices set
by hand (`prices`, in each country's currency). Every country not listed
follows the base price automatically, as in App Store Connect. Prices are only
sent with `--prices`, never with a text push: for each product whose base
country or hand-set prices differ, the whole price schedule is replaced with
the file's set, so removing a country hands it back to its automatic price.
A price must be one App Store Connect offers in that country; otherwise the
dry run names the nearest ones. Changes already scheduled for a future date in
App Store Connect are kept as they are. Price changes go live right away and
need no review. Consumables and non-consumables only; subscriptions are not
covered.

## Screenshots

```bash
npm run deliver:screenshots -- --app myapp               # dry run: list what would change
npm run deliver:screenshots -- --app myapp --confirm     # upload
npm run deliver:screenshots -- --app myapp --dir ~/shots/final --locales de-DE,ja --confirm
```

Uploads localized screenshots to your editable App Store Connect version. Put
them in one folder per locale, `<dir>/<locale>/*.png` (or `.jpg`): they are
shown in file-name order (`01-...`, `02-...`), at most 10 per locale. Without
`--dir` the folder is `screenshots`, next to the app's `fastlane/metadata`
folder.

`deliver:metadata` skips screenshots, so this command calls the App Store
Connect API directly with the same `.p8` key (a raw `.p8` path is required, plus
Key ID and Issuer ID). It compares each folder with App Store Connect by
checksum, uploads only the missing images, fixes the order, and waits for Apple
to accept them; an image Apple refuses (wrong size, for example) is reported.
Running it again when nothing changed uploads nothing. Locales without a folder
are not touched, and a locale whose metadata is not in the version yet is
skipped. Screenshots that are on App Store Connect but not in the folder are
deleted only with `--replace`. It does **not** submit for review.

Mac and Apple TV apps have one screenshot set, picked automatically. An
iPhone/iPad app has one set per device size: name it with `--display-type`
(for example `APP_IPHONE_67` or `APP_IPAD_PRO_3GEN_129`) and point `--dir` at a
folder that holds only that size.

## Ratings and reviews

```bash
npm run fetch:reviews -- --app myapp             # App Store Connect -> customer_reviews.json
```

Read-only. Saves every written review (stars, text, country, developer response)
from the App Store Connect API to `customer_reviews.json`, next to the app's
`fastlane/metadata` folder, and prints the average plus a per-country table. For
iPhone/iPad and Apple TV apps it also queries the public App Store lookup in every
storefront for rating totals that include star-only ratings. Apple doesn't publish
those totals for Mac apps, so for them only written reviews are counted. Needs a
key that can read customer reviews (Admin, App Manager, or Customer Support).

## Translate with another model (bring your own)

To use a model you do not have an API key wired up for, generate a prompt, run
it through that model, and import the JSON it returns:

```bash
# Prompt for only the locales that still need work
npm run prompt:translations -- --app myapp --missing > prompt.md

# Paste prompt.md into the model, save its JSON reply as reply.json, then:
npm run import:translations -- --app myapp --file reply.json
```

`prompt:translations` also accepts `--locales a,b,c` to target specific locales,
or no flag for all target locales. The importer is idempotent per locale,
normalizes dashes and keyword spacing, flags over-limit fields, and marks
imported locales as needing review. After importing while the UI is open, click
**Refresh** to see the new status.

## Notes

- App `platform` (`ios` / `osx` / `appletvos`) must match the app's App Store
  platform, or Fastlane cannot find the version to edit.
- Credentials resolve as: per-app override, then Settings, then `.env`
  (`APP_STORE_CONNECT_*`, and `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` /
  `GEMINI_API_KEY`, `AI_PROVIDER`, `AI_MODEL`).
