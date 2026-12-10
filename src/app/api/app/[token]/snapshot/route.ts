/**
 * GET /api/app/<link token>/snapshot
 * What the App page renders: name, description, cover, fields, exposed
 * parameters, outputs and progress steps. Never the frozen workflow.
 */

import { type NextRequest, NextResponse } from "next/server";
import { publicAppView, resolveAppLink } from "@/lib/app/apps.server";

export const runtime = "nodejs";

export async function GET(
    _request: NextRequest,
    context: { params: Promise<{ token: string }> },
) {
    const link = await resolveAppLink((await context.params).token);
    if ("response" in link) return link.response;
    return NextResponse.json(publicAppView(link.app), {
        headers: { "Cache-Control": "no-store" },
    });
}
