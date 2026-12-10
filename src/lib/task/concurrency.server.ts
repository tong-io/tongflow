import "server-only";

import { inArray, sql } from "drizzle-orm";
import { getDb, tasks } from "@/db";

export const DEFAULT_CONCURRENT_TASKS = 3;

/** Whether another task may start: pending + processing tasks under the cap. */
export async function checkConcurrentTaskLimit() {
    const db = await getDb();
    const runningTasks = await db
        .select({ count: sql<number>`count(*)` })
        .from(tasks)
        .where(inArray(tasks.status, ["pending", "processing"]))
        .execute();
    const current = Number(runningTasks[0]?.count || 0);
    return {
        allowed: current < DEFAULT_CONCURRENT_TASKS,
        current,
        max: DEFAULT_CONCURRENT_TASKS,
    };
}
