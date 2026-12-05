import { NextRequest, NextResponse } from "next/server";
import {
  getSettingsSnapshot,
  isLocalSettingsAllowed,
  saveSettingsPatch,
} from "@/lib/settings-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!isLocalSettingsAllowed(req.headers)) {
    return NextResponse.json(
      {
        cloudProtected: true,
        error: "Runtime settings are locked on deployed/production hosts to keep credentials protected.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const payload = await getSettingsSnapshot();
    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load settings" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isLocalSettingsAllowed(req.headers)) {
    return NextResponse.json(
      {
        cloudProtected: true,
        error: "Runtime settings updates are locked on deployed/production hosts.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await req.json();
    const result = saveSettingsPatch({
      values: body?.values,
      secretUpdates: body?.secretUpdates,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Failed to save settings" },
        { status: 400 }
      );
    }

    const snapshot = await getSettingsSnapshot();
    return NextResponse.json(
      {
        ...result,
        snapshot,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Invalid request body" },
      { status: 500 }
    );
  }
}
