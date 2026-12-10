import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stale tasks must not hold concurrency slots forever: a task whose
 * dispatcher died stays `pending`, one whose executor vanished stays
 * `processing`, and without a sweep three of them lock the user out.
 */

const dataDir = mkdtempSync(path.join(tmpdir(), "tongflow-concurrency-"));
process.env.TONGFLOW_DATA_DIR = dataDir;

vi.mock("server-only", () => ({}));

const { getDb, tasks } = await import("@/db");
const { checkConcurrentTaskLimit, STALE_PENDING_MS, STALE_PROCESSING_MS } =
    await import("./concurrency.server");

afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

async function addTask(
    id: string,
    status: string,
    ageMs: { created: number; updated: number },
) {
    const db = await getDb();
    const now = Date.now();
    await db.insert(tasks).values({
        id,
        nodeId: "n",
        feature: "workflow",
        prompt: "{}",
        status,
        createdAt: new Date(now - ageMs.created),
        updatedAt: new Date(now - ageMs.updated),
    });
}

describe("checkConcurrentTaskLimit", () => {
    beforeEach(async () => {
        const db = await getDb();
        await db.delete(tasks);
    });

    it("frees slots held by stale tasks and marks them failed", async () => {
        const old = STALE_PENDING_MS + 60_000;
        const ancient = STALE_PROCESSING_MS + 60_000;
        await addTask("p-stale", "pending", { created: old, updated: old });
        await addTask("x-stale", "processing", {
            created: ancient,
            updated: ancient,
        });
        await addTask("p-fresh", "pending", { created: 1000, updated: 1000 });
        // Long-running but recently written: still alive.
        await addTask("x-live", "processing", {
            created: ancient,
            updated: 1000,
        });

        const res = await checkConcurrentTaskLimit();
        expect(res).toMatchObject({ allowed: true, current: 2 });

        const db = await getDb();
        const rows = await db.select().from(tasks);
        const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
        expect(byId["p-stale"].status).toBe("failed");
        expect(byId["x-stale"].status).toBe("failed");
        expect(JSON.parse(byId["p-stale"].error ?? "{}").errorCode).toBe(
            "task_stale",
        );
        expect(byId["p-fresh"].status).toBe("pending");
        expect(byId["x-live"].status).toBe("processing");
    });

    it("still blocks at the cap when every task is live", async () => {
        for (const id of ["a", "b", "c"]) {
            await addTask(id, "processing", { created: 1000, updated: 1000 });
        }
        const res = await checkConcurrentTaskLimit();
        expect(res).toMatchObject({ allowed: false, current: 3, max: 3 });
    });
});
