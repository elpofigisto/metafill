// In-app purchase prices (consumables and non-consumables; subscriptions are
// priced differently and not covered).
//
// App Store Connect keeps one price schedule per product: a base country, the
// prices set by hand ("manual"; the base country is always one of them), and an
// automatic price for every other country, which Apple derives from the base
// price. in_app_purchases.json stores the base country and the manual prices in
// effect now (`pricing`). Publishing replaces the whole schedule with that set,
// so a country dropped from `prices` goes back to its automatic price. Future
// changes already scheduled in App Store Connect are read back at publish time
// and re-sent unchanged, never edited.

import { AscApiError, type AscClient } from "./asc-api";
import { normalizePrice, validatePricing } from "./in-app-purchase-fields";
import { isKnownTerritory, KNOWN_TERRITORY_COUNT, territoryName } from "./territories";

export interface IapPrice {
  /** Customer price in the country's currency, e.g. "17.99" or "2990". */
  price: string;
  /** Informational (ISO 4217); App Store Connect decides the currency per country. */
  currency: string;
}

export interface IapScheduledPrice extends IapPrice {
  territory: string;
  /** YYYY-MM-DD the price takes effect. */
  startDate: string;
}

export interface IapPricing {
  /** App Store territory code (USA, DEU, …) whose price the automatic prices follow. */
  baseTerritory: string;
  /** Prices set by hand and in effect now, by territory code. */
  prices: Record<string, IapPrice>;
  /** Future changes scheduled in App Store Connect (read-only here). */
  scheduled: IapScheduledPrice[];
}

/** One country of the live price table. */
export interface IapTerritoryPrice extends IapPrice {
  territory: string;
  /** What the developer receives, in the same currency. */
  proceeds: string;
  manual: boolean;
}

export interface IapPriceTable {
  baseTerritory: string;
  territories: IapTerritoryPrice[];
  scheduled: IapScheduledPrice[];
}

export interface IapPricePoint {
  price: string;
  proceeds: string;
}

export interface IapPriceRow {
  territory: string;
  currency: string;
  /** Current price; `manual` is false when it follows the base country. Null when there is none. */
  before: { price: string; manual: boolean } | null;
  /** New hand-set price, or null when the country goes back to its automatic price. */
  after: string | null;
  /** Proceeds at the new price. */
  proceeds?: string;
}

export interface IapPriceChange {
  ascId: string;
  productId: string;
  baseTerritory: { before: string; after: string };
  /** Only the countries whose hand-set price changes. */
  rows: IapPriceRow[];
  /** Countries that will follow the base price automatically. */
  automaticCount: number;
  /** The complete schedule to send: every manual price, current and scheduled. */
  manualPrices: Array<{ territory: string; pricePointId: string; startDate: string | null }>;
}

interface RemotePrice extends IapTerritoryPrice {
  pricePointId: string;
  startDate: string | null;
}

interface RemotePricing {
  baseTerritory: string;
  /** In effect now, one per territory; manual wins over automatic. */
  current: Map<string, RemotePrice>;
  /** Manual prices that start in the future. */
  scheduled: RemotePrice[];
}

interface PriceAttributes {
  startDate?: string | null;
  endDate?: string | null;
}

interface PricePointAttributes {
  customerPrice?: string;
  proceeds?: string;
}

const MAX_TERRITORIES_PER_LOOKUP = 10;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function sortedPrices(prices: Record<string, IapPrice>): Record<string, IapPrice> {
  return Object.fromEntries(Object.entries(prices).sort(([a], [b]) => a.localeCompare(b)));
}

