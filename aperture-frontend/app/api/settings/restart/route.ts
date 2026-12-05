import { NextRequest, NextResponse } from "next/server";
import { isLocalSettingsAllowed, restartSupervisedPipelineServices } from "@/lib/settings-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!isLocalSettingsAllowed(req.headers)) {
    return NextResponse.json(
      {
        cloudProtected: true,
        error: "Service reload is disabled on deployed/production hosts.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const result = restartSupervisedPipelineServices();
    return NextResponse.json(result, {
      status: result.ok ? 200 : 409,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to restart services" },
      { status: 500 }
    );
  }
}
