import type { Edge, Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import exampleWorkflow from "../../../../packages/tongflow/test/fixtures/example.json";
import {
    type AuthorApp,
    initialDraft,
    type PublishDraft,
    paramsChanged,
    previewFormKey,
    previewModel,
} from "./publish-draft";

/* The bundled example (see app-snapshot.test.ts for its shape). */
const { nodes, edges } = (
    exampleWorkflow as unknown as {
        originalFlow: { nodes: Node[]; edges: Edge[] };
    }
).originalFlow;

const VIDEO_GEN = "5889933c-62a7-45c6-ae40-ae06df6982e9";

const draft = (patch: Partial<PublishDraft> = {}): PublishDraft => ({
    name: "Cat and mouse",
    description: "",
    cover: null,
    exposedParams: [],
    ...patch,
});

function okModel(result: ReturnType<typeof previewModel>) {
    if (!result.ok) throw new Error(`preview failed: ${result.error.code}`);
    return result;
}

describe("previewModel", () => {
    it("shows the canvas inputs with the draft's name and no parameters by default", () => {
        const model = okModel(previewModel(nodes, edges, draft()));
        expect(model.view.name).toBe("Cat and mouse");
        expect(model.view.fields).toHaveLength(2);
        expect(model.view.params).toEqual([]);
    });

    it("offers the unwired scalar fields of executable nodes", () => {
        const model = okModel(previewModel(nodes, edges, draft()));
        const keys = model.paramOptions.map((o) => o.key);
        expect(keys).toContain(`${VIDEO_GEN}.duration`);
        expect(keys).not.toContain(`${VIDEO_GEN}.image`);
    });

    it("adds ticked parameters to the preview", () => {
        const model = okModel(
            previewModel(
                nodes,
                edges,
                draft({
                    exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
                }),
            ),
        );
        expect(model.view.params).toEqual([
            expect.objectContaining({ field: "duration", defaultValue: 5 }),
        ]);
    });

    it("drops ticked parameters the canvas no longer offers", () => {
        const model = okModel(
            previewModel(
                nodes,
                edges,
                draft({
                    exposedParams: [
                        { nodeId: "gone", field: "duration" },
                        { nodeId: VIDEO_GEN, field: "image" },
                    ],
                }),
            ),
        );
        expect(model.view.params).toEqual([]);
    });

    it("explains an empty canvas", () => {
        expect(previewModel([], [], draft())).toEqual({
            ok: false,
            error: { code: "empty" },
        });
    });
});

const app: AuthorApp = {
    id: 1,
    runsAs: "author",
    workflowId: 7,
    token: "t",
    path: "/app/t",
    name: "Published",
    description: null,
    cover: "covers/a.png",
    status: "live",
    maxRuns: null,
    runCount: 0,
    publishedAt: null,
    exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
    workflowChanged: false,
};

describe("draft helpers", () => {
    it("starts from the App when published, else from the workflow", () => {
        expect(initialDraft(app, { name: "W", description: "d" })).toEqual({
            name: "Published",
            description: "",
            cover: "covers/a.png",
            exposedParams: app.exposedParams,
        });
        expect(initialDraft(null, { name: "W", description: "d" })).toEqual({
            name: "W",
            description: "d",
            cover: null,
            exposedParams: [],
        });
    });

    it("tells when the ticked parameters differ from the published ones", () => {
        expect(paramsChanged(app, draft({ exposedParams: [] }))).toBe(true);
        expect(
            paramsChanged(
                app,
                draft({
                    exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
                }),
            ),
        ).toBe(false);
    });

    it("keys the preview form by its shape, not its name", () => {
        const a = okModel(previewModel(nodes, edges, draft())).view;
        const b = okModel(
            previewModel(nodes, edges, draft({ name: "x" })),
        ).view;
        const c = okModel(
            previewModel(
                nodes,
                edges,
                draft({
                    exposedParams: [{ nodeId: VIDEO_GEN, field: "duration" }],
                }),
            ),
        ).view;
        expect(previewFormKey(a)).toBe(previewFormKey(b));
        expect(previewFormKey(a)).not.toBe(previewFormKey(c));
    });
});
