import { describe, expect, it } from "vitest";
import {
    type AppH5View,
    buildRunRequest,
    initialFormValues,
    missingFields,
    type RunState,
    reduceRunFrame,
    restoreFormValues,
    runningState,
    runProgress,
} from "./app-h5-model";

const view: AppH5View = {
    name: "Product shots",
    fields: [
        {
            key: "photo",
            nodeType: "addImageNode",
            dataType: "image",
            required: true,
        },
        {
            key: "slogan",
            nodeType: "addTextNode",
            dataType: "text",
            required: false,
            defaultValue: { texts: ["Ice cold"] },
        },
    ],
    params: [
        {
            key: "gen.duration",
            nodeId: "gen",
            field: "duration",
            nodeType: "imageGenVideoNode",
            feature: "image-gen-video",
            type: "number",
            defaultValue: 5,
        },
    ],
    outputs: [{ name: "out", nodeId: "v", type: "video" }],
    steps: [
        { nodeId: "a", nodeType: "imageGenImageNode" },
        { nodeId: "b", nodeType: "imageGenVideoNode" },
    ],
};

describe("form", () => {
    it("starts from the author's values", () => {
        expect(initialFormValues(view)).toEqual({
            fields: { slogan: { texts: ["Ice cold"] } },
            params: { "gen.duration": 5 },
        });
    });

    it("lists required fields still empty", () => {
        const values = initialFormValues(view);
        expect(missingFields(view, values).map((f) => f.key)).toEqual([
            "photo",
        ]);
        values.fields.photo = { fileKeys: ["apps/1/a.png"] };
        expect(missingFields(view, values)).toEqual([]);
    });

    it("sends only fields and params that hold a value", () => {
        const values = initialFormValues(view);
        values.fields.photo = { fileKeys: ["apps/1/a.png"] };
        values.fields.slogan = { texts: ["  "] };
        values.params["gen.duration"] = undefined;
        expect(buildRunRequest(view, values)).toEqual({
            inputs: { photo: { fileKeys: ["apps/1/a.png"] } },
            params: {},
        });
    });

    it("restores a form left behind, keeping only what the App still has", () => {
        expect(
            restoreFormValues(view, {
                fields: {
                    photo: { fileKeys: ["apps/1/a.png"] },
                    slogan: { texts: ["Hot"] },
                    gone: { texts: ["x"] },
                },
                params: { "gen.duration": 8, "old.param": 1 },
            }),
        ).toEqual({
            fields: {
                photo: { fileKeys: ["apps/1/a.png"] },
                slogan: { texts: ["Hot"] },
            },
            params: { "gen.duration": 8 },
        });
    });

    it("ignores a malformed stored form", () => {
        expect(restoreFormValues(view, "nope")).toEqual(
            initialFormValues(view),
        );
        expect(
            restoreFormValues(view, {
                fields: { slogan: { texts: [1] } },
                params: { "gen.duration": { x: 1 } },
            }),
        ).toEqual(initialFormValues(view));
    });
});

describe("run frames", () => {
    const fold = (
        state: RunState,
        ...frames: Parameters<typeof reduceRunFrame>[1][]
    ) => frames.reduce(reduceRunFrame, state);

    it("tracks steps and plugin progress", () => {
        const s = fold(
            runningState("t1"),
            { status: "WORKFLOW_STARTED" },
            { status: "NODE_STARTED", nodeId: "a" },
            { status: "RUNNING", data: { percent: 50 } },
        );
        expect(s).toMatchObject({
            phase: "running",
            current: "a",
            percent: 50,
        });
        expect(runProgress(s, 2)).toBe(25);
        const next = fold(s, { status: "NODE_COMPLETED", nodeId: "a" });
        expect(next).toMatchObject({ done: ["a"], current: undefined });
        expect(runProgress(next, 2)).toBe(50);
    });

    it("ends with the outputs, live or replayed", () => {
        expect(
            fold(runningState("t1"), {
                status: "WORKFLOW_COMPLETED",
                data: { outputs: { out: ["tasks/t1/v.mp4"] } },
            }),
        ).toEqual({
            phase: "done",
            taskId: "t1",
            outputs: { out: ["tasks/t1/v.mp4"] },
        });
        expect(
            fold(runningState("t1"), {
                status: "COMPLETED",
                nodeId: "workflow",
                data: { out: ["tasks/t1/v.mp4"] },
            }),
        ).toMatchObject({
            phase: "done",
            outputs: { out: ["tasks/t1/v.mp4"] },
        });
    });

    it("ends on failure with the most specific detail", () => {
        expect(
            fold(runningState("t1"), {
                status: "WORKFLOW_FAILED",
                data: { status: "failed", errors: ["GPU out of memory"] },
            }),
        ).toEqual({ phase: "failed", detail: "GPU out of memory" });
    });

    it("keeps a coded failure's code and params", () => {
        expect(
            fold(runningState("t1"), {
                status: "FAILED",
                data: {
                    message: "OPENAI_API_KEY is not set",
                    errorCode: "missing_api_key",
                    errorParams: { key: "OPENAI_API_KEY" },
                },
            }),
        ).toEqual({
            phase: "failed",
            code: "missing_api_key",
            detail: "OPENAI_API_KEY is not set",
            params: { key: "OPENAI_API_KEY" },
        });
    });

    it("ends when stopped, and ignores frames once ended", () => {
        const stopped = fold(runningState("t1"), { status: "CANCELLED" });
        expect(stopped).toEqual({ phase: "stopped" });
        expect(fold(stopped, { status: "NODE_STARTED", nodeId: "a" })).toBe(
            stopped,
        );
    });
});
