import { type NextRequest, NextResponse } from "next/server";
import { logger } from "tongflow";
import { stopTask } from "@/lib/task/stop-task.server";

/**
 * POST /api/task/stop
 * Cancel a running task
 */
export async function POST(request: NextRequest) {
    try {
        const body = (await request.json()) as { taskId: string };
        const { taskId } = body;

        if (!taskId) {
            return NextResponse.json(
                { error: "taskId is required" },
                { status: 400 },
            );
        }

        logger.debug(`[Stop] Received stop request: ${taskId}`);

        const aborted = await stopTask(taskId);

        return NextResponse.json({
            status: "cancelled",
            wasRunning: aborted,
        });
    } catch (error) {
        logger.error("[Stop] Error:", error);
        return NextResponse.json(
            { error: "Failed to stop task" },
            { status: 500 },
        );
    }
}
