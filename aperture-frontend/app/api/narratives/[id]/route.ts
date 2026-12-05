import { NextRequest, NextResponse } from "next/server";
import { getNarrativeClusterDetail } from "@/lib/narratives-service";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const range = request.nextUrl.searchParams.get("range") || "all";
    const cluster = await getNarrativeClusterDetail(id, range);
    if (!cluster) {
      return NextResponse.json(
        { source: "postgres", error: "Narrative cluster not found", cluster: null },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        source: "postgres",
        cluster,
      },
      {
        headers: {
          "Cache-Control": "public, max-age=30, s-maxage=90, stale-while-revalidate=180",
        },
      }
    );
  } catch (err) {
    console.error("[/api/narratives/[id]] Failed to load cluster detail:", err);
    return NextResponse.json(
      {
        source: "error",
        error: err instanceof Error ? err.message : "Failed to load narrative cluster detail",
        cluster: null,
      },
      { status: 500 }
    );
  }
}
