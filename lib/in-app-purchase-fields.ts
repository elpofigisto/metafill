// Browser-safe constants and helpers for in-app purchase localizations and
// prices, shared by the server-side store (./in-app-purchases,
// ./in-app-purchase-prices) and the editor UI.

import type { IapPricing } from "./in-app-purchase-prices";

export const IAP_LIMITS = {
  name: 30,
  description: 45,
} as const;

export type IapField = keyof typeof IAP_LIMITS;

// Products the store no longer sells (e.g. retired tips) stay in the file for
// completeness but are hidden by default in the UI.
export const INACTIVE_IAP_STATES: ReadonlySet<string> = new Set([
  "DEVELOPER_REMOVED_FROM_SALE",
  "REMOVED_FROM_SALE",
]);

/**
 * Canonical form of a customer price, so "17.990", "17,99" and Apple's "17.99"
 * compare equal and "400.0" reads as "400". Anything that is not a plain
 * non-negative number comes back trimmed but otherwise as typed, for the
 * validation to report.
 */
export function normalizePrice(value: unknown): string {
  const text = String(value ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(text)) {
    return String(value ?? "").trim();
  }
  const canonical = String(Number(text));
  // Keep cents readable: 19.9 -> 19.90.
  return /\.\d$/.test(canonical) ? `${canonical}0` : canonical;
}

export function isValidPrice(value: string): boolean {
  return /^\d+(\.\d+)?$/.test(value);
}

/** Problems that block publishing the prices, as human-readable lines. */
export function validatePricing(productId: string, pricing: IapPricing): string[] {
  const problems: string[] = [];
  const entries = Object.entries(pricing.prices);

  for (const [territory, { price }] of entries) {
    if (!price) {
      problems.push(`${productId} ${territory}: price is empty.`);
    } else if (!isValidPrice(price)) {
      problems.push(`${productId} ${territory}: "${price}" is not a price.`);
    }
  }

  if (entries.length > 0 && !pricing.baseTerritory) {
    problems.push(`${productId}: choose the base country for the automatic prices.`);
  } else if (pricing.baseTerritory && !pricing.prices[pricing.baseTerritory]) {
    problems.push(`${productId}: the base country ${pricing.baseTerritory} needs a price.`);
  }

  return problems;
}
