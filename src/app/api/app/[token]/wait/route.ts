/**
 * GET /api/app/<link token>/wait?taskId=…&reconnect=…
 * Progress of a run started through this link (SSE, same frames as
 * /api/task/wait). Other tasks are not found.
 */

import type { NextRequest } from "next/server";
import { appError, findAppTask, resolveAppLink } from "@/lib/app/apps.server";
import { streamTask } from "@/lib/task/task-stream.server";

export const runtime = "nodejs";

export async function GET(
    request: NextRequest,
    context: { params: Promise<{ token: string }> },
) {
    const link = await resolveAppLink((await context.params).token);
    if ("response" in link) return link.response;

    const taskId = request.nextUrl.searchParams.get("taskId") ?? "";
    const task = taskId ? await findAppTask(link.app, taskId) : null;
    if (!task) {
        return appError(404, "APP_TASK_NOT_FOUND", "Run not found");
    }
    // Only a task that has not started yet may be dispatched; anything else
    // is a reconnect, so a reloaded page never starts a second run.
    const reconnect =
        request.nextUrl.searchParams.get("reconnect") === "true" ||
        task.status !== "pending";
    return streamTask(request, taskId, reconnect);
}
