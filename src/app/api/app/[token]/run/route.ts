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

import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { type NextRequest, NextResponse } from "next/server";
import { logger } from "tongflow";
import { apps, getDb, tasks } from "@/db";
import { materializeAppRun } from "@/lib/app/app-snapshot";
import {
    appError,
    appNotReadyReason,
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

        const notReady = await appNotReadyReason(snapshot);
        if (notReady) {
            logger.warn(
                `[API /api/app/run] app=${app.id} not ready: ${notReady}`,
            );
            return appError(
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
        const db = await getDb();
        const counted = await db
            .update(apps)
            .set({ runCount: sql`${apps.runCount} + 1` })
            .where(
                and(
                    eq(apps.id, app.id),
                    eq(apps.status, "live"),
                    or(isNull(apps.maxRuns), lt(apps.runCount, apps.maxRuns)),
                ),
            )
            .returning({ id: apps.id });
        if (counted.length === 0) {
            const now = await db.query.apps.findFirst({
                where: eq(apps.id, app.id),
            });
            if (!now || now.status !== "live") {
                return appError(410, "APP_OFFLINE", "This App is offline.");
            }
            return appError(
                403,
                "APP_RUN_LIMIT_REACHED",
                "This link has reached its run limit.",
            );
        }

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
