import type { IapPriceChange, IapPricePoint, IapPriceTable } from "../../lib/in-app-purchase-prices";
import type { IapChange, IapDocument } from "../../lib/in-app-purchases";
import type { AppConfig } from "../../lib/types";
import { requestJson } from "../metadata/metadataClient";

export interface IapResponse {
  app: AppConfig;
  apps: AppConfig[];
  document: IapDocument | null;
  filePath: string;
  problems: string[];
}

export interface IapPublishResponse {
  changes?: IapChange[];
  /** Why the text changes could not be planned (dry run only). */
  textError?: string;
  priceChanges?: IapPriceChange[];
  /** Why the price changes could not be planned (dry run only). */
  priceError?: string;
  applied: number;
  failed?: Array<{ productId: string; locale?: string; error: string }>;
}

export type IapPublishScope = "text" | "prices";

const json = (body: unknown): RequestInit => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export function loadIap(appId: string): Promise<IapResponse> {
  return requestJson<IapResponse>(`/api/iap?app=${encodeURIComponent(appId)}`, { cache: "no-store" });
}

export function saveIap(appId: string, document: IapDocument): Promise<IapResponse> {
  return requestJson<IapResponse>(`/api/iap?app=${encodeURIComponent(appId)}`, {
    method: "PUT",
    ...json({ document }),
  });
}

export function fetchIap(appId: string): Promise<{ document: IapDocument }> {
  return requestJson("/api/iap/fetch", { method: "POST", ...json({ appId }) });
}

/** Dry run (text and prices) unless `confirmed`; then applies only `scope`. Works from the saved file. */
export function publishIap(
  appId: string,
  confirmed: boolean,
  scope: IapPublishScope = "text",
): Promise<IapPublishResponse> {
  return requestJson<IapPublishResponse>("/api/iap/publish", {
    method: "POST",
    ...json({ appId, confirmed, scope }),
  });
}

/** Live from App Store Connect: every country's current price of one product. */
export function loadPriceTable(appId: string, ascId: string): Promise<{ table: IapPriceTable }> {
  const query = `app=${encodeURIComponent(appId)}&ascId=${encodeURIComponent(ascId)}`;
  return requestJson(`/api/iap/prices?${query}`, { cache: "no-store" });
}

/** Live from App Store Connect: the prices offered in one country. */
export function loadPricePoints(
  appId: string,
  ascId: string,
  territory: string,
): Promise<{ territory: string; points: IapPricePoint[] }> {
  const query = `app=${encodeURIComponent(appId)}&ascId=${encodeURIComponent(ascId)}&territory=${encodeURIComponent(territory)}`;
  return requestJson(`/api/iap/price-points?${query}`, { cache: "no-store" });
}
