import type { Edge, Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import exampleWorkflow from "../../../packages/tongflow/test/fixtures/example.json";
import {
    type AppSnapshot,
    appSnapshotAllFileKeys,
    appSnapshotFileKeys,
    buildAppSnapshot,
    mapAppSnapshotFileKeys,
    materializeAppRun,
} from "./app-snapshot";

/*
 * The bundled example: two Add-text nodes, each passing into a text node
 * that feeds an image generator; both images fuse, then animate into a
 * video (imageGenVideoNode: duration 5, text "drinking").
 */
const { nodes, edges } = (
    exampleWorkflow as unknown as {
        originalFlow: { nodes: Node[]; edges: Edge[] };
    }
).originalFlow;

const CAT_ADD = "ea809833-174e-4b25-bf6a-784253c63051";
const CAT_TEXT = "620adc4e-fc46-4b30-896f-7d00da35b743";
const MOUSE_ADD = "b371713c-ea5d-4f9f-aac9-eacdaa976895";
const VIDEO_GEN = "5889933c-62a7-45c6-ae40-ae06df6982e9";
const VIDEO_OUT = "f11c1866-504f-4d57-ac4f-8e0cd931c231";

function build(
    opts: {
        nodes?: Node[];
        exposedParams?: { nodeId: string; field: string }[];
    } = {},
) {
    return buildAppSnapshot({
        nodes: opts.nodes ?? nodes,
        edges,
        name: "Cat and mouse",
        exposedParams: opts.exposedParams ?? [],
    });
}

function snapshotOf(result: ReturnType<typeof build>): AppSnapshot {
    if (!result.ok) throw new Error(`build failed: ${result.error.code}`);
    return result.snapshot;
}

function withData(
    id: string,
    patch: Record<string, unknown>,
    base: Node[] = nodes,
): Node[] {
    return base.map((n) =>
        n.id === id ? { ...n, data: { ...n.data, ...patch } } : n,
    );
}

/** The cat prompt emptied on both the Add node and the node it feeds. */
const catEmptied = () =>
    withData(CAT_ADD, { manualValue: "" }, withData(CAT_TEXT, { texts: [] }));

describe("buildAppSnapshot", () => {
    it("turns unlocked level-0 inputs into fields with the canvas values as defaults", () => {
        const snap = snapshotOf(build());
        expect(snap.fields.map((f) => f.key).sort()).toEqual(
            [CAT_ADD, MOUSE_ADD].sort(),
        );
        const cat = snap.fields.find((f) => f.key === CAT_ADD);
        expect(cat).toMatchObject({
            dataType: "text",
            required: false,
            defaultValue: { texts: ["a cute cat, cartoon style"] },
        });
    });

    it("leaves locked inputs out of the form", () => {
        const snap = snapshotOf(
            build({ nodes: withData(CAT_ADD, { locked: true }) }),
        );
        expect(snap.fields.map((f) => f.key)).toEqual([MOUSE_ADD]);
    });

    it("marks an input with no value as required", () => {
        const snap = snapshotOf(build({ nodes: catEmptied() }));
        const cat = snap.fields.find((f) => f.key === CAT_ADD);
        expect(cat?.required).toBe(true);
        expect(cat?.defaultValue).toBeUndefined();
    });

    it("exposes a scalar config parameter with its canvas value", () => {
        const snap = snapshotOf(
            build({
                exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
            }),
        );
        expect(snap.params).toEqual([
            expect.objectContaining({
                key: `${VIDEO_GEN}.duration`,
                feature: "image-gen-video",
                type: "number",
                defaultValue: 5,
            }),
        ]);
    });

    it("refuses to expose a wired handle", () => {
        const result = build({
            exposedParams: [{ nodeId: VIDEO_GEN, field: "image" }],
        });
        expect(result).toEqual({
            ok: false,
            error: { code: "invalidParam", nodeId: VIDEO_GEN, field: "image" },
        });
    });

    it("lists outputs and progress steps, and freezes no canvas", () => {
        const snap = snapshotOf(build());
        expect(snap.outputs.map((o) => o.nodeId)).toEqual([VIDEO_OUT]);
        expect(snap.steps).toHaveLength(4);
        expect(snap.workflow.originalFlow.nodes).toEqual([]);
    });

    it("rejects graphs with nothing to run", () => {
        const onlyData = nodes.filter((n) => n.type === "textNode");
        expect(
            buildAppSnapshot({
                nodes: onlyData,
                edges: [],
                name: "x",
                exposedParams: [],
            }),
        ).toEqual({ ok: false, error: { code: "nothingToRun" } });
    });
});

describe("snapshot file keys", () => {
    // The cat prompt becomes a locked image; the mouse prompt an image field
    // with a default.
    const withFiles = () =>
        withData(
            CAT_TEXT,
            { locked: true, fileKeys: ["tasks/t1/locked.png"] },
            withData(MOUSE_ADD, { fileKeys: ["uploads/shown.png"] }),
        );

    it("collects shown and locked files", () => {
        const snap = snapshotOf(build({ nodes: withFiles() }));
        const all = appSnapshotAllFileKeys(snap);
        expect(all.has("tasks/t1/locked.png")).toBe(true);
        expect(appSnapshotFileKeys(snap).has("tasks/t1/locked.png")).toBe(
            false,
        );
    });

    it("rewrites every key without touching the original", () => {
        const snap = snapshotOf(build({ nodes: withFiles() }));
        const moved = mapAppSnapshotFileKeys(snap, (k) => `moved/${k}`);
        for (const k of appSnapshotAllFileKeys(moved)) {
            expect(k.startsWith("moved/")).toBe(true);
        }
        expect(appSnapshotAllFileKeys(moved).size).toBe(
            appSnapshotAllFileKeys(snap).size,
        );
        expect(appSnapshotAllFileKeys(snap).has("tasks/t1/locked.png")).toBe(
            true,
        );
    });
});

describe("materializeAppRun", () => {
    const snap = snapshotOf(
        build({ exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }] }),
    );
    const noUploads = () => false;

    it("bakes field values into the node and the data node it passes into", () => {
        const run = materializeAppRun(
            snap,
            {
                inputs: { [CAT_ADD]: { texts: ["a dog"] } },
                params: { [`${VIDEO_GEN}.duration`]: 8 },
            },
            noUploads,
        );
        if (!run.ok) throw new Error(run.error.code);
        const data = new Map(run.workflow.dataNodes.map((d) => [d.id, d]));
        expect(data.get(CAT_ADD)?.staticData).toEqual({ texts: ["a dog"] });
        expect(data.get(CAT_TEXT)?.staticData).toEqual({ texts: ["a dog"] });
        // The other field keeps the author's value.
        expect(data.get(MOUSE_ADD)?.staticData?.texts).toEqual([
            "a cute mouse, cartoon style",
        ]);
        const gen = run.workflow.executableNodes.find(
            (n) => n.id === VIDEO_GEN,
        );
        expect(gen?.bindings.duration).toEqual({ kind: "config", value: 8 });
    });

    it("never mutates the snapshot", () => {
        const before = JSON.stringify(snap);
        materializeAppRun(
            snap,
            { inputs: { [CAT_ADD]: { texts: ["a dog"] } } },
            noUploads,
        );
        expect(JSON.stringify(snap)).toBe(before);
    });

    it("rejects fields and params the App does not expose", () => {
        expect(
            materializeAppRun(snap, { inputs: { [VIDEO_OUT]: {} } }, noUploads),
        ).toEqual({
            ok: false,
            error: { code: "unknownField", key: VIDEO_OUT },
        });
        expect(
            materializeAppRun(
                snap,
                { params: { [`${VIDEO_GEN}.text`]: "x" } },
                noUploads,
            ),
        ).toEqual({
            ok: false,
            error: { code: "unknownParam", key: `${VIDEO_GEN}.text` },
        });
    });

    it("rejects values of the wrong shape or type", () => {
        expect(
            materializeAppRun(
                snap,
                { inputs: { [CAT_ADD]: { fileKeys: ["apps/1/a.png"] } } },
                () => true,
            ),
        ).toMatchObject({ ok: false, error: { code: "invalidField" } });
        expect(
            materializeAppRun(
                snap,
                { params: { [`${VIDEO_GEN}.duration`]: "8" } },
                noUploads,
            ),
        ).toMatchObject({ ok: false, error: { code: "invalidParam" } });
    });

    it("requires a value for an input the author left empty", () => {
        const empty = snapshotOf(build({ nodes: catEmptied() }));
        expect(materializeAppRun(empty, {}, noUploads)).toEqual({
            ok: false,
            error: { code: "missingField", key: CAT_ADD },
        });
    });

    it("only accepts file keys the caller allows", () => {
        const image = snapshotOf(
            build({
                nodes: nodes.map((n) =>
                    n.id === CAT_ADD
                        ? { ...n, type: "addImageNode", data: {} }
                        : n.id === CAT_TEXT
                          ? { ...n, type: "imageNode", data: { fileKeys: [] } }
                          : n,
                ),
            }),
        );
        const field = image.fields.find((f) => f.key === CAT_ADD);
        expect(field?.dataType).toBe("image");
        const send = (key: string) =>
            materializeAppRun(
                image,
                { inputs: { [CAT_ADD]: { fileKeys: [key] } } },
                (k) => k.startsWith("apps/7/"),
            );
        expect(send("apps/7/mine.png").ok).toBe(true);
        expect(send("tasks/other/secret.png")).toMatchObject({
            ok: false,
            error: { code: "invalidField" },
        });
    });
});
