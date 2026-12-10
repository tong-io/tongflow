import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import exampleWorkflow from "../../../packages/tongflow/test/fixtures/example.json";

/**
 * The App endpoints end to end on a throwaway self-host data dir: the
 * author publishes, a link holder reads, uploads and runs, and the link's
 * limits, status and file boundaries hold. Plugins and keys are stubbed.
 */

const dataDir = mkdtempSync(path.join(tmpdir(), "tongflow-apps-"));
process.env.TONGFLOW_DATA_DIR = dataDir;

vi.mock("server-only", () => ({}));

const INSTALLED = new Set([
    "tongflow-modal-z-image",
    "tongflow-modal-qwen-image-edit",
    "tongflow-modal-ltx",
]);
vi.mock("@/lib/plugins/plugins-registry.server", () => ({
    getPluginConfig: (id: string) =>
        INSTALLED.has(id) ? { id, runtime: "python" } : null,
    loadPluginsRegistry: () => ({ plugins: [], nodePluginMap: {} }),
    getNodePluginIds: () => [],
    invalidatePluginsRegistry: () => {},
}));
const decls: { pluginId: string; env: { key: string; required: boolean }[] }[] =
    [];
vi.mock("@/lib/plugins/plugin-env-manifests.server", () => ({
    loadPluginEnvDecls: () => decls,
}));
vi.mock("@/lib/settings/env-store.server", () => ({
    loadEnvStore: async () => ({}),
}));
const engineRuns: { taskId: string; workflow: string }[] = [];
vi.mock("@/lib/task/engine-delegate.server", () => ({
    executeWorkflowViaEngine: async (taskId: string, workflow: string) => {
        engineRuns.push({ taskId, workflow });
    },
}));

const { apps, getDb, tasks, workflows } = await import("@/db");
const authorRoute = await import("@/app/api/workflow/[id]/app/route");
const snapshotRoute = await import("@/app/api/app/[token]/snapshot/route");
const runRoute = await import("@/app/api/app/[token]/run/route");
const uploadRoute = await import("@/app/api/app/[token]/upload/route");
const stopRoute = await import("@/app/api/app/[token]/stop/route");
const waitRoute = await import("@/app/api/app/[token]/wait/route");
const filesRoute = await import("@/app/api/app/[token]/files/[...key]/route");
const pendingRoute = await import("@/app/api/task/pending/route");
const listRoute = await import("@/app/api/task/list/route");
const workspaceRoute = await import("@/app/api/workspace/[id]/route");
const previewRoute = await import("@/app/api/workflow/[id]/app/preview/route");
const workflowListRoute = await import("@/app/api/workspace/list/route");
const { dispatchTask } = await import("@/lib/task/runner");
const { appStore } = await import("@ext/app-store");

const flow = JSON.stringify(
    (exampleWorkflow as unknown as { originalFlow: unknown }).originalFlow,
);
const CAT_ADD = "ea809833-174e-4b25-bf6a-784253c63051";
const CAT_TEXT = "620adc4e-fc46-4b30-896f-7d00da35b743";
const VIDEO_GEN = "5889933c-62a7-45c6-ae40-ae06df6982e9";

afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

function request(url: string, init?: RequestInit): NextRequest {
    const req = new Request(`http://localhost${url}`, init);
    return Object.assign(req, {
        nextUrl: new URL(req.url),
    }) as unknown as NextRequest;
}

const json = (body: unknown): RequestInit => ({
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
});

const wfParams = (id: number) => ({
    params: Promise.resolve({ id: String(id) }),
});
const tokenParams = (token: string) => ({
    params: Promise.resolve({ token }),
});

async function newWorkflow(): Promise<number> {
    const db = await getDb();
    const [row] = await db
        .insert(workflows)
        .values({ name: "Cat and mouse", flow })
        .returning({ id: workflows.id });
    return row.id;
}

interface AuthorApp {
    id: number;
    token: string;
    status: string;
    runCount: number;
    workflowChanged: boolean;
    exposedParams: { nodeId: string; field: string }[];
}

