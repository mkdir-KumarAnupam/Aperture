import { NextRequest, NextResponse } from "next/server";
import { generateSystemHealthReport } from "@/lib/health-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const force = request.nextUrl.searchParams.get("force") === "1";
    const report = await generateSystemHealthReport(force);
    return NextResponse.json(report, {
      headers: {
        "Cache-Control": "private, max-age=15, stale-while-revalidate=30",
      },
    });
  } catch (err: any) {
    console.error("[/api/health] Failed to build system health report:", err);
    return NextResponse.json(
      {
        error: "Failed to gather system health report",
        message: String(err?.message || err),
      },
      { status: 500 }
    );
  }
}
