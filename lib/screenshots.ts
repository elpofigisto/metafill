// Localized App Store screenshots, sent straight through the App Store Connect
// API (metafill runs fastlane with screenshot uploads switched off).
//
// One folder per locale holds the images: `<dir>/<locale>/*.png|jpg`, shown in
// file-name order. The default <dir> is `screenshots` next to the app's
// `fastlane/metadata` folder, which is fastlane's own layout. A push compares
// each folder with the editable version by MD5 checksum, uploads what is
// missing and fixes the order. A screenshot that is on App Store Connect but
// not in the folder is deleted only when the caller asks for it (`replace`).

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { metadataRootForApp, resolveCredentials } from "./app-registry";
import { ALL_LOCALES, normalizeLocale } from "./app-store-metadata";
import { createAscClient, type AscClient } from "./asc-api";
import { hasProp, toMessage } from "./errors";
import type { AppConfig, AppPlatform, Credentials } from "./types";

/** App Store Connect holds at most this many screenshots per set. */
export const MAX_SCREENSHOTS = 10;

const IMAGE_FILE = /\.(png|jpe?g)$/i;

const ASC_PLATFORM: Record<AppPlatform, string> = {
  ios: "IOS",
  osx: "MAC_OS",
  appletvos: "TV_OS",
};

// A Mac or Apple TV listing has one screenshot set. iPhone and iPad listings
// have one per device size, so there the caller names the set.
const DEFAULT_DISPLAY_TYPE: Partial<Record<AppPlatform, string>> = {
  osx: "APP_DESKTOP",
  appletvos: "APP_APPLE_TV",
};

// Version states in which App Store Connect still accepts screenshot changes.
const EDITABLE_STATES = [
  "PREPARE_FOR_SUBMISSION",
  "DEVELOPER_REJECTED",
  "REJECTED",
  "METADATA_REJECTED",
  "INVALID_BINARY",
  "READY_FOR_REVIEW",
];

// Reserved but never finished, or refused by Apple: not a usable screenshot.
const BROKEN_STATES = new Set(["AWAITING_UPLOAD", "FAILED"]);

// How many locales are read from App Store Connect at once while planning.
const PLAN_BATCH = 4;

export interface LocalScreenshot {
  fileName: string;
  filePath: string;
  fileSize: number;
  checksum: string;
}

export interface RemoteScreenshot {
  id: string;
  fileName: string;
  checksum: string;
  state: string;
}

export interface EditableVersion {
  id: string;
  versionString: string;
  state: string;
}

export interface ScreenshotPlan {
  locale: string;
  localizationId: string;
  /** The locale's set of this display type, when App Store Connect has one. */
  setId: string | null;
  local: LocalScreenshot[];
  /** For each local file, the id of the same image on App Store Connect, or null. */
  keptIds: Array<string | null>;
  upload: LocalScreenshot[];
  remove: RemoteScreenshot[];
  /** The images already there are in a different order than the files. */
  reorder: boolean;
  /** Why the locale is left untouched, when it is. */
  skipped?: string;
}

interface VersionAttributes {
  versionString: string;
  appStoreState?: string;
  appVersionState?: string;
}

interface UploadOperation {
  method: string;
  url: string;
  offset: number;
  length: number;
  requestHeaders?: Array<{ name: string; value: string }> | null;
}

interface ScreenshotAttributes {
  fileName: string;
  sourceFileChecksum?: string | null;
  assetDeliveryState?: {
    state?: string;
    errors?: Array<{ code?: string; description?: string }> | null;
  } | null;
  uploadOperations?: UploadOperation[] | null;
}

export function screenshotsDirForApp(rootDir: string, app: AppConfig): string {
  return path.join(path.dirname(metadataRootForApp(rootDir, app)), "screenshots");
}

export function resolveDisplayType(app: AppConfig, requested: string = ""): string {
  const displayType = requested.trim().toUpperCase() || DEFAULT_DISPLAY_TYPE[app.platform] || "";

  if (!displayType) {
    throw new Error(
      `App "${app.id}" is an iPhone/iPad app, which has one screenshot set per device size. ` +
        "Name the set with --display-type (for example APP_IPHONE_67 or APP_IPAD_PRO_3GEN_129) " +
        "and point --dir at a folder that holds only that size.",
    );
  }

  if (!/^[A-Z][A-Z0-9_]*$/.test(displayType)) {
    throw new Error(`Invalid display type "${requested}".`);
  }

  return displayType;
}

