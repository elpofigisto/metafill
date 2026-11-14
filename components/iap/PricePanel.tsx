"use client";

import { useEffect, useMemo, useState } from "react";

import { toMessage } from "../../lib/errors";
import { normalizePrice } from "../../lib/in-app-purchase-fields";
import type { IapPricePoint, IapPriceTable, IapPricing } from "../../lib/in-app-purchase-prices";
import { KNOWN_TERRITORY_COUNT, territoryName } from "../../lib/territories";
import { loadPricePoints, loadPriceTable } from "./iapClient";

type PointsState = IapPricePoint[] | "loading" | "error";

function nearest(points: IapPricePoint[], wanted: string): string {
  const value = Number(wanted);
  const below = points.filter((point) => Number(point.price) < value).at(-1);
  const above = points.find((point) => Number(point.price) > value);
  return [below, above]
    .filter(Boolean)
    .map((point) => point!.price)
    .join(" or ");
}

/**
 * One product's prices: the hand-set ones from in_app_purchases.json, editable,
 * next to every country's live price and proceeds from App Store Connect
 * (loaded when the panel opens; "Show all countries" lists them). Typing a
 * price into a country makes it hand-set; "Make automatic" hands it back to
 * Apple's automatic price, which follows the base country.
 */
export default function PricePanel({
  appId,
  ascId,
  pricing,
  disabled,
  onChange,
}: {
  appId: string;
  ascId: string;
  pricing: IapPricing | undefined;
  disabled: boolean;
  onChange: (pricing: IapPricing) => void;
}) {
  const [table, setTable] = useState<IapPriceTable | null>(null);
  const [tableBusy, setTableBusy] = useState(Boolean(pricing));
  const [tableError, setTableError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const [points, setPoints] = useState<Record<string, PointsState>>({});

  const hasPricing = Boolean(pricing);
  useEffect(() => {
    if (!hasPricing) {
      return;
    }
    let cancelled = false;
    loadPriceTable(appId, ascId)
      .then((payload) => !cancelled && setTable(payload.table))
      .catch((error) => !cancelled && setTableError(toMessage(error)))
      .finally(() => !cancelled && setTableBusy(false));
    return () => {
      cancelled = true;
    };
  }, [appId, ascId, hasPricing]);

  const live = useMemo(() => new Map((table?.territories ?? []).map((row) => [row.territory, row])), [table]);
  const prices = useMemo(() => pricing?.prices ?? {}, [pricing]);
  const base = pricing?.baseTerritory ?? "";

  const codes = useMemo(() => {
    const all = new Set(Object.keys(prices));
    if (showAll) {
      for (const code of live.keys()) {
        all.add(code);
      }
    }
    const needle = query.trim().toLowerCase();
    // Base first, then by name. Hand-set countries aren't grouped so a row
    // doesn't jump away while you type a price into it.
    return [...all]
      .filter(
        (code) =>
          !showAll || !needle || code.toLowerCase().includes(needle) || territoryName(code).toLowerCase().includes(needle),
      )
      .sort((a, b) => Number(b === base) - Number(a === base) || territoryName(a).localeCompare(territoryName(b)));
  }, [prices, live, showAll, query, base]);

  if (!pricing) {
    return (
      <div className="iap-prices">
        <p className="iap-price-summary">Prices aren&apos;t in this file yet. Fetch from App Store Connect to load them.</p>
      </div>
    );
  }

  const current = pricing;
  const manualCount = Object.keys(prices).length;
  const basePrice = prices[base];

  function update(next: Partial<IapPricing>) {
    onChange({ ...current, ...next });
  }

  function setPrice(code: string, value: string) {
    const nextPrices = { ...prices };
    // Emptying a country you can still see in the full list hands it back to
    // its automatic price; elsewhere the row stays (flagged) so it doesn't
    // vanish mid-edit.
    if (!value.trim() && code !== base && showAll && live.has(code)) {
      delete nextPrices[code];
    } else {
      nextPrices[code] = { price: value, currency: prices[code]?.currency || live.get(code)?.currency || "" };
    }
    update({ prices: nextPrices });
  }

  function makeAutomatic(code: string) {
    const nextPrices = { ...prices };
    delete nextPrices[code];
    update({ prices: nextPrices });
  }

  function ensurePoints(code: string) {
    if (points[code] && points[code] !== "error") {
      return;
    }
    setPoints((state) => ({ ...state, [code]: "loading" }));
    loadPricePoints(appId, ascId, code)
      .then((payload) => setPoints((state) => ({ ...state, [code]: payload.points })))
      .catch(() => setPoints((state) => ({ ...state, [code]: "error" })));
  }


  return (
    <div className="iap-prices">
      <div className="iap-prices-header">
        <h3>Price</h3>
        <p className="iap-price-summary">
          {basePrice ? (
            <>
              <strong>
                {basePrice.price || "?"} {basePrice.currency}
              </strong>{" "}
              in {territoryName(base)} (base).{" "}
              {manualCount > 1 ? `${manualCount - 1} more ${manualCount === 2 ? "country is" : "countries are"} priced by hand; ` : ""}
              the other {Math.max(0, KNOWN_TERRITORY_COUNT - manualCount)} follow the base price automatically.
            </>
          ) : manualCount === 0 ? (
            "No price set in App Store Connect yet. Show all countries, type a price and pick the base country."
          ) : (
            "Pick the base country: its price drives the automatic prices everywhere else."
          )}
        </p>
      </div>

      {current.scheduled.length > 0 ? (
        <p className="iap-price-note">
          Scheduled in App Store Connect (kept as is):{" "}
          {current.scheduled
            .map((entry) => `${territoryName(entry.territory)} ${entry.price} ${entry.currency} from ${entry.startDate}`)
            .join("; ")}
        </p>
      ) : null}

      {tableError ? <div className="notice error">Live prices: {tableError}</div> : null}

      <div className="iap-price-tools">
        <button
          className="text-button"
          disabled={!table}
          type="button"
          onClick={() => setShowAll((value) => !value)}
        >
          {showAll
            ? "Show hand-set prices only"
            : tableBusy
              ? "Loading live prices…"
              : `Show all ${table?.territories.length || KNOWN_TERRITORY_COUNT} countries`}
        </button>
        {showAll ? (
          <input
            aria-label="Find a country"
            className="iap-price-search"
            placeholder="Find a country"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        ) : null}
        <span className="iap-price-hint">Prices are in each country&apos;s currency; click a price to pick one Apple offers.</span>
      </div>
      {codes.length > 0 ? (
        <div className="iap-price-table">
          <div className="iap-price-row iap-head">
            <span>Country</span>
            <span>Price</span>
            <span>Currency</span>
            <span>You get</span>
            <span />
          </div>
          {codes.map((code) => {
            const local = prices[code];
            const row = live.get(code);
            const value = local ? normalizePrice(local.price) : "";
            const offered = points[code];
            const known = Array.isArray(offered) ? offered.find((point) => point.price === value) : undefined;
            const invalid = Boolean(local && Array.isArray(offered) && value && !known);
            const proceeds = !local
              ? row?.proceeds
              : known?.proceeds ?? (row?.manual && row.price === value ? row.proceeds : undefined);

            return (
              <div className={local ? "iap-price-row manual" : "iap-price-row"} key={code}>
                <span className="iap-locale">
                  {territoryName(code)}
                  <code>{code}</code>
                </span>
                <span className="iap-price-cell">
                  <input
                    aria-label={`${code} price`}
                    className={invalid || (local && !value) ? "invalid" : undefined}
                    disabled={disabled}
                    inputMode="decimal"
                    list={Array.isArray(offered) ? `price-points-${ascId}-${code}` : undefined}
                    placeholder={!local && row ? row.price : ""}
                    title={
                      invalid && Array.isArray(offered)
                        ? `Not an App Store price. Nearest: ${nearest(offered, value)}`
                        : undefined
                    }
                    value={local?.price ?? ""}
                    onChange={(event) => setPrice(code, event.target.value)}
                    onFocus={() => ensurePoints(code)}
                  />
                  {Array.isArray(offered) ? (
                    <datalist id={`price-points-${ascId}-${code}`}>
                      {offered.map((point) => (
                        <option key={point.price} value={point.price} />
                      ))}
                    </datalist>
                  ) : null}
                </span>
                <span className="iap-currency">{local?.currency || row?.currency || ""}</span>
                <span className="iap-proceeds">{proceeds || "—"}</span>
                <span className="iap-price-status">
                  {local ? (
                    <>
                      <label className="iap-base">
                        <input
                          checked={code === base}
                          disabled={disabled}
                          name={`base-${ascId}`}
                          type="radio"
                          onChange={() => update({ baseTerritory: code })}
                        />
                        Base
                      </label>
                      {code !== base ? (
                        <button className="text-button" disabled={disabled} type="button" onClick={() => makeAutomatic(code)}>
                          Make automatic
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <span className="iap-auto">automatic</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}

    </div>
  );
}
