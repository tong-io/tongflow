/**
 * POST /api/app/<link token>/run
 * Body: `{ inputs?: { [fieldKey]: { texts?, fileKeys? } },
 *          params?: { [paramKey]: value } }`
 *
 * Runs the App's snapshot with these values (the workflow itself is never
 * saved or touched) and returns `{ taskId }`; follow it on `…/wait`.
 * Every accepted run counts against the link's run limit, whether it then
 * succeeds or fails. Refusals that are the author's problem (plugin gone,
 * key unset) or a busy server do not count.
 */

import { nanoid } from "nanoid";
import { type NextRequest, NextResponse } from "next/server";
import { logger } from "tongflow";
import { getDb, tasks } from "@/db";
import { materializeAppRun } from "@/lib/app/app-snapshot";
import { getAppStore } from "@/lib/app/app-store.server";
import {
    appError,
    appNotReady,
    isAppUploadKey,
    parseSnapshot,
    resolveAppLink,
} from "@/lib/app/apps.server";
import { checkConcurrentTaskLimit } from "@/lib/task/concurrency.server";

export const runtime = "nodejs";

export async function POST(
    request: NextRequest,
    context: { params: Promise<{ token: string }> },
) {
    const link = await resolveAppLink((await context.params).token);
    if ("response" in link) return link.response;
    const { app } = link;

    let body: { inputs?: unknown; params?: unknown };
    try {
        body = (await request.json()) as typeof body;
    } catch {
        return appError(400, "APP_INVALID_INPUT", "Invalid JSON body");
    }
    const isRecord = (v: unknown): v is Record<string, unknown> =>
        v === undefined ||
        (v !== null && typeof v === "object" && !Array.isArray(v));
    if (!body || !isRecord(body.inputs) || !isRecord(body.params)) {
        return appError(400, "APP_INVALID_INPUT", "Invalid run request");
    }

    try {
        const snapshot = parseSnapshot(app);
        const run = materializeAppRun(
            snapshot,
            {
                inputs: body.inputs as Record<string, unknown> | undefined,
                params: body.params as Record<string, unknown> | undefined,
            },
            (key) => isAppUploadKey(app, key),
        );
        if (!run.ok) {
            return appError(400, "APP_INVALID_INPUT", "Invalid run request", {
                reason: run.error,
            });
        }

        const store = getAppStore();
        const notReady = await appNotReady(snapshot);
        if (notReady) {
            logger.warn(
                `[API /api/app/run] app=${app.id} not ready: ${notReady.message}`,
            );
            // Run as the viewer, it is their own setup to fix (e.g. a key
            // missing from their settings): say what. Run as the author, the
            // link holder can only tell the author.
            return store.runsAs === "viewer"
                ? appError(409, "APP_NOT_READY", notReady.message, {
                      reason: notReady,
                  })
                : appError(
                      409,
                      "APP_NOT_READY",
                      "This App cannot run right now. Contact the person who shared it.",
                  );
        }

        const concurrency = await checkConcurrentTaskLimit();
        if (!concurrency.allowed) {
            return appError(
                429,
                "CONCURRENT_TASK_LIMIT_EXCEEDED",
                "The server is busy. Try again in a moment.",
            );
        }

        // Take one run from the link's allowance atomically, so concurrent
        // clicks never overshoot the limit.
        const taken = await store.takeRun(app.id);
        if (taken === "offline") {
            return appError(410, "APP_OFFLINE", "This App is offline.");
        }
        if (taken === "limit") {
            return appError(
                403,
                "APP_RUN_LIMIT_REACHED",
                "This link has reached its run limit.",
            );
        }

        const db = await getDb();
        const taskId = nanoid();
        await db.insert(tasks).values({
            id: taskId,
            nodeId: "workflow",
            feature: "workflow",
            prompt: JSON.stringify({ appId: app.id, appName: app.name }),
            status: "pending",
            progress: 0,
            appId: app.id,
            executable: JSON.stringify(run.workflow),
        });

        return NextResponse.json(
            { taskId },
            { headers: { "Cache-Control": "no-store" } },
        );
    } catch (error) {
        logger.error("[API /api/app/run] Error:", error);
        return NextResponse.json(
            { error: "Failed to start the run" },
            { status: 500 },
        );
    }
}
