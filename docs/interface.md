# Interface guide

metafill has three screens, linked from the top bar: **Metadata** (`/`),
**Apps** (`/apps`), and **Settings** (`/settings`).

## Metadata screen

The main workspace: a top bar, a locale sidebar on the left, and the editor for
the selected locale on the right.

### Top bar

- **App picker** - switch between your configured apps.
- **Path** - shows `metadataPath/locale` for the current selection.
- **Progress pill** - how many locales are marked reviewed (e.g. `12/50
  reviewed`).
- **Saved / Unsaved changes** - whether the open locale has unsaved edits.
- **Limits exceeded** - appears if any field in the open locale is over its
  character limit.
- **Apps / Settings** - navigate to the other screens.

### Sidebar - Source

- **Fetch public data** - pulls your listing from the public App Store into
  `en-US`, plus any locale that has a real public localization (English
  fallbacks are skipped). Read-only against Apple; overwrites local source files.
- **Sync App Store Connect** - authenticated Fastlane download of everything in
  your App Store Connect account, including subtitle and keywords (which the
  public API never exposes). Overwrites local files and clears review flags.
  Needs a bundle ID and Fastlane installed.

### Sidebar - locale list

- **Search** - filter locales by name or code.
- **N selected** - how many locales are ticked for bulk actions.
- **Refresh** - re-scan files on disk (use after a command-line import); also
  reloads the open locale if you have no unsaved edits.
- **Select all** / **Clear** - tick or untick all visible locales.
- **Each locale row** has a checkbox (for bulk Translate/Publish), the language
  name and code, and a status badge:
  - `reviewed` - marked reviewed.
  - `translated` - has content, not yet reviewed.
  - `empty` - folder exists but the files are blank.
  - `missing` - no files yet.
  - `source` - the en-US source language.
  - a small warning marker if any field is over its limit.
  - Click a row to open that locale in the editor.

### Sidebar - bulk actions

- **Translate selected** - machine-translates the ticked target locales from
  en-US using your configured AI provider. Output streams live into the panel.
- **Publish reviewed** - uploads the ticked locales that are reviewed to your
  App Store Connect draft. Enabled only when the app has a bundle ID, there is a
  reviewed selection, and there are no unsaved edits. Never submits for review.

### Editor pane

- **Locale title and code**, plus a **Reviewed / Needs review** pill.
- **Translate this language** - machine-translates just the open locale from
  en-US, without touching the sidebar's bulk selection. Shown for target locales
  only (not the en-US source) and enabled once en-US has source content. If the
  open locale has unsaved edits, it asks before overwriting them.
- **Mark reviewed** - marks the open locale reviewed. Disabled while there are
  unsaved edits or a field is over its limit.
- **Fields** - Name, Subtitle, Keywords (single-line, like App Store Connect),
  and Description, Promotional text, Release notes (multi-line). Each shows a
  live character count against Apple's limit.
- **Save** - writes the open locale's files. Saving clears that locale's review
  flag (changed content needs re-review).
- **Output panel** - live output of the last Fetch / Translate / Publish run.

## Apps screen

Each app is a card:

- **Bundle ID** + **Look up** - the look-up fills the name and App Store ID from
  the public App Store.
- **Name**, **App Store ID**, **Platform** (iOS / macOS / tvOS - must match the
  app's App Store platform).
- **Advanced** - the app's folder ID, metadata path, and per-app credential
  overrides (Team ID, Key ID, Issuer ID, .p8 path) for apps on a different team
  or key.
- **Add app**, **Remove**, **Save apps**.

## In-app purchases screen

Open **In-app purchases** from the top bar. Pick the app, then **Fetch from App
Store Connect** to load every in-app purchase with its localized display name
and description. Each product shows the languages it has; **Show all N
languages** adds empty rows for the rest. Counters turn red past the 30 / 45
character limits. **Save** writes `in_app_purchases.json`; **Review changes to
publish** compares the saved file with App Store Connect and lists each new or
changed localization, and **Upload** sends exactly that list. Products removed
from sale are hidden unless you show them.

Each product also shows its **Price**: the base country and every country priced
by hand, with what you get after Apple's commission, loaded live from App Store
Connect. **Show all countries** lists every country with its current price
(automatic ones in grey); search by name or code. Type a price into any country
to set it by hand, pick **Base** to make a country the base for the automatic
prices, or **Make automatic** to hand it back to Apple. Clicking a price field
offers the prices Apple allows there, and a price Apple doesn't offer turns
red. After **Save**, **Review changes to publish** lists new prices separately
from text changes, with before and after per country, and **Change prices**
applies only those. Prices go live right away.

## Ratings & reviews screen

Open **Reviews** from the top bar. Pick the app, then **Fetch from App Store
Connect** to load every written review (stars, title, text, country, and your
developer response) and save it to `customer_reviews.json`. Nothing is ever sent
back: the screen is read-only.

- **Summary** - the average of written reviews with a 5-to-1 star breakdown, the
  overall rating across all countries (see below), and how many reviews still
  have no developer response.
- **By country** - one row per country: written reviews, their average, the
  star breakdown, reviews without a response, and the latest review date. For
  iPhone/iPad and Apple TV apps it also shows each country's public rating total
  and average, which include star-only ratings. Click a row to filter the list.
- **Reviews** - filter by country, stars, or "No response only".

Apple doesn't publish rating totals for Mac apps (the public App Store lookup
reports zero for every Mac app), so for Mac apps the numbers come from written
reviews only. Star-only ratings are visible only on the Ratings page in App
Store Connect.

## Settings screen

Shared by every app; an app can override any of these under its Advanced section.

- **App Store Connect API** - Team ID, API Key ID, Issuer ID, and the `.p8` key
  path.
- **Key file** - status (found / not found / none) plus **Upload .p8** to store
  a key file locally and set its path automatically.
- **AI translation** - Provider (Anthropic / OpenAI / Google Gemini), Model
  (blank uses the provider default), and API key. The key is stored locally and
  excluded from export.
- **Share configuration** - **Export JSON** (Team ID, key IDs, apps list - never
  the `.p8` or AI key) and **Import JSON** (replaces the apps list and shared IDs,
  keeps your local keys). See [Team collaboration](collaboration.md) for the full
  workflow.

Resolution order for any credential is: per-app override, then global Settings,
then environment variables in `.env`.
