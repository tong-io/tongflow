import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The canvas store persists to localStorage; give node a stand-in.
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => memory.set(k, v),
    removeItem: (k: string) => memory.delete(k),
});

const { useFlow } = await import("tongflow/canvas");
const { useAgentChat } = await import("./use-agent-chat");

function sse(events: unknown[]): Response {
    const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(body, {
        headers: { "Content-Type": "text/event-stream" },
    });
}

const patchCall = {
    role: "assistant",
    content: null,
    // A provider reasoning field: must come back on the next request as-is.
    reasoning_content: "plan the graph",
    tool_calls: [
        {
            id: "call_1",
            type: "function",
            function: {
                name: "apply_graph_patch",
                arguments: JSON.stringify({
                    add_nodes: [
                        {
                            alias: "a",
                            type: "addTextNode",
                            data: { manualValue: "a cat" },
                        },
                        {
                            alias: "t",
                            type: "textNode",
                            data: { texts: ["a cat"] },
                        },
                    ],
                    add_edges: [{ from: "a", to: "t" }],
                }),
            },
        },
    ],
};

describe("useAgentChat loop", () => {
    const requests: Record<string, unknown>[] = [];

    beforeEach(() => {
        requests.length = 0;
        useFlow.setState({
            nodes: [],
            edges: [],
            historyPast: [],
            historyFuture: [],
        });
        useAgentChat.getState().newConversation();
        useAgentChat.getState().setChannel("tongflow-api-deepseek", "m");
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => memory.get(k) ?? null,
            setItem: (k: string, v: string) => memory.set(k, v),
            removeItem: (k: string) => memory.delete(k),
        });
    });

    function mockRoute(responses: Response[]) {
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init: RequestInit) => {
                requests.push(JSON.parse(String(init.body)));
                const next = responses.shift();
                if (!next) throw new Error("unexpected request");
                return next;
            }),
        );
    }

    it("applies tool calls, round-trips the assistant message and records the turn", async () => {
        mockRoute([
            sse([
                { type: "reasoning_delta", text: "plan" },
                {
                    type: "message",
                    message: patchCall,
                    finishReason: "tool_calls",
                },
            ]),
            sse([
                { type: "text_delta", text: "Built it. " },
                { type: "text_delta", text: "Press Run." },
                {
                    type: "message",
                    message: {
                        role: "assistant",
                        content: "Built it. Press Run.",
                    },
                    finishReason: "stop",
                },
            ]),
        ]);

        await useAgentChat.getState().send("make a cat");

        // Canvas: the add node and its text node, wired.
        const { nodes, edges } = useFlow.getState();
        expect(nodes.map((n) => n.type).sort()).toEqual([
            "addTextNode",
            "textNode",
        ]);
        expect(edges).toHaveLength(1);

        // First request: system prompt + user message carrying the digest.
        expect(requests[0]?.pluginId).toBe("tongflow-api-deepseek");
        expect(String(requests[0]?.system)).toContain("Strict alternation");
        const firstMessages = requests[0]?.messages as { content: string }[];
        expect(firstMessages[0]?.content).toContain("<canvas-state>");

        // Second request: the assistant message verbatim, then the tool result.
        const second = requests[1]?.messages as Record<string, unknown>[];
        expect(second[1]).toEqual(patchCall);
        expect(second[2]?.role).toBe("tool");
        expect(second[2]?.tool_call_id).toBe("call_1");

        const state = useAgentChat.getState();
        expect(state.status).toBe("idle");
        expect(state.entries.map((e) => e.kind)).toEqual([
            "user",
            "tool",
            "assistant",
            "changes",
        ]);
        expect(state.highlight?.added).toHaveLength(2);
        const turnId = (state.entries[3] as { turnId: string }).turnId;
        expect(state.turns[turnId]?.edgesAdded).toBe(1);

        // Undo the whole turn in one step; the undo itself is undoable.
        state.undoTurn(turnId);
        expect(useFlow.getState().nodes).toHaveLength(0);
        expect(useAgentChat.getState().turns[turnId]?.undone).toBe(true);
        useFlow.getState().undo();
        expect(useFlow.getState().nodes).toHaveLength(2);
    });

    it("asks for the key on 428 and retries the same turn", async () => {
        mockRoute([
            new Response(
                JSON.stringify({
                    error: "missing_key",
                    envKey: "DEEPSEEK_API_KEY",
                    pluginId: "tongflow-api-deepseek",
                }),
                { status: 428 },
            ),
            sse([
                {
                    type: "message",
                    message: { role: "assistant", content: "Hi." },
                    finishReason: "stop",
                },
            ]),
        ]);

        await useAgentChat.getState().send("hello");
        let state = useAgentChat.getState();
        expect(state.missingKey).toBe("DEEPSEEK_API_KEY");
        expect(state.entries.at(-1)).toMatchObject({
            kind: "error",
            code: "missing_key",
            retryable: true,
        });

        await state.retry();
        state = useAgentChat.getState();
        expect(state.missingKey).toBeNull();
        expect(state.entries.map((e) => e.kind)).toEqual(["user", "assistant"]);
        expect(requests[1]?.messages).toEqual(requests[0]?.messages);
    });

    it("clears streamed text when the route retries an empty turn", async () => {
        mockRoute([
            sse([
                { type: "text_delta", text: "partial" },
                { type: "retry" },
                { type: "text_delta", text: "Final." },
                {
                    type: "message",
                    message: { role: "assistant", content: "Final." },
                    finishReason: "stop",
                },
            ]),
        ]);
        await useAgentChat.getState().send("hi");
        expect(useAgentChat.getState().entries.at(-1)).toEqual({
            kind: "assistant",
            text: "Final.",
        });
    });

    it("starts a new conversation when the channel changes", async () => {
        mockRoute([
            sse([
                {
                    type: "message",
                    message: { role: "assistant", content: "Hi." },
                    finishReason: "stop",
                },
            ]),
        ]);
        await useAgentChat.getState().send("hi");
        useAgentChat.getState().setChannel("tongflow-api-deepseek", "other");
        expect(useAgentChat.getState().entries).toHaveLength(2);
        useAgentChat.getState().setChannel("tongflow-router-openrouter", "x");
        expect(useAgentChat.getState().entries).toHaveLength(0);
        expect(useAgentChat.getState().wire).toHaveLength(0);
    });
});
