#!/usr/bin/env node

import path from "node:path";
import process from "node:process";

import { findApp } from "../lib/app-registry";
import { normalizeLocale } from "../lib/app-store-metadata";
import { toMessage } from "../lib/errors";
import {
  applyScreenshotPlans,
  describeScreenshotPlan,
  hasChanges,
  planScreenshotPush,
  resolveDisplayType,
  screenshotsDirForApp,
} from "../lib/screenshots";

interface ParsedArgs {
  app: string;
  dir: string;
  displayType: string;
  locales: string[];
  replace: boolean;
  confirm: boolean;
  help: boolean;
}

function parseLocales(value: string): string[] {
  return value.split(",").map((locale) => normalizeLocale(locale.trim())).filter(Boolean);
}

function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    app: "",
    dir: "",
    displayType: "",
    locales: [],
    replace: false,
    confirm: false,
    help: false,
  };

  // `--name value` and `--name=value` both work.
  const valueOf = (name: string, index: number): { value: string; skip: number } | null => {
    const arg = argv[index];
    if (arg === name) {
      return { value: argv[index + 1] ?? "", skip: 1 };
    }
    if (arg.startsWith(`${name}=`)) {
      return { value: arg.slice(name.length + 1), skip: 0 };
    }
    return null;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const app = valueOf("--app", i);
    const dir = valueOf("--dir", i);
    const displayType = valueOf("--display-type", i);
    const locales = valueOf("--locales", i);

    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--confirm") {
      args.confirm = true;
    } else if (arg === "--replace") {
      args.replace = true;
    } else if (app) {
      args.app = app.value;
      i += app.skip;
    } else if (dir) {
      args.dir = dir.value;
      i += dir.skip;
    } else if (displayType) {
      args.displayType = displayType.value;
      i += displayType.skip;
    } else if (locales) {
      args.locales = parseLocales(locales.value);
      i += locales.skip;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

function printHelp(): void {
  console.log(`
Upload localized screenshots to the editable App Store Connect version.

Usage:
  npm run deliver:screenshots -- --app myapp                       # dry run: print the changes
  npm run deliver:screenshots -- --app myapp --confirm             # apply them
  npm run deliver:screenshots -- --app myapp --dir ~/shots/final --locales de-DE,ja --confirm
  npm run deliver:screenshots -- --app myapp --replace --confirm   # also delete what is not in the folder

Folder layout:
  <dir>/<locale>/*.png|jpg, shown in file-name order (01-..., 02-...), at most 10 per locale.
  Without --dir it is the "screenshots" folder next to the app's fastlane/metadata folder.

Behavior:
  Compares each locale folder with App Store Connect by checksum, uploads the
  missing images and fixes the order. Locales without a folder are not touched.
  Screenshots that are on App Store Connect but not in the folder are deleted
  only with --replace. Never submits for review.

  Mac and Apple TV apps have one screenshot set. For an iPhone/iPad app name the
  set with --display-type (for example APP_IPHONE_67) and give a folder that
  holds only that device size.
`.trim());
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  const rootDir = process.cwd();
  const { app, settings } = await findApp(args.app, rootDir);
  const displayType = resolveDisplayType(app, args.displayType);
  const dir = args.dir ? path.resolve(rootDir, args.dir) : screenshotsDirForApp(rootDir, app);

  const { client, version, plans, ignored } = await planScreenshotPush(app, settings, {
    dir,
    locales: args.locales,
    displayType,
    replace: args.replace,
    rootDir,
  });

  console.log(`${app.id} ${version.versionString} (${version.state}), ${displayType}, from ${dir}`);
  for (const folder of ignored) {
    console.log(`! ${folder}: skipped, not an App Store locale`);
  }
  for (const plan of plans) {
    console.log(describeScreenshotPlan(plan));
  }

  const changing = plans.filter(hasChanges);
  const skipped = plans.filter((plan) => plan.skipped);

  if (changing.length === 0) {
    console.log(
      skipped.length === 0
        ? `\n${app.id}: screenshots already match App Store Connect.`
        : `\nNothing to upload; ${skipped.length} locale(s) skipped.`,
    );
    return;
  }

  if (!args.confirm) {
    console.log(`\nDry run: ${changing.length} locale(s) to change. Re-run with --confirm to upload.`);
    return;
  }

  console.log("");
  const failed = await applyScreenshotPlans(client, changing, displayType, { log: console.log });

  for (const { locale, error } of failed) {
    console.error(`! ${locale}: ${error}`);
  }

  console.log(
    `\nUpdated screenshots for ${changing.length - failed.length} of ${changing.length} locale(s) of ${app.id} ${version.versionString}.`,
  );

  if (failed.length > 0 || skipped.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(toMessage(error));
  process.exitCode = 1;
});
