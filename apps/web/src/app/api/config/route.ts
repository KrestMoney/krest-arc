import { NextResponse } from "next/server";
import { getServerKrestContext } from "@/lib/server-krest";

export const dynamic = "force-dynamic";

/**
 * Public, non-secret network configuration so the browser can talk to Arc RPC
 * directly and have the user's own wallet sign treasury transactions.
 */
export async function GET() {
  try {
    const { config } = getServerKrestContext();
    return NextResponse.json({ config });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
