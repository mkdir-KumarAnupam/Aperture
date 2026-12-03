import { NextRequest, NextResponse } from "next/server";
import { getLiveTrendDetail } from "@/lib/trends-service";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const range = request.nextUrl.searchParams.get("range") || "30D";
    const region = request.nextUrl.searchParams.get("region") || "All India";

    const trend = await getLiveTrendDetail(id, range, region);
    if (!trend) {
      return NextResponse.json(
        { source: "postgres", error: "Trend not found", trend: null },
        { status: 404 }
      );
    }

    return NextResponse.json({
      source: "postgres",
      trend,
    });
  } catch (err) {
    console.error("[/api/trends/[id]] Failed to fetch trend detail:", err);
    return NextResponse.json(
      {
        source: "error",
        error: err instanceof Error ? err.message : "Failed to load trend detail",
        trend: null,
      },
      { status: 500 }
    );
  }
}