/** Every `<dir>/<locale>/` folder with its images, in file-name order. */
export async function readLocalScreenshots(
  dir: string,
): Promise<{ byLocale: Map<string, LocalScreenshot[]>; ignored: string[] }> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (hasProp(error, "code") && error.code === "ENOENT") {
      throw new Error(`No screenshots folder at ${dir}. Pass --dir <folder with one subfolder per locale>.`);
    }
    throw error;
  }

  const byLocale = new Map<string, LocalScreenshot[]>();
  const ignored: string[] = [];
  const folders = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();

  for (const folder of folders) {
    const locale = normalizeLocale(folder);

    if (!ALL_LOCALES.includes(locale)) {
      ignored.push(folder);
      continue;
    }
    if (byLocale.has(locale)) {
      throw new Error(`Two folders in ${dir} are the same locale (${locale}). Keep one.`);
    }

    const fileNames = (await readdir(path.join(dir, folder)))
      .filter((name) => IMAGE_FILE.test(name) && !name.startsWith("."))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const shots: LocalScreenshot[] = [];

    for (const fileName of fileNames) {
      const filePath = path.join(dir, folder, fileName);
      const bytes = await readFile(filePath);
      shots.push({
        fileName,
        filePath,
        fileSize: bytes.length,
        checksum: createHash("md5").update(bytes).digest("hex"),
      });
    }

    byLocale.set(locale, shots);
  }

  return { byLocale, ignored };
}

export async function findEditableVersion(client: AscClient, app: AppConfig): Promise<EditableVersion> {
  if (!/^\d+$/.test(app.appStoreId)) {
    throw new Error(`App "${app.id}" needs its numeric App Store ID (Apps page) to upload screenshots.`);
  }

  const versions = await client.list<VersionAttributes>(
    `/v1/apps/${app.appStoreId}/appStoreVersions?filter[platform]=${ASC_PLATFORM[app.platform]}` +
      `&filter[appVersionState]=${EDITABLE_STATES.join(",")}`,
  );
  const version = versions[0];

  if (!version) {
    throw new Error(
      `App "${app.id}" has no editable version on App Store Connect. ` +
        "Create a new version there (Prepare for Submission) first.",
    );
  }

  return {
    id: version.id,
    versionString: version.attributes.versionString,
    state: version.attributes.appVersionState ?? version.attributes.appStoreState ?? "",
  };
}

// The related-resource list carries the attributes; the relationship list
// carries the display order.
async function listSetScreenshots(client: AscClient, setId: string): Promise<RemoteScreenshot[]> {
  const [resources, linkage] = await Promise.all([
    client.list<ScreenshotAttributes>(`/v1/appScreenshotSets/${setId}/appScreenshots`),
    client.list<unknown>(`/v1/appScreenshotSets/${setId}/relationships/appScreenshots`),
  ]);
  const position = new Map(linkage.map((entry, index) => [entry.id, index]));
  const last = Number.MAX_SAFE_INTEGER;

  return resources
    .map((resource) => ({
      id: resource.id,
      fileName: resource.attributes.fileName,
      checksum: resource.attributes.sourceFileChecksum ?? "",
      state: resource.attributes.assetDeliveryState?.state ?? "",
    }))
    .sort((a, b) => (position.get(a.id) ?? last) - (position.get(b.id) ?? last));
}

/** Compare one locale's files with what its set holds. Pure, no network. */
export function planLocale(
  target: { locale: string; localizationId: string; setId: string | null },
  local: LocalScreenshot[],
  remote: RemoteScreenshot[],
  replace: boolean,
): ScreenshotPlan {
  const broken = remote.filter((shot) => BROKEN_STATES.has(shot.state));
  const usable = remote.filter((shot) => !BROKEN_STATES.has(shot.state));
  const unclaimed = [...usable];

  // Match by content, so a renamed file is not uploaded twice.
  const keptIds = local.map((shot) => {
    const index = unclaimed.findIndex((candidate) => candidate.checksum === shot.checksum);
    return index === -1 ? null : unclaimed.splice(index, 1)[0].id;
  });
  const base = { ...target, local, keptIds };

  if (unclaimed.length > 0 && !replace) {
    const names = unclaimed.map((shot) => shot.fileName).join(", ");
    return {
      ...base,
      upload: [],
      remove: [],
      reorder: false,
      skipped:
        `${unclaimed.length} screenshot(s) on App Store Connect are not in the folder (${names}). ` +
        "Re-run with --replace to delete them.",
    };
  }

  const wanted = keptIds.filter((id): id is string => id !== null);
  const current = usable.filter((shot) => wanted.includes(shot.id)).map((shot) => shot.id);

  return {
    ...base,
    upload: local.filter((_, index) => keptIds[index] === null),
    remove: [...broken, ...unclaimed],
    reorder: wanted.some((id, index) => id !== current[index]),
  };
}

export function hasChanges(plan: ScreenshotPlan): boolean {
  return !plan.skipped && (plan.upload.length > 0 || plan.remove.length > 0 || plan.reorder);
}

