/**
 * GET /api/app/<link token>/wait?taskId=…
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
    // A run that has started is only ever followed, never dispatched again,
    // so a reloaded page cannot start it twice. Pending runs are dispatched;
    // finished ones replay their result as one frame.
    const reconnect =
        task.status === "processing" || task.status === "cancelled";
    return streamTask(request, taskId, reconnect);
}
