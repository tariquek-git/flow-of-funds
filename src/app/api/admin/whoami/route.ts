import { NextResponse } from "next/server";
import { adminApiGuard } from "@/lib/admin";

export const runtime = "nodejs";

/**
 * Tiny admin check for the studio's debug view (?debug=1). 200 {admin:true}
 * with a valid admin cookie, the shared 401/429 guard otherwise. The studio
 * only calls it when ?debug=1 is in the URL, so ordinary visits never hit it.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const denied = await adminApiGuard(req);
  if (denied) return denied;
  return NextResponse.json({ admin: true }, { headers: { "Cache-Control": "no-store" } });
}
