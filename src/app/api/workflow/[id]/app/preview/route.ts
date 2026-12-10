/**
 * The author's preview of a workflow's App (behind the self-host gate).
 *
 * - POST → `{ taskId }`. Body: `{ exposedParams?, inputs?, params? }`. Runs
 *          the workflow as last saved, frozen the way publishing would with
 *          these exposed parameters, and with the preview form's values baked
 *          in exactly like a link holder's run. Nothing is published and no
 *          link's run count changes; the author's own keys pay.
 * - GET  → `?taskId=…`: that preview run's progress (SSE, same frames as
 *          `/api/task/wait`).
 *
 * Save the workflow before previewing it.
 */

import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { type NextRequest, NextResponse } from "next/server";
import { logger } from "tongflow";
import { getDb, tasks, workflows } from "@/db";
import { type AppParamRef, materializeAppRun } from "@/lib/app/app-snapshot";
import {
    appError,
    appNotReadyReason,
    snapshotFromFlow,
} from "@/lib/app/apps.server";
import { checkConcurrentTaskLimit } from "@/lib/task/concurrency.server";
import { streamTask } from "@/lib/task/task-stream.server";

export const runtime = "nodejs";

type Params = Promise<{ id: string }>;

const NO_STORE = { "Cache-Control": "no-store" };

async function loadWorkflow(id: string) {
    const workflowId = Number.parseInt(id, 10);
    if (Number.isNaN(workflowId)) return null;
    const db = await getDb();
    const workflow = await db.query.workflows.findFirst({
        where: and(eq(workflows.id, workflowId), eq(workflows.deleted, false)),
    });
    return workflow ?? null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}

function readExposedParams(raw: unknown): AppParamRef[] | null {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return null;
    const refs: AppParamRef[] = [];
    for (const r of raw) {
        if (
            !isRecord(r) ||
            typeof r.nodeId !== "string" ||
            typeof r.field !== "string"
        ) {
            return null;
        }
        refs.push({ nodeId: r.nodeId, field: r.field });
    }
    return refs;
}

export async function POST(request: NextRequest, context: { params: Params }) {
    const workflow = await loadWorkflow((await context.params).id);
    if (!workflow) {
        return NextResponse.json(
            { error: "Workflow not found" },
            { status: 404, headers: NO_STORE },
        );
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return appError(400, "APP_INVALID_INPUT", "Invalid JSON body");
    }
    if (!isRecord(body)) {
        return appError(400, "APP_INVALID_INPUT", "Invalid preview request");
    }
    const exposedParams = readExposedParams(body.exposedParams);
    const inputs = body.inputs ?? {};
    const params = body.params ?? {};
    if (!exposedParams || !isRecord(inputs) || !isRecord(params)) {
        return appError(400, "APP_INVALID_INPUT", "Invalid preview request");
    }

    try {
        const built = snapshotFromFlow({
            flow: workflow.flow,
            name: workflow.name,
            description: workflow.description ?? undefined,
            exposedParams,
        });
        if (!built.ok) {
            return NextResponse.json(
                {
                    error: "This workflow cannot run as an App",
                    code: "APP_PUBLISH_FAILED",
                    reason: built.error,
                },
                { status: 400, headers: NO_STORE },
            );
        }

        // The author may use any file they can already read; only paths
        // that climb out of the uploads root are refused.
        const run = materializeAppRun(
            built.snapshot,
            { inputs, params },
            (key) => !key.replace(/\\/g, "/").split("/").includes(".."),
        );
        if (!run.ok) {
            return appError(400, "APP_INVALID_INPUT", "Invalid run request", {
                reason: run.error,
            });
        }

        const notReady = await appNotReadyReason(built.snapshot);
        if (notReady) {
            return appError(409, "APP_NOT_READY", notReady);
        }

        const concurrency = await checkConcurrentTaskLimit();
        if (!concurrency.allowed) {
            return appError(
                429,
                "CONCURRENT_TASK_LIMIT_EXCEEDED",
                "Too many runs at once. Try again in a moment.",
            );
        }

        const taskId = nanoid();
        const db = await getDb();
        await db.insert(tasks).values({
            id: taskId,
            workflowId: workflow.id,
            nodeId: "workflow",
            feature: "workflow",
            prompt: JSON.stringify({ appPreview: true }),
            status: "pending",
            progress: 0,
            executable: JSON.stringify(run.workflow),
        });
        return NextResponse.json({ taskId }, { headers: NO_STORE });
    } catch (error) {
        logger.error("[API /api/workflow/[id]/app/preview] Error:", error);
        return NextResponse.json(
            { error: "Failed to start the preview" },
            { status: 500, headers: NO_STORE },
        );
    }
}

export async function GET(request: NextRequest, context: { params: Params }) {
    const workflowId = Number.parseInt((await context.params).id, 10);
    const taskId = request.nextUrl.searchParams.get("taskId") ?? "";
    const db = await getDb();
    const task =
        taskId && !Number.isNaN(workflowId)
            ? await db.query.tasks.findFirst({
                  where: and(
                      eq(tasks.id, taskId),
                      eq(tasks.workflowId, workflowId),
                      isNull(tasks.appId),
                      isNotNull(tasks.executable),
                  ),
              })
            : undefined;
    if (!task) {
        return appError(404, "APP_TASK_NOT_FOUND", "Run not found");
    }
    // Same as a link's wait: dispatch a pending run, follow a started one,
    // replay a finished one.
    const reconnect =
        task.status === "processing" || task.status === "cancelled";
    return streamTask(request, taskId, reconnect);
}
