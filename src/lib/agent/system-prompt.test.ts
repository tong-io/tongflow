import { NODE_TYPE_TO_ABI_FEATURE } from "tongflow";
import { describe, expect, it } from "vitest";
import { buildAgentSystemPrompt, buildNodeCatalog } from "./system-prompt";

describe("buildNodeCatalog", () => {
    it("lists executables with an installed plugin and groups the rest", () => {
        const catalog = buildNodeCatalog({
            nodePluginMap: {
                "image-gen": ["tongflow-api-a", "tongflow-api-b"],
                "image-gen-video": ["tongflow-api-a"],
            },
        });
        const lines = catalog.split("\n");
        const image = lines.find((l) => l.startsWith("- textGenImageNode "));
        expect(image).toContain("(image-gen)");
        expect(image).toContain("←text");
        expect(image).toContain("→image");
        expect(image).toContain("plugins tongflow-api-a, tongflow-api-b");
        const video = lines.find((l) => l.startsWith("- imageGenVideoNode "));
        expect(video).toContain("→video");
        expect(lines.filter((l) => l.startsWith("- "))).toHaveLength(3);
        const missing = lines.find((l) => l.startsWith("Not available"));
        expect(missing).toContain("genTextNode");
        expect(missing).not.toContain("textGenImageNode");
    });

    it("says so when nothing is installed", () => {
        expect(buildNodeCatalog(null)).toContain(
            "(no executable node has a plugin)",
        );
    });
});

describe("buildAgentSystemPrompt", () => {
    it("stays short with every slot installed", () => {
        const nodePluginMap: Record<string, string[]> = {};
        for (const slot of Object.values(NODE_TYPE_TO_ABI_FEATURE)) {
            nodePluginMap[slot] = ["tongflow-api-x"];
        }
        const prompt = buildAgentSystemPrompt({ nodePluginMap });
        expect(prompt).toContain("Strict alternation");
        expect(prompt).not.toContain("Not available");
        // Rough token budget: ~4 chars per token.
        expect(prompt.length / 4).toBeLessThan(6000);
    });
});
