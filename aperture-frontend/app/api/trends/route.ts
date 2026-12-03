import { NextRequest, NextResponse } from "next/server";
import { listLiveTrends } from "@/lib/trends-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const q = request.nextUrl.searchParams.get("q") || undefined;
    const trends = await listLiveTrends(q);
    return NextResponse.json({
      source: "postgres",
      count: trends.length,
      trends,
    });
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