/**
 * Read the screenshot folder and the editable version, and work out what each
 * locale needs. Locales without a folder are never touched. Nothing is sent.
 */
export async function planScreenshotPush(
  app: AppConfig,
  settings: Credentials,
  {
    dir,
    locales,
    displayType,
    replace = false,
    rootDir = process.cwd(),
  }: { dir: string; locales?: string[]; displayType: string; replace?: boolean; rootDir?: string },
): Promise<{ client: AscClient; version: EditableVersion; plans: ScreenshotPlan[]; ignored: string[] }> {
  const { byLocale, ignored } = await readLocalScreenshots(dir);

  if (locales && locales.length > 0) {
    const missing = locales.filter((locale) => !byLocale.has(locale));
    if (missing.length > 0) {
      throw new Error(`No screenshot folder in ${dir} for: ${missing.join(", ")}`);
    }
    for (const locale of [...byLocale.keys()]) {
      if (!locales.includes(locale)) {
        byLocale.delete(locale);
      }
    }
  }

  const crowded = [...byLocale].filter(([, shots]) => shots.length > MAX_SCREENSHOTS);
  if (crowded.length > 0) {
    throw new Error(
      `App Store Connect takes at most ${MAX_SCREENSHOTS} screenshots per locale. Too many in: ` +
        crowded.map(([locale, shots]) => `${locale} (${shots.length})`).join(", "),
    );
  }

  const client = await createAscClient(resolveCredentials(app, settings), rootDir);
  const version = await findEditableVersion(client, app);
  const localizations = await client.list<{ locale: string }>(
    `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=200`,
  );
  const localizationIds = new Map(
    localizations.map((entry) => [normalizeLocale(entry.attributes.locale), entry.id]),
  );

  async function planFor([locale, local]: [string, LocalScreenshot[]]): Promise<ScreenshotPlan> {
    const blank = { locale, localizationId: "", setId: null, local, keptIds: [], upload: [], remove: [], reorder: false };
    const localizationId = localizationIds.get(locale);

    if (local.length === 0) {
      return { ...blank, skipped: "the folder has no .png or .jpg files." };
    }
    if (!localizationId) {
      return {
        ...blank,
        skipped: `version ${version.versionString} has no ${locale} localization yet. Publish its metadata first.`,
      };
    }

    const sets = await client.list<{ screenshotDisplayType: string }>(
      `/v1/appStoreVersionLocalizations/${localizationId}/appScreenshotSets`,
    );
    const set = sets.find((candidate) => candidate.attributes.screenshotDisplayType === displayType);
    const remote = set ? await listSetScreenshots(client, set.id) : [];

    return planLocale({ locale, localizationId, setId: set?.id ?? null }, local, remote, replace);
  }

  const targets = [...byLocale];
  const plans: ScreenshotPlan[] = [];
  for (let start = 0; start < targets.length; start += PLAN_BATCH) {
    plans.push(...(await Promise.all(targets.slice(start, start + PLAN_BATCH).map(planFor))));
  }

  return { client, version, plans, ignored };
}

export function describeScreenshotPlan(plan: ScreenshotPlan): string {
  if (plan.skipped) {
    return `! ${plan.locale}: skipped, ${plan.skipped}`;
  }
  if (!hasChanges(plan)) {
    return `= ${plan.locale}: up to date (${plan.local.length})`;
  }

  const parts = [
    ...plan.remove.map(
      (shot) => `- ${shot.fileName}${BROKEN_STATES.has(shot.state) ? " (unfinished upload)" : ""}`,
    ),
    ...plan.upload.map((shot) => `+ ${shot.fileName}`),
    ...(plan.reorder ? ["reorder"] : []),
  ];
  return `~ ${plan.locale}: ${parts.join(", ")}`;
}

// Reserve the screenshot, send the bytes where App Store Connect says, then
// commit with the checksum so Apple can verify what arrived.
async function uploadScreenshot(client: AscClient, setId: string, shot: LocalScreenshot): Promise<string> {
  const bytes = await readFile(shot.filePath);
  const reserved = await client.send<ScreenshotAttributes>("POST", "/v1/appScreenshots", {
    data: {
      type: "appScreenshots",
      attributes: { fileName: shot.fileName, fileSize: bytes.length },
      relationships: { appScreenshotSet: { data: { type: "appScreenshotSets", id: setId } } },
    },
  });

  for (const operation of reserved.attributes.uploadOperations ?? []) {
    const response = await fetch(operation.url, {
      method: operation.method,
      headers: Object.fromEntries((operation.requestHeaders ?? []).map(({ name, value }) => [name, value])),
      body: new Blob([bytes.subarray(operation.offset, operation.offset + operation.length)]),
    });
    if (!response.ok) {
      throw new Error(`upload of ${shot.fileName} failed with HTTP ${response.status}`);
    }
  }

  await client.send("PATCH", `/v1/appScreenshots/${reserved.id}`, {
    data: {
      type: "appScreenshots",
      id: reserved.id,
      attributes: { uploaded: true, sourceFileChecksum: createHash("md5").update(bytes).digest("hex") },
    },
  });

  return reserved.id;
}

