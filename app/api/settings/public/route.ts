import { NextResponse } from "next/server";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { getPublicSettingsPayload } from "@/lib/settings/public-settings";

/**
 * GET /api/settings/public
 * The non-sensitive settings every screen needs (name, logo, languages,
 * colours). Anyone can read it: the sign-in page draws from it too.
 */
export async function GET() {
  try {
    return NextResponse.json(await getPublicSettingsPayload(), {
      // Server-side this is already cached (tagged `settings`, busted on every
      // save). Letting a browser hold its own copy on top of that is what
      // keeps a renamed business or a swapped logo showing the old value.
      headers: { "Cache-Control": API_CACHE_CONTROL },
    });
  } catch (error) {
    console.error("Failed to get public settings:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load settings" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
