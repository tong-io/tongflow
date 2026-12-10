import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { apps, getDb } from "@/db";
import type { AppStore } from "@/lib/app/app-store.server";

/**
 * Default App directory: the `apps` table beside the workflows. Link holders
 * need no account and run on this server. A multi-user shell substitutes
 * its own directory via `src/ext/app-store.ts`.
 */
export const appStore: AppStore = {
    runsAs: "author",

    async findByWorkflow(workflowId) {
        const db = await getDb();
        const app = await db.query.apps.findFirst({
            where: eq(apps.workflowId, workflowId),
        });
        return app ?? null;
    },

    async listOwn() {
        const db = await getDb();
        return db
            .select({ workflowId: apps.workflowId, status: apps.status })
            .from(apps);
    },

    async findByToken(token) {
        const db = await getDb();
        const app = await db.query.apps.findFirst({
            where: eq(apps.token, token),
        });
        return app ?? null;
    },

    async insert(values) {
        const db = await getDb();
        const [app] = await db.insert(apps).values(values).returning();
        return app;
    },

    async update(id, patch) {
        const db = await getDb();
        const [app] = await db
            .update(apps)
            .set(patch)
            .where(eq(apps.id, id))
            .returning();
        return app;
    },

    async takeRun(id) {
        const db = await getDb();
        const counted = await db
            .update(apps)
            .set({ runCount: sql`${apps.runCount} + 1` })
            .where(
                and(
                    eq(apps.id, id),
                    eq(apps.status, "live"),
                    or(isNull(apps.maxRuns), lt(apps.runCount, apps.maxRuns)),
                ),
            )
            .returning({ id: apps.id });
        if (counted.length > 0) return "ok";
        const now = await db.query.apps.findFirst({ where: eq(apps.id, id) });
        return !now || now.status !== "live" ? "offline" : "limit";
    },

    async removeByWorkflow(workflowId) {
        const db = await getDb();
        await db.delete(apps).where(eq(apps.workflowId, workflowId));
    },
};