/** Make one locale match its folder. Returns the set and the new screenshot ids. */
export async function applyScreenshotPlan(
  client: AscClient,
  plan: ScreenshotPlan,
  displayType: string,
  log: (line: string) => void = () => {},
): Promise<{ setId: string; uploadedIds: string[] }> {
  // Deletes go first so the set never holds more than the limit.
  for (const shot of plan.remove) {
    await client.call("DELETE", `/v1/appScreenshots/${shot.id}`);
    log(`${plan.locale}: deleted ${shot.fileName}`);
  }

  let setId = plan.setId;
  if (!setId) {
    const created = await client.send("POST", "/v1/appScreenshotSets", {
      data: {
        type: "appScreenshotSets",
        attributes: { screenshotDisplayType: displayType },
        relationships: {
          appStoreVersionLocalization: {
            data: { type: "appStoreVersionLocalizations", id: plan.localizationId },
          },
        },
      },
    });
    setId = created.id;
  }

  const ids = [...plan.keptIds];
  const uploadedIds: string[] = [];
  for (const [index, shot] of plan.local.entries()) {
    if (ids[index] === null) {
      const id = await uploadScreenshot(client, setId, shot);
      ids[index] = id;
      uploadedIds.push(id);
      log(`${plan.locale}: uploaded ${shot.fileName}`);
    }
  }

  if (uploadedIds.length > 0 || plan.reorder) {
    await client.call("PATCH", `/v1/appScreenshotSets/${setId}/relationships/appScreenshots`, {
      data: ids.map((id) => ({ type: "appScreenshots", id })),
    });
  }

  return { setId, uploadedIds };
}

// Apple checks every image after the upload (size, format). Poll until each
// new screenshot is accepted or refused; return what went wrong, if anything.
async function waitForProcessing(
  client: AscClient,
  setId: string,
  ids: string[],
  { pollMs, timeoutMs }: { pollMs: number; timeoutMs: number },
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const shots = await client.list<ScreenshotAttributes>(`/v1/appScreenshotSets/${setId}/appScreenshots`);
    const mine = shots.filter((shot) => ids.includes(shot.id));
    const failed = mine.filter((shot) => shot.attributes.assetDeliveryState?.state === "FAILED");
    const pending = ids.length - failed.length -
      mine.filter((shot) => shot.attributes.assetDeliveryState?.state === "COMPLETE").length;

    if (pending === 0 || Date.now() >= deadline) {
      const problems = failed.map((shot) => {
        const reasons = (shot.attributes.assetDeliveryState?.errors ?? [])
          .map((error) => error.description || error.code)
          .filter(Boolean);
        return `${shot.attributes.fileName} was refused by Apple: ${reasons.join("; ") || "no reason given"}`;
      });
      if (pending > 0) {
        problems.push(`${pending} screenshot(s) still processing, check App Store Connect later`);
      }
      return problems;
    }

    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Apply every plan that has changes, continuing past failures, then wait for
 * Apple to process the new images. Returns the locales that went wrong.
 */
export async function applyScreenshotPlans(
  client: AscClient,
  plans: ScreenshotPlan[],
  displayType: string,
  {
    log = () => {},
    pollMs = 3000,
    timeoutMs = 120_000,
  }: { log?: (line: string) => void; pollMs?: number; timeoutMs?: number } = {},
): Promise<Array<{ locale: string; error: string }>> {
  const failed: Array<{ locale: string; error: string }> = [];
  const processing: Array<{ locale: string; setId: string; uploadedIds: string[] }> = [];

  for (const plan of plans.filter(hasChanges)) {
    try {
      const { setId, uploadedIds } = await applyScreenshotPlan(client, plan, displayType, log);
      if (uploadedIds.length > 0) {
        processing.push({ locale: plan.locale, setId, uploadedIds });
      }
    } catch (error) {
      failed.push({ locale: plan.locale, error: toMessage(error) });
    }
  }

  for (const { locale, setId, uploadedIds } of processing) {
    try {
      const problems = await waitForProcessing(client, setId, uploadedIds, { pollMs, timeoutMs });
      if (problems.length > 0) {
        failed.push({ locale, error: problems.join("; ") });
      }
    } catch (error) {
      failed.push({ locale, error: toMessage(error) });
    }
  }

  return failed;
}
