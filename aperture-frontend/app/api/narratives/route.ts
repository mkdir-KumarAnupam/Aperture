import { NextRequest, NextResponse } from "next/server";
import { listNarrativeClusters } from "@/lib/narratives-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const q = params.get("q") || undefined;
    const rawStatus = params.get("status") || "all";
    const status =
      rawStatus === "established" || rawStatus === "provisional" ? rawStatus : "all";
    const sentiment = params.get("sentiment") || undefined;
    const stance = params.get("stance") || undefined;
    const rawAuth = params.get("authenticity") || "all";
    const authenticity =
      rawAuth === "organic" || rawAuth === "mixed" || rawAuth === "coordinated" ? rawAuth : "all";
    const rawSort = params.get("sort") || "cross-trend";
    const sort =
      rawSort === "most-active" ||
      rawSort === "most-narratives" ||
      rawSort === "highest-cohesion" ||
      rawSort === "most-recent" ||
      rawSort === "most-coordinated"
        ? rawSort
        : "cross-trend";
    const minTrends = Math.max(0, Number.parseInt(params.get("minTrends") || "0", 10) || 0);
    const range = params.get("range") || "all";
    const limit = Math.min(100, Math.max(1, Number.parseInt(params.get("limit") || "36", 10) || 36));
    const offset = Math.max(0, Number.parseInt(params.get("offset") || "0", 10) || 0);

    const result = await listNarrativeClusters({
      q,
      status,
      sentiment,
      stance,
      authenticity,
      minTrends,
      range,
      sort,
      limit,
      offset,
    });

    return NextResponse.json(
      {
        source: "postgres",
        ...result,
      },
      {
        headers: {
          "Cache-Control": "public, max-age=30, s-maxage=90, stale-while-revalidate=180",
        },
      }
    );
  } catch (err) {
    console.error("[/api/narratives] Failed to list narrative clusters:", err);
    return NextResponse.json(
      {
        source: "error",
        error: err instanceof Error ? err.message : "Failed to load narrative clusters",
        clusters: [],
      },
      { status: 500 }
    );
  }
}
