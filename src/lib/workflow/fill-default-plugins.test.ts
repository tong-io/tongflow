import type { Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { fillDefaultPluginIds, runPluginIds } from "./fill-default-plugins";

const node = (id: string, type: string, data: Record<string, unknown> = {}) =>
    ({ id, type, position: { x: 0, y: 0 }, data }) as Node;

const map = {
    "gen-text": ["tongflow-api-openai", "tongflow-api-gemini"],
    "image-gen-video": [],
};

describe("fillDefaultPluginIds", () => {
    it("fills the slot default only where pluginId is empty", () => {
        const nodes = [
            node("a", "genTextNode"),
            node("b", "genTextNode", { pluginId: "tongflow-api-gemini" }),
            node("c", "genTextNode", { pluginId: "  " }),
            node("d", "textNode", { texts: ["hi"] }),
            node("e", "imageGenVideoNode"),
        ];
        const out = fillDefaultPluginIds(nodes, map);
        expect(out.map((n) => n.data.pluginId)).toEqual([
            "tongflow-api-openai",
            "tongflow-api-gemini",
            "tongflow-api-openai",
            undefined,
            undefined,
        ]);
        // Untouched nodes keep their identity; the input is not mutated.
        expect(out[1]).toBe(nodes[1]);
        expect(out[3]).toBe(nodes[3]);
        expect(nodes[0]?.data.pluginId).toBeUndefined();
    });

    it("is a no-op without a registry", () => {
        const nodes = [node("a", "genTextNode")];
        expect(fillDefaultPluginIds(nodes, undefined)).toBe(nodes);
    });
});

describe("runPluginIds", () => {
    it("collects executable nodes' plugins in order", () => {
        expect(
            runPluginIds([
                node("a", "genTextNode", { pluginId: "p1" }),
                node("b", "textNode", { pluginId: "ignored" }),
                node("c", "imageGenVideoNode", { pluginId: "p2" }),
                node("d", "genTextNode"),
            ]),
        ).toEqual(["p1", "p2"]);
    });
});
