/**
 * POST /api/app/<link token>/upload  (multipart, field `file`)
 * A link holder's input file. Stored under `apps/<appId>/`, the only
 * uploaded files a run through this link may reference.
 */

import path from "node:path";
import { type NextRequest, NextResponse } from "next/server";
import { logger } from "tongflow";
import { appError, appUploadDir, resolveAppLink } from "@/lib/app/apps.server";
import { getStorage } from "@/lib/file/storage.server";

export const runtime = "nodejs";

/** Largest file a link holder may upload. */
const APP_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;

function tooLarge() {
    return appError(
        413,
        "APP_UPLOAD_TOO_LARGE",
        `Files over ${APP_UPLOAD_MAX_BYTES / 1024 / 1024} MB cannot be uploaded.`,
        { maxBytes: APP_UPLOAD_MAX_BYTES },
    );
}

export async function POST(
    request: NextRequest,
    context: { params: Promise<{ token: string }> },
) {
    const link = await resolveAppLink((await context.params).token);
    if ("response" in link) return link.response;

    // Reject oversize bodies before buffering them.
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > APP_UPLOAD_MAX_BYTES + 64 * 1024) return tooLarge();

    try {
        const formData = await request.formData();
        const file = formData.get("file");
        if (!(file instanceof File)) {
            return appError(400, "APP_INVALID_INPUT", "No file provided");
        }
        if (file.size > APP_UPLOAD_MAX_BYTES) return tooLarge();

        const ext = path
            .extname(file.name)
            .replace(/^\./, "")
            .replace(/[^a-zA-Z0-9]/g, "")
            .slice(0, 10);
        const fileKey = await getStorage().saveFile(
            Buffer.from(await file.arrayBuffer()),
            ext,
            undefined,
            { dir: appUploadDir(link.app.id) },
        );

        return NextResponse.json({
            fileKey,
            size: file.size,
            name: file.name,
        });
    } catch (error) {
        logger.error("[API /api/app/upload] Error:", error);
        return NextResponse.json(
            { error: "Failed to upload file" },
            { status: 500 },
        );
    }
}