/** Validate untrusted `pricing` (from disk or a request body); undefined stays undefined. */
export function normalizePricing(raw: unknown, productId: string): IapPricing | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }

  const source = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const territoryCode = (value: unknown, where: string): string => {
    const code = String(value ?? "").trim().toUpperCase();
    if (code && !isKnownTerritory(code)) {
      throw new Error(`In-app purchase "${productId}" ${where}: "${code}" is not an App Store country code (use USA, DEU, JPN, …).`);
    }
    return code;
  };
  const toPrice = (value: unknown): IapPrice => {
    // A bare string is accepted as shorthand for { price }.
    const entry = (value && typeof value === "object" ? value : { price: value }) as Record<string, unknown>;
    return {
      price: normalizePrice(entry.price),
      currency: String(entry.currency ?? "").trim().toUpperCase(),
    };
  };

  const prices: Record<string, IapPrice> = {};
  const rawPrices = (source.prices && typeof source.prices === "object" ? source.prices : {}) as Record<string, unknown>;
  for (const [rawTerritory, value] of Object.entries(rawPrices)) {
    prices[territoryCode(rawTerritory, "prices")] = toPrice(value);
  }

  const scheduled = (Array.isArray(source.scheduled) ? source.scheduled : []).map((value): IapScheduledPrice => {
    const entry = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    return {
      territory: territoryCode(entry.territory, "scheduled"),
      ...toPrice(entry),
      startDate: String(entry.startDate ?? "").trim(),
    };
  });

  return {
    baseTerritory: territoryCode(source.baseTerritory, "baseTerritory"),
    prices: sortedPrices(prices),
    scheduled,
  };
}

async function listPrices(
  client: AscClient,
  scheduleId: string,
  kind: "manualPrices" | "automaticPrices",
): Promise<Array<RemotePrice & { endDate: string | null }>> {
  const { data, included } = await client.listWithIncluded<PriceAttributes>(
    `/v1/inAppPurchasePriceSchedules/${scheduleId}/${kind}?include=inAppPurchasePricePoint,territory&limit=200`,
  );
  const points = new Map(
    included
      .filter((resource) => resource.type === "inAppPurchasePricePoints")
      .map((resource) => [resource.id, resource.attributes as PricePointAttributes]),
  );
  const currencies = new Map(
    included
      .filter((resource) => resource.type === "territories")
      .map((resource) => [resource.id, String((resource.attributes as { currency?: string }).currency ?? "")]),
  );

  return data.map((entry) => {
    const territory = entry.relationships?.territory?.data?.id ?? "";
    const pricePointId = entry.relationships?.inAppPurchasePricePoint?.data?.id ?? "";
    const point = points.get(pricePointId);
    return {
      territory,
      currency: currencies.get(territory) ?? "",
      price: normalizePrice(point?.customerPrice),
      proceeds: normalizePrice(point?.proceeds),
      manual: kind === "manualPrices",
      pricePointId,
      startDate: entry.attributes.startDate ?? null,
      endDate: entry.attributes.endDate ?? null,
    };
  });
}

/** The product's price schedule, or null when it has no price yet. */
async function fetchRemotePricing(
  client: AscClient,
  ascId: string,
  { automatic }: { automatic: boolean },
): Promise<RemotePricing | null> {
  let schedule;
  try {
    schedule = await client.get(`/v2/inAppPurchases/${ascId}/iapPriceSchedule?include=baseTerritory`);
  } catch (error) {
    if (error instanceof AscApiError && error.status === 404) {
      return null;
    }
    throw error;
  }

  const baseTerritory = schedule.data.relationships?.baseTerritory?.data?.id ?? "";
  const manual = await listPrices(client, schedule.data.id, "manualPrices");
  if (!baseTerritory && manual.length === 0) {
    return null;
  }
  const automaticPrices = automatic ? await listPrices(client, schedule.data.id, "automaticPrices") : [];
  const today = todayUtc();
  const current = new Map<string, RemotePrice>();
  const scheduled: RemotePrice[] = [];

  for (const { endDate, ...price } of [...manual, ...automaticPrices]) {
    if (endDate && endDate <= today) {
      continue;
    }
    if (price.startDate && price.startDate > today) {
      if (price.manual) {
        scheduled.push(price);
      }
      continue;
    }
    if (!current.has(price.territory)) {
      current.set(price.territory, price);
    }
  }

  scheduled.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)) || a.territory.localeCompare(b.territory));
  return { baseTerritory, current, scheduled };
}

function toScheduled(price: RemotePrice): IapScheduledPrice {
  return { territory: price.territory, price: price.price, currency: price.currency, startDate: price.startDate ?? "" };
}

/** The `pricing` block for in_app_purchases.json. A product without a price gets an empty one. */
export async function fetchPricing(client: AscClient, ascId: string): Promise<IapPricing> {
  const remote = await fetchRemotePricing(client, ascId, { automatic: false });
  const prices: Record<string, IapPrice> = {};

  for (const price of remote?.current.values() ?? []) {
    if (price.manual) {
      prices[price.territory] = { price: price.price, currency: price.currency };
    }
  }

  return {
    baseTerritory: remote?.baseTerritory ?? "",
    prices: sortedPrices(prices),
    scheduled: (remote?.scheduled ?? []).map(toScheduled),
  };
}

