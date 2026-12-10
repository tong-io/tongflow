import "server-only";

import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { getDb, tasks } from "@/db";
import { serializeTaskErrorForDb } from "./error-envelope";

export const DEFAULT_CONCURRENT_TASKS = 3;

/** A task still `pending` this long after creation never got dispatched
 *  (its dispatcher died: a dropped connection, a crashed worker). */
export const STALE_PENDING_MS = 15 * 60 * 1000;
/** A task `processing` with no write for this long lost its executor: no
 *  backend runs a single task past an hour, so no callback is coming. */
export const STALE_PROCESSING_MS = 2 * 60 * 60 * 1000;

/** Fail tasks that will never finish, so they stop holding concurrency slots. */
export async function failStaleTasks(now = Date.now()) {
    const db = await getDb();
    await db
        .update(tasks)
        .set({
            status: "failed",
            error: serializeTaskErrorForDb({
                message:
                    "This task stopped responding and was cleared. Please run it again.",
                errorCode: "task_stale",
            }),
        })
        .where(
            or(
                and(
                    eq(tasks.status, "pending"),
                    lt(tasks.createdAt, new Date(now - STALE_PENDING_MS)),
                ),
                and(
                    eq(tasks.status, "processing"),
                    lt(tasks.updatedAt, new Date(now - STALE_PROCESSING_MS)),
                ),
            ),
        )
        .execute();
}

/** Whether another task may start: pending + processing tasks under the cap. */
export async function checkConcurrentTaskLimit() {
    await failStaleTasks();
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
