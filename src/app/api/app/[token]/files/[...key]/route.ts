/**
 * GET /api/app/<link token>/files/<file key>
 * Files a link holder may see: the App's cover and prefilled inputs, their
 * own uploads through this link, and outputs of runs made through it.
 */

import { type NextRequest, NextResponse } from "next/server";
import { canReadAppFile, resolveAppLink } from "@/lib/app/apps.server";
import { serveStoredFile } from "@/lib/file/serve-file.server";

export const runtime = "nodejs";

function notFound() {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
}

export async function GET(
    _request: NextRequest,
    context: { params: Promise<{ token: string; key: string[] }> },
) {
    const { token, key } = await context.params;
    const link = await resolveAppLink(token);
    if ("response" in link) return link.response;

    const fileKey = key.join("/");
    if (!(await canReadAppFile(link.app, fileKey))) return notFound();
    try {
        return await serveStoredFile(fileKey, "private, max-age=3600");
    } catch {
        return notFound();
    }
}