async function publish(workflowId: number, body: unknown = {}) {
    const res = await authorRoute.POST(
        request(`/api/workflow/${workflowId}/app`, json(body)),
        wfParams(workflowId),
    );
    return {
        status: res.status,
        body: (await res.json()) as { app: AuthorApp },
    };
}

async function patch(workflowId: number, body: unknown) {
    const res = await authorRoute.PATCH(
        request(`/api/workflow/${workflowId}/app`, {
            ...json(body),
            method: "PATCH",
        }),
        wfParams(workflowId),
    );
    return (await res.json()) as { app: AuthorApp };
}

async function run(token: string, body: unknown = {}) {
    const res = await runRoute.POST(
        request(`/api/app/${token}/run`, json(body)),
        tokenParams(token),
    );
    return {
        status: res.status,
        body: (await res.json()) as { taskId?: string; code?: string },
    };
}

async function readFile(token: string, key: string) {
    return filesRoute.GET(request(`/api/app/${token}/files/${key}`), {
        params: Promise.resolve({ token, key: key.split("/") }),
    });
}

describe("App endpoints", () => {
    let workflowId: number;
    let app: AuthorApp;

    beforeEach(async () => {
        decls.length = 0;
        // Pending runs would hit the concurrency cap across tests.
        await (await getDb()).delete(tasks);
        workflowId = await newWorkflow();
        const published = await publish(workflowId, {
            exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
        });
        expect(published.status).toBe(200);
        app = published.body.app;
    });

    it("publishes once per workflow and keeps the link on republish", async () => {
        expect(app.token).toMatch(/^[\w-]{32}$/);
        expect(app.status).toBe("live");
        expect(app.workflowChanged).toBe(false);
        const again = await publish(workflowId, { name: "Renamed" });
        expect(again.body.app.id).toBe(app.id);
        expect(again.body.app.token).toBe(app.token);
        // Republishing without params drops the exposed ones.
        expect(again.body.app.exposedParams).toEqual([]);
    });

    it("tells the author when the workflow changed after publishing", async () => {
        const db = await getDb();
        await db
            .update(workflows)
            .set({ flow: flow.replace("drinking", "dancing") })
            .where(eq(workflows.id, workflowId));
        const res = await authorRoute.GET(
            request(`/api/workflow/${workflowId}/app`),
            wfParams(workflowId),
        );
        const body = (await res.json()) as { app: AuthorApp };
        expect(body.app.workflowChanged).toBe(true);
    });

    it("refuses to publish a graph with a plugin that is not installed", async () => {
        const db = await getDb();
        const [row] = await db
            .insert(workflows)
            .values({
                name: "x",
                flow: flow.replace(
                    "tongflow-modal-ltx",
                    "tongflow-modal-missing",
                ),
            })
            .returning({ id: workflows.id });
        const res = await publish(row.id);
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({
            code: "APP_PUBLISH_FAILED",
            reason: { code: "pluginNotInstalled", nodeIds: [VIDEO_GEN] },
        });
    });

    it("shows link holders the form, never the frozen workflow or token", async () => {
        const res = await snapshotRoute.GET(
            request(`/api/app/${app.token}/snapshot`),
            tokenParams(app.token),
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(res.status).toBe(200);
        expect(body.name).toBe("Cat and mouse");
        expect(body).toHaveProperty("fields");
        expect(body).toHaveProperty("params");
        expect(body).not.toHaveProperty("workflow");
        expect(JSON.stringify(body)).not.toContain(app.token);
        expect(JSON.stringify(body)).not.toContain("tongflow-modal");
    });

    it("runs the snapshot with the inputs baked in, as an App task", async () => {
        const res = await run(app.token, {
            inputs: { [CAT_ADD]: { texts: ["a dog"] } },
            params: { [`${VIDEO_GEN}.duration`]: 8 },
        });
        expect(res.status).toBe(200);
        const db = await getDb();
        const task = await db.query.tasks.findFirst({
            where: eq(tasks.id, res.body.taskId as string),
        });
        expect(task).toMatchObject({
            appId: app.id,
            workflowId: null,
            feature: "workflow",
            status: "pending",
        });
        const wf = JSON.parse(task?.executable as string) as {
            dataNodes: { id: string; staticData?: { texts?: string[] } }[];
            executableNodes: {
                id: string;
                bindings: Record<string, unknown>;
            }[];
        };
        expect(
            wf.dataNodes.find((d) => d.id === CAT_TEXT)?.staticData?.texts,
        ).toEqual(["a dog"]);
        expect(
            wf.executableNodes.find((n) => n.id === VIDEO_GEN)?.bindings
                .duration,
        ).toEqual({ kind: "config", value: 8 });

        const after = await db.query.apps.findFirst({
            where: eq(apps.id, app.id),
        });
        expect(after?.runCount).toBe(1);
        // The author's workflow is untouched.
        const saved = await db.query.workflows.findFirst({
            where: eq(workflows.id, workflowId),
        });
        expect(saved?.flow).toBe(flow);
    });

    it("hands the engine the run's own executable", async () => {
        const { body } = await run(app.token, {
            inputs: { [CAT_ADD]: { texts: ["a dog"] } },
        });
        const db = await getDb();
        const task = await db.query.tasks.findFirst({
            where: eq(tasks.id, body.taskId as string),
        });
        engineRuns.length = 0;
        await dispatchTask(body.taskId as string);
        expect(engineRuns).toEqual([
            { taskId: body.taskId, workflow: task?.executable },
        ]);
    });

    it("keeps App runs out of the author's pending run and history", async () => {
        const { body } = await run(app.token);
        const pending = (await (await pendingRoute.GET()).json()) as {
            task: { id: string } | null;
        };
        expect(pending.task?.id).not.toBe(body.taskId);
        const list = (await (
            await listRoute.GET(request("/api/task/list"))
        ).json()) as { tasks: { id: string }[] };
        expect(list.tasks.map((t) => t.id)).not.toContain(body.taskId);
    });

    it("rejects bad input without spending a run", async () => {
        const res = await run(app.token, {
            inputs: { [CAT_ADD]: { fileKeys: ["tasks/x/secret.png"] } },
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("APP_INVALID_INPUT");
        const db = await getDb();
        const row = await db.query.apps.findFirst({
            where: eq(apps.id, app.id),
        });
        expect(row?.runCount).toBe(0);
    });

    it("does not spend a run when the author's key is missing", async () => {
        decls.push({
            pluginId: "tongflow-modal-ltx",
            env: [{ key: "APP_TEST_UNSET_KEY", required: true }],
        });
        const res = await run(app.token);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("APP_NOT_READY");
        // Run as the author, the link holder is not told which key.
        expect(res.body).not.toHaveProperty("reason");
    });

    it("names the missing key when the opener runs it as their own", async () => {
        decls.push({
            pluginId: "tongflow-modal-ltx",
            env: [{ key: "APP_TEST_UNSET_KEY", required: true }],
        });
        const store = appStore as { runsAs: "author" | "viewer" };
        store.runsAs = "viewer";
        try {
            const res = await run(app.token);
            expect(res.status).toBe(409);
            expect(res.body).toMatchObject({
                code: "APP_NOT_READY",
                reason: { code: "missingKey", key: "APP_TEST_UNSET_KEY" },
            });
        } finally {
            store.runsAs = "author";
        }
        const db = await getDb();
        const row = await db.query.apps.findFirst({
            where: eq(apps.id, app.id),
        });
        expect(row?.runCount).toBe(0);
    });

    it("stops at the run limit", async () => {
        await patch(workflowId, { maxRuns: 1 });
        expect((await run(app.token)).status).toBe(200);
        const second = await run(app.token);
        expect(second.status).toBe(403);
        expect(second.body.code).toBe("APP_RUN_LIMIT_REACHED");
    });

    it("answers offline and revoked links with their own codes", async () => {
        await patch(workflowId, { status: "offline" });
        const offline = await snapshotRoute.GET(
            request(`/api/app/${app.token}/snapshot`),
            tokenParams(app.token),
        );
        expect(offline.status).toBe(410);
        expect(((await offline.json()) as { code: string }).code).toBe(
            "APP_OFFLINE",
        );

        const rotated = await patch(workflowId, {
            status: "live",
            rotateToken: true,
        });
        expect(rotated.app.token).not.toBe(app.token);
        const old = await run(app.token);
        expect(old.status).toBe(404);
        expect(old.body.code).toBe("APP_NOT_FOUND");
        expect((await run(rotated.app.token)).status).toBe(200);
    });

    it("lets link holders read their uploads and their runs' outputs only", async () => {
        const form = new FormData();
        form.append("file", new File([new Uint8Array([1, 2, 3])], "cat.png"));
        const up = await uploadRoute.POST(
            request(`/api/app/${app.token}/upload`, {
                method: "POST",
                body: form,
            }),
            tokenParams(app.token),
        );
        const { fileKey } = (await up.json()) as { fileKey: string };
        expect(fileKey).toMatch(new RegExp(`^apps/${app.id}/`));
        expect((await readFile(app.token, fileKey)).status).toBe(200);

        const { body } = await run(app.token);
        expect(
            (await readFile(app.token, `tasks/${body.taskId}/out.png`)).status,
        ).toBe(404); // allowed, but no such file
        const db = await getDb();
        await db.insert(tasks).values({
            id: "author-task",
            nodeId: "n",
            feature: "workflow",
            prompt: "{}",
        });
        const foreign = await readFile(app.token, "tasks/author-task/out.png");
        expect(foreign.status).toBe(404);
        expect(
            (await readFile(app.token, `apps/${app.id}/../../secret`)).status,
        ).toBe(404);
    });

    it("replays a finished run's result to a reloaded page", async () => {
        const { body } = await run(app.token);
        const db = await getDb();
        await db
            .update(tasks)
            .set({
                status: "completed",
                result: JSON.stringify({ out: ["tasks/x/a.png"] }),
            })
            .where(eq(tasks.id, body.taskId as string));
        const res = await waitRoute.GET(
            request(`/api/app/${app.token}/wait?taskId=${body.taskId}`),
            tokenParams(app.token),
        );
        expect(res.status).toBe(200);
        const frame = JSON.parse((await res.text()).replace(/^data: /, ""));
        expect(frame).toMatchObject({
            status: "COMPLETED",
            data: { out: ["tasks/x/a.png"] },
        });
    });

    it("only stops runs started through the link", async () => {
        const stop = (taskId: string) =>
            stopRoute.POST(
                request(`/api/app/${app.token}/stop`, json({ taskId })),
                tokenParams(app.token),
            );
        const db = await getDb();
        await db.insert(tasks).values({
            id: "someone-else",
            nodeId: "n",
            feature: "workflow",
            prompt: "{}",
            status: "processing",
        });
        expect((await stop("someone-else")).status).toBe(404);
        const still = await db.query.tasks.findFirst({
            where: eq(tasks.id, "someone-else"),
        });
        expect(still?.status).toBe("processing");

        const { body } = await run(app.token);
        expect((await stop(body.taskId as string)).status).toBe(200);
    });

    it("deletes the App with its workflow", async () => {
        const res = await workspaceRoute.DELETE(
            request(`/api/workspace/${workflowId}`, { method: "DELETE" }),
            wfParams(workflowId),
        );
        expect(res.status).toBe(200);
        expect((await run(app.token)).status).toBe(404);
    });
});

describe("App preview and the workflow list", () => {
    let workflowId: number;

    beforeEach(async () => {
        decls.length = 0;
        await (await getDb()).delete(tasks);
        workflowId = await newWorkflow();
    });

    async function preview(body: unknown) {
        const res = await previewRoute.POST(
            request(`/api/workflow/${workflowId}/app/preview`, json(body)),
            wfParams(workflowId),
        );
        return {
            status: res.status,
            body: (await res.json()) as {
                taskId?: string;
                code?: string;
                error?: string;
            },
        };
    }

    it("runs the saved workflow as the App would, as the author's own run", async () => {
        const res = await preview({
            exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
            inputs: { [CAT_ADD]: { texts: ["a dog"] } },
            params: { [`${VIDEO_GEN}.duration`]: 8 },
        });
        expect(res.status).toBe(200);
        const db = await getDb();
        const task = await db.query.tasks.findFirst({
            where: eq(tasks.id, res.body.taskId as string),
        });
        expect(task).toMatchObject({ workflowId, appId: null });
        const wf = JSON.parse(task?.executable as string) as {
            dataNodes: { id: string; staticData?: { texts?: string[] } }[];
            executableNodes: {
                id: string;
                bindings: Record<string, unknown>;
            }[];
        };
        expect(
            wf.dataNodes.find((d) => d.id === CAT_TEXT)?.staticData?.texts,
        ).toEqual(["a dog"]);
        expect(
            wf.executableNodes.find((n) => n.id === VIDEO_GEN)?.bindings
                .duration,
        ).toEqual({ kind: "config", value: 8 });
        // Nothing is published by a preview.
        expect(
            await db.query.apps.findFirst({
                where: eq(apps.workflowId, workflowId),
            }),
        ).toBeUndefined();
    });

    it("never resumes a preview onto the canvas", async () => {
        const { body } = await preview({});
        const pending = (await (await pendingRoute.GET()).json()) as {
            task: { id: string } | null;
        };
        expect(pending.task?.id).not.toBe(body.taskId);
    });

    it("refuses values the App form would not send", async () => {
        const ok = await preview({
            inputs: { [CAT_ADD]: { texts: ["x"] } },
        });
        expect(ok.status).toBe(200);
        const mine = await preview({
            inputs: { [CAT_ADD]: { fileKeys: ["uploads/a.png"] } },
        });
        // A text field takes no files, whoever owns them.
        expect(mine.body.code).toBe("APP_INVALID_INPUT");
        const params = await preview({
            params: { [`${VIDEO_GEN}.duration`]: 3 },
        });
        // Only ticked parameters may be set.
        expect(params.body.code).toBe("APP_INVALID_INPUT");
    });

    it("tells the author which key is missing", async () => {
        decls.push({
            pluginId: "tongflow-modal-ltx",
            env: [{ key: "LTX_KEY", required: true }],
        });
        const res = await preview({});
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({
            code: "APP_NOT_READY",
            error: "LTX_KEY is not set",
        });
    });

    it("follows only this workflow's previews and replays finished ones", async () => {
        const { body } = await preview({});
        const db = await getDb();
        await db
            .update(tasks)
            .set({
                status: "completed",
                result: JSON.stringify({ out: ["tasks/x/a.png"] }),
            })
            .where(eq(tasks.id, body.taskId as string));
        const wait = (id: number) =>
            previewRoute.GET(
                request(
                    `/api/workflow/${id}/app/preview?taskId=${body.taskId}`,
                ),
                wfParams(id),
            );
        const res = await wait(workflowId);
        expect(
            JSON.parse((await res.text()).replace(/^data: /, "")),
        ).toMatchObject({
            status: "COMPLETED",
            data: { out: ["tasks/x/a.png"] },
        });
        const other = await newWorkflow();
        expect((await wait(other)).status).toBe(404);
    });

    it("marks published workflows in the list and can list only them", async () => {
        const plain = await newWorkflow();
        await publish(workflowId);
        await patch(workflowId, { status: "offline" });
        const list = async (query = "") =>
            (await (
                await workflowListRoute.GET(
                    new Request(
                        `http://localhost/api/workspace/list?limit=500${query}`,
                    ),
                )
            ).json()) as {
                workflows: { id: number; app: { status: string } | null }[];
                pagination: { total: number };
            };
        const all = await list();
        expect(all.workflows.find((w) => w.id === workflowId)?.app).toEqual({
            status: "offline",
        });
        expect(all.workflows.find((w) => w.id === plain)?.app).toBeNull();
        const onlyApps = await list("&apps=1");
        const ids = onlyApps.workflows.map((w) => w.id);
        expect(ids).toContain(workflowId);
        expect(ids).not.toContain(plain);
        expect(onlyApps.pagination.total).toBe(onlyApps.workflows.length);
    });
});
