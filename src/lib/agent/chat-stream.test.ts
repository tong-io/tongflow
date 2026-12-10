import { describe, expect, it } from "vitest";
import { AssistantMessageAssembler, createSseParser } from "./chat-stream";

describe("createSseParser", () => {
    it("returns complete data payloads across chunk splits", () => {
        const parse = createSseParser();
        expect(parse('data: {"a":')).toEqual([]);
        expect(parse("1}\n\n: OPENROUTER PROCESSING\n\ndata: [DO")).toEqual([
            '{"a":1}',
        ]);
        expect(parse("NE]\r\n\r\n")).toEqual(["[DONE]"]);
    });

    it("joins multi-line data fields and ignores other fields", () => {
        const parse = createSseParser();
        expect(parse("event: x\ndata: a\ndata: b\nid: 1\n\n")).toEqual([
            "a\nb",
        ]);
    });
});

describe("AssistantMessageAssembler", () => {
    it("concatenates text and tool-call argument fragments by index", () => {
        const a = new AssistantMessageAssembler();
        expect(a.push({ role: "assistant", content: "Hel" })).toEqual({
            text: "Hel",
        });
        a.push({ content: "lo" });
        a.push({
            tool_calls: [
                {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "read_canvas", arguments: "" },
                },
            ],
        });
        a.push({ tool_calls: [{ index: 0, function: { arguments: '{"a"' } }] });
        a.push({ tool_calls: [{ index: 0, function: { arguments: ":1}" } }] });
        expect(a.isEmpty()).toBe(false);
        expect(a.message()).toEqual({
            role: "assistant",
            content: "Hello",
            tool_calls: [
                {
                    id: "call_1",
                    type: "function",
                    function: { name: "read_canvas", arguments: '{"a":1}' },
                },
            ],
        });
    });

    it("keeps DeepSeek reasoning_content and reports it as reasoning", () => {
        const a = new AssistantMessageAssembler();
        expect(a.push({ reasoning_content: "Let me " })).toEqual({
            reasoning: "Let me ",
        });
        a.push({ reasoning_content: "think." });
        a.push({
            tool_calls: [
                {
                    index: 0,
                    id: "c",
                    function: { name: "read_canvas", arguments: "{}" },
                },
            ],
        });
        expect(a.message()).toEqual({
            reasoning_content: "Let me think.",
            role: "assistant",
            content: null,
            tool_calls: [
                {
                    id: "c",
                    type: "function",
                    function: { name: "read_canvas", arguments: "{}" },
                },
            ],
        });
    });

    it("keeps Gemini's thought_signature on the tool call", () => {
        const a = new AssistantMessageAssembler();
        a.push({
            tool_calls: [
                {
                    index: 0,
                    id: "g1",
                    type: "function",
                    function: { name: "apply_graph_patch", arguments: "{}" },
                    extra_content: { google: { thought_signature: "SIG==" } },
                },
            ],
        });
        expect(a.message().tool_calls?.[0]).toEqual({
            id: "g1",
            type: "function",
            function: { name: "apply_graph_patch", arguments: "{}" },
            extra_content: { google: { thought_signature: "SIG==" } },
        });
    });

    it("merges OpenRouter reasoning_details items by index", () => {
        const a = new AssistantMessageAssembler();
        a.push({
            reasoning: "Plan",
            reasoning_details: [
                {
                    type: "reasoning.text",
                    text: "Plan",
                    index: 0,
                    format: "anthropic-claude-v1",
                },
            ],
        });
        a.push({
            reasoning: " it",
            reasoning_details: [
                { type: "reasoning.text", text: " it", index: 0 },
            ],
        });
        a.push({
            reasoning_details: [
                { type: "reasoning.text", signature: "sig", index: 0 },
            ],
        });
        a.push({ content: "Done." });
        expect(a.message()).toEqual({
            reasoning: "Plan it",
            reasoning_details: [
                {
                    type: "reasoning.text",
                    text: "Plan it",
                    index: 0,
                    format: "anthropic-claude-v1",
                    signature: "sig",
                },
            ],
            role: "assistant",
            content: "Done.",
        });
    });

    it("treats a turn with only reasoning as empty", () => {
        const a = new AssistantMessageAssembler();
        a.push({ reasoning_content: "hmm" });
        a.push({ content: "  " });
        expect(a.isEmpty()).toBe(true);
    });
});
