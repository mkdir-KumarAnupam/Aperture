import { NextRequest, NextResponse } from "next/server";
import { listLiveTrendKeys, listLiveTrends } from "@/lib/trends-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const q = params.get("q") || undefined;
    const fields = (params.get("fields") || "").toLowerCase();
    const keysOnly = params.get("keysOnly") === "1" || params.get("keysOnly") === "true" || fields === "keys";
    const rawLimit = params.get("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : NaN;
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(200, parsedLimit) : undefined;

    const cacheHeaders = {
      "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
    };

    if (keysOnly) {
      const trends = await listLiveTrendKeys(limit ?? 100);
      return NextResponse.json(
        {
          source: "postgres",
          mode: "keys",
          count: trends.length,
          trends,
        },
        { headers: cacheHeaders }
      );
    }

    const trends = await listLiveTrends(q, limit);
    return NextResponse.json(
      {
        source: "postgres",
        mode: fields === "summary" ? "summary" : "full",
        count: trends.length,
        trends,
      },
      { headers: cacheHeaders }
    );
  } catch (err) {
    console.error("[/api/trends] Failed to fetch live trends:", err);
    return NextResponse.json(
      {
        source: "error",
        error: err instanceof Error ? err.message : "Failed to load trends",
        trends: [],
      },
      { status: 500 }
    );
  }
}
