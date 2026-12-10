import type { NextRequest } from "next/server";
import { streamTask } from "@/lib/task/task-stream.server";

/**
 * GET /api/task/wait?taskId=xxx&reconnect=false
 *
 * SSE endpoint that streams real-time task execution status.
 * Replaces the Python openapi /wait endpoint.
 */
export async function GET(request: NextRequest) {
    const taskId = request.nextUrl.searchParams.get("taskId");
    const reconnect = request.nextUrl.searchParams.get("reconnect") === "true";

    if (!taskId) {
        return new Response("taskId is required", { status: 400 });
    }
    return streamTask(request, taskId, reconnect);
}
