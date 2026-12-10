import "server-only";

import { eq } from "drizzle-orm";
import { TaskStatus } from "tongflow";
import { getDb, tasks } from "@/db";
import { abortTask, notifyTask } from "@/lib/task/emitter";

/**
 * Cancel a task: abort it, tell its listeners, mark the row cancelled.
 * Callers check who may stop `taskId`. Returns whether it was running.
 */
export async function stopTask(taskId: string): Promise<boolean> {
    // 1. Abort the task (via AbortController)
    const aborted = abortTask(taskId);

    // 2. Notify the frontend that the task has been cancelled
    notifyTask(taskId, TaskStatus.CANCELLED, { message: "Task cancelled" });

    // 3. Update database status
    const db = await getDb();
    await db
        .update(tasks)
        .set({ status: "cancelled" })
        .where(eq(tasks.id, taskId));

    return aborted;
}