/** Every country's current price, manual or automatic, with proceeds. */
export async function fetchPriceTable(client: AscClient, ascId: string): Promise<IapPriceTable> {
  const remote = await fetchRemotePricing(client, ascId, { automatic: true });

  return {
    baseTerritory: remote?.baseTerritory ?? "",
    territories: [...(remote?.current.values() ?? [])]
      .map(({ territory, currency, price, proceeds, manual }) => ({ territory, currency, price, proceeds, manual }))
      .sort((a, b) => a.territory.localeCompare(b.territory)),
    scheduled: (remote?.scheduled ?? []).map(toScheduled),
  };
}

/** Every price App Store Connect offers in the given countries, cheapest first. */
async function fetchPricePoints(
  client: AscClient,
  ascId: string,
  territories: string[],
): Promise<Map<string, Array<IapPricePoint & { id: string }>>> {
  const byTerritory = new Map<string, Array<IapPricePoint & { id: string }>>();

  for (let index = 0; index < territories.length; index += MAX_TERRITORIES_PER_LOOKUP) {
    const chunk = territories.slice(index, index + MAX_TERRITORIES_PER_LOOKUP);
    const { data } = await client.listWithIncluded<PricePointAttributes>(
      `/v2/inAppPurchases/${ascId}/pricePoints?filter[territory]=${chunk.join(",")}&include=territory&limit=8000`,
    );

    for (const point of data) {
      const territory = point.relationships?.territory?.data?.id ?? "";
      const list = byTerritory.get(territory) ?? [];
      list.push({
        id: point.id,
        price: normalizePrice(point.attributes.customerPrice),
        proceeds: normalizePrice(point.attributes.proceeds),
      });
      byTerritory.set(territory, list);
    }
  }

  for (const list of byTerritory.values()) {
    list.sort((a, b) => Number(a.price) - Number(b.price));
  }
  return byTerritory;
}

export async function fetchTerritoryPricePoints(
  client: AscClient,
  ascId: string,
  territory: string,
): Promise<IapPricePoint[]> {
  const points = (await fetchPricePoints(client, ascId, [territory])).get(territory) ?? [];
  return points.map(({ price, proceeds }) => ({ price, proceeds }));
}

function nearestPrices(points: IapPricePoint[], wanted: string): string {
  const value = Number(wanted);
  const below = points.filter((point) => Number(point.price) < value).at(-1);
  const above = points.find((point) => Number(point.price) > value);
  const options = [below, above].filter(Boolean).map((point) => point!.price);
  return options.length > 0 ? ` Nearest: ${options.join(" or ")}.` : "";
}

/**
 * Compare the product's local `pricing` with App Store Connect. Returns null
 * when nothing differs (or the file has no prices for it). Throws, listing
 * every problem, when a price is invalid or not one App Store Connect offers.
 */
