/**
 * GET /api/uploads/[...path]
 * Serve uploaded files via the storage driver (local disk by default).
 */

import { type NextRequest, NextResponse } from "next/server";
import { serveStoredFile } from "@/lib/file/serve-file.server";

export async function GET(
    _request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> },
) {
    try {
        const { path: pathSegments } = await params;
        return await serveStoredFile(pathSegments.join("/"));
    } catch (_error) {
        return NextResponse.json({ error: "File not found" }, { status: 404 });
    }
}
