/**
 * POST /api/app/<link token>/stop  { taskId }
 * Cancel a run started through this link.
 */

import { type NextRequest, NextResponse } from "next/server";
import { appError, findAppTask, resolveAppLink } from "@/lib/app/apps.server";
import { stopTask } from "@/lib/task/stop-task.server";

export const runtime = "nodejs";

export async function POST(
    request: NextRequest,
    context: { params: Promise<{ token: string }> },
) {
    const link = await resolveAppLink((await context.params).token);
    if ("response" in link) return link.response;

    let taskId = "";
    try {
        const body = (await request.json()) as { taskId?: unknown };
        if (typeof body?.taskId === "string") taskId = body.taskId;
    } catch {
        /* handled below */
    }
    const task = taskId ? await findAppTask(link.app, taskId) : null;
    if (!task) {
        return appError(404, "APP_TASK_NOT_FOUND", "Run not found");
    }
    const wasRunning = await stopTask(taskId);
    return NextResponse.json({ status: "cancelled", wasRunning });
}
