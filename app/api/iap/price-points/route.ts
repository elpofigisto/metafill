import { NextResponse } from "next/server";

import { findApp } from "../../../../lib/app-registry";
import { toMessage } from "../../../../lib/errors";
import { fetchIapPricePoints } from "../../../../lib/in-app-purchases";

export const dynamic = "force-dynamic";

// Read-only: the prices App Store Connect offers for one product in one country.
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const { app, settings } = await findApp(params.get("app") || "");
    const territory = (params.get("territory") || "").toUpperCase();
    const points = await fetchIapPricePoints(app, settings, params.get("ascId") || "", territory);
    return NextResponse.json({ territory, points });
  } catch (error) {
    return NextResponse.json({ error: toMessage(error) }, { status: 400 });
  }
}
