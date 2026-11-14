import { NextResponse } from "next/server";

import { findApp } from "../../../../lib/app-registry";
import { toMessage } from "../../../../lib/errors";
import { fetchIapPriceTable } from "../../../../lib/in-app-purchases";

export const dynamic = "force-dynamic";

// Read-only and live: every country's current price of one product, straight
// from App Store Connect (nothing is written to the file).
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const { app, settings } = await findApp(params.get("app") || "");
    const table = await fetchIapPriceTable(app, settings, params.get("ascId") || "");
    return NextResponse.json({ table });
  } catch (error) {
    return NextResponse.json({ error: toMessage(error) }, { status: 400 });
  }
}
