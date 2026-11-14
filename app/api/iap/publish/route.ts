import { NextResponse } from "next/server";

import { findApp } from "../../../../lib/app-registry";
import { normalizeLocaleList } from "../../../../lib/app-store-metadata";
import { toMessage } from "../../../../lib/errors";
import {
  applyIapChanges,
  applyIapPriceChanges,
  planIapPricePush,
  planIapPush,
  readIapDocument,
} from "../../../../lib/in-app-purchases";

export const dynamic = "force-dynamic";

// Without `confirmed` this is a dry run that returns the pending text changes
// and price changes side by side (a problem in one doesn't hide the other).
// With `confirmed`, `scope` picks what is applied: "text" (default) or
// "prices", never both at once. Both work from the saved file on disk.
export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as {
      appId?: unknown;
      confirmed?: unknown;
      locales?: unknown;
      scope?: unknown;
    };
    const { app, settings } = await findApp(String(payload.appId ?? ""));
    const locales =
      Array.isArray(payload.locales) && payload.locales.length > 0
        ? normalizeLocaleList(payload.locales)
        : undefined;
    const document = await readIapDocument(process.cwd(), app);

    if (!document) {
      throw new Error("Nothing to publish yet - fetch in-app purchases from App Store Connect first.");
    }

    if (!payload.confirmed) {
      const [text, prices] = await Promise.allSettled([
        planIapPush(app, settings, document, { locales }),
        planIapPricePush(app, settings, document),
      ]);
      return NextResponse.json({
        app,
        changes: text.status === "fulfilled" ? text.value.changes : [],
        textError: text.status === "rejected" ? toMessage(text.reason) : undefined,
        priceChanges: prices.status === "fulfilled" ? prices.value.changes : [],
        priceError: prices.status === "rejected" ? toMessage(prices.reason) : undefined,
        applied: 0,
      });
    }

    if (payload.scope === "prices") {
      const { client, changes } = await planIapPricePush(app, settings, document);
      const failed = (await applyIapPriceChanges(client, changes)).map(({ change, error }) => ({
        productId: change.productId,
        error,
      }));
      return NextResponse.json({
        app,
        priceChanges: changes,
        applied: changes.length - failed.length,
        ...(failed.length > 0 ? { failed } : {}),
      });
    }

    const { client, changes } = await planIapPush(app, settings, document, { locales });
    const failed = (await applyIapChanges(client, changes)).map(({ change, error }) => ({
      productId: change.productId,
      locale: change.locale,
      error,
    }));
    const applied = changes.length - failed.length;

    if (failed.length > 0) {
      return NextResponse.json({ app, changes, applied, failed });
    }

    return NextResponse.json({ app, changes, applied });
  } catch (error) {
    return NextResponse.json({ error: toMessage(error) }, { status: 400 });
  }
}