export async function planPriceChange(
  client: AscClient,
  product: { ascId: string; productId: string; pricing?: IapPricing },
): Promise<IapPriceChange | null> {
  const local = product.pricing;
  const localEntries = Object.entries(local?.prices ?? {});

  if (!local || localEntries.length === 0) {
    return null;
  }

  const problems = validatePricing(product.productId, local);
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  const remote = await fetchRemotePricing(client, product.ascId, { automatic: false });
  const remoteManual = new Map([...(remote?.current ?? [])].filter(([, price]) => price.manual));
  const unchanged =
    remote?.baseTerritory === local.baseTerritory &&
    remoteManual.size === localEntries.length &&
    localEntries.every(([territory, { price }]) => remoteManual.get(territory)?.price === price);

  if (unchanged) {
    return null;
  }

  // Current automatic prices, for the "before" of countries that become manual.
  const full = remote ? await fetchRemotePricing(client, product.ascId, { automatic: true }) : null;
  const toLookUp = localEntries
    .filter(([territory, { price }]) => remoteManual.get(territory)?.price !== price)
    .map(([territory]) => territory);
  const points = await fetchPricePoints(client, product.ascId, toLookUp);
  const errors: string[] = [];
  const manualPrices: IapPriceChange["manualPrices"] = [];
  const proceedsAfter = new Map<string, string>();

  for (const [territory, { price, currency }] of localEntries) {
    const existing = remoteManual.get(territory);
    if (existing && existing.price === price) {
      manualPrices.push({ territory, pricePointId: existing.pricePointId, startDate: null });
      continue;
    }

    const offered = points.get(territory) ?? [];
    const match = offered.find((point) => point.price === price);
    if (!match) {
      const shownCurrency = currency || full?.current.get(territory)?.currency || "";
      errors.push(
        `${product.productId} ${territory} (${territoryName(territory)}): ${price} ${shownCurrency} is not an App Store price.${nearestPrices(offered, price)}`,
      );
      continue;
    }
    manualPrices.push({ territory, pricePointId: match.id, startDate: null });
    proceedsAfter.set(territory, match.proceeds);
  }

  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }

  for (const price of remote?.scheduled ?? []) {
    manualPrices.push({ territory: price.territory, pricePointId: price.pricePointId, startDate: price.startDate });
  }

  const rows: IapPriceRow[] = [];
  for (const territory of new Set([...remoteManual.keys(), ...localEntries.map(([code]) => code)])) {
    const before = full?.current.get(territory) ?? remote?.current.get(territory);
    const after = local.prices[territory]?.price ?? null;
    if (before?.manual && before.price === after) {
      continue;
    }
    rows.push({
      territory,
      currency: local.prices[territory]?.currency || before?.currency || "",
      before: before ? { price: before.price, manual: before.manual } : null,
      after,
      proceeds: proceedsAfter.get(territory),
    });
  }
  rows.sort(
    (a, b) =>
      Number(b.territory === local.baseTerritory) - Number(a.territory === local.baseTerritory) ||
      a.territory.localeCompare(b.territory),
  );

  const allTerritories = full && full.current.size > 0 ? full.current.size : KNOWN_TERRITORY_COUNT;

  return {
    ascId: product.ascId,
    productId: product.productId,
    baseTerritory: { before: remote?.baseTerritory ?? "", after: local.baseTerritory },
    rows,
    automaticCount: Math.max(0, allTerritories - localEntries.length),
    manualPrices,
  };
}

/** Replace the product's price schedule with the planned one. */
export async function applyPriceChange(client: AscClient, change: IapPriceChange): Promise<void> {
  const included = change.manualPrices.map((price, index) => ({
    type: "inAppPurchasePrices",
    id: "${price" + index + "}",
    attributes: { startDate: price.startDate },
    relationships: {
      inAppPurchaseV2: { data: { type: "inAppPurchases", id: change.ascId } },
      inAppPurchasePricePoint: { data: { type: "inAppPurchasePricePoints", id: price.pricePointId } },
    },
  }));

  await client.send("POST", "/v1/inAppPurchasePriceSchedules", {
    data: {
      type: "inAppPurchasePriceSchedules",
      relationships: {
        inAppPurchase: { data: { type: "inAppPurchases", id: change.ascId } },
        baseTerritory: { data: { type: "territories", id: change.baseTerritory.after } },
        manualPrices: { data: included.map(({ type, id }) => ({ type, id })) },
      },
    },
    included,
  });
}

function formatPrice(price: { price: string; manual: boolean } | null, currency: string): string {
  if (!price) {
    return "no price";
  }
  return `${price.price} ${currency}${price.manual ? "" : " (automatic)"}`;
}

/** CLI lines: a header per product, then one line per changed country. */
export function describePriceChange(change: IapPriceChange): string[] {
  const base =
    change.baseTerritory.before === change.baseTerritory.after
      ? `base ${change.baseTerritory.after}`
      : `base ${change.baseTerritory.before || "none"} -> ${change.baseTerritory.after}`;
  const lines = [`$ ${change.productId}: ${base}, ${change.automaticCount} countries follow it automatically`];

  for (const row of change.rows) {
    const after = row.after === null ? "automatic" : `${row.after} ${row.currency}`;
    const proceeds = row.proceeds ? ` (proceeds ${row.proceeds})` : "";
    lines.push(`    ${row.territory} ${territoryName(row.territory)}: ${formatPrice(row.before, row.currency)} -> ${after}${proceeds}`);
  }

  return lines;
}
