import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStreamEvent } from "./chat-stream";

/**
 * `/api/agent/chat` driven with a stubbed env store and a stubbed upstream
 * `fetch`: what goes to the provider and what comes back to the panel.
 */

const env: Record<string, string> = {};
vi.mock("@/lib/settings/env-store.server", () => ({
    loadEnvStore: async () => env,
}));

const { POST } = await import("@/app/api/agent/chat/route");

const upstreamCalls: { url: string; init: RequestInit }[] = [];
let upstreamQueue: Response[] = [];

function sse(chunks: unknown[]): Response {
    const body = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
    return new Response(body, {
        headers: { "Content-Type": "text/event-stream" },
    });
}

function post(body: unknown): Promise<Response> {
    return POST(
        new Request("http://localhost/api/agent/chat", {
            method: "POST",
            body: JSON.stringify(body),
        }) as unknown as NextRequest,
    );
}

async function events(res: Response): Promise<AgentStreamEvent[]> {
    const text = await res.text();
    return text
        .split("\n\n")
        .filter((b) => b.startsWith("data: "))
        .map((b) => JSON.parse(b.slice(6)) as AgentStreamEvent);
}

const turn = {
    pluginId: "tongflow-api-deepseek",
    model: "deepseek-chat",
    system: "You build workflows.",
    messages: [{ role: "user", content: "hi" }],
};

beforeEach(() => {
    for (const k of Object.keys(env)) delete env[k];
    env.DEEPSEEK_API_KEY = "sk-test";
    upstreamCalls.length = 0;
    upstreamQueue = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
            upstreamCalls.push({ url, init });
            const next = upstreamQueue.shift();
            if (!next) throw new Error("no upstream response queued");
            return next;
        }),
    );
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/agent/chat", () => {
    it("forwards with key, system prompt and graph tools; returns the whole message", async () => {
        upstreamQueue.push(
            sse([
                { choices: [{ delta: { reasoning_content: "think" } }] },
                { choices: [] },
                { choices: [{ delta: { content: "On it." } }] },
                {
                    choices: [
                        {
                            delta: {
                                tool_calls: [
                                    {
                                        index: 0,
                                        id: "c1",
                                        function: {
                                            name: "read_canvas",
                                            arguments: "{}",
                                        },
                                    },
                                ],
                            },
                            finish_reason: "tool_calls",
                        },
                    ],
                },
            ]),
        );
        const res = await post(turn);
        expect(res.headers.get("Content-Type")).toContain("text/event-stream");
        const evs = await events(res);

        const call = upstreamCalls[0];
        expect(call?.url).toBe("https://api.deepseek.com/chat/completions");
        expect(
            (call?.init.headers as Record<string, string>).Authorization,
        ).toBe("Bearer sk-test");
        const sent = JSON.parse(call?.init.body as string);
        expect(sent.stream).toBe(true);
        expect(sent.messages[0]).toEqual({
            role: "system",
            content: "You build workflows.",
        });
        expect(
            sent.tools.map(
                (t: { function: { name: string } }) => t.function.name,
            ),
        ).toContain("apply_graph_patch");

        expect(evs).toEqual([
            { type: "reasoning_delta", text: "think" },
            { type: "text_delta", text: "On it." },
            {
                type: "message",
                finishReason: "tool_calls",
                message: {
                    reasoning_content: "think",
                    role: "assistant",
                    content: "On it.",
                    tool_calls: [
                        {
                            id: "c1",
                            type: "function",
                            function: { name: "read_canvas", arguments: "{}" },
                        },
                    ],
                },
            },
        ]);
    });

    it("sends history back verbatim, provider fields included", async () => {
        upstreamQueue.push(sse([{ choices: [{ delta: { content: "ok" } }] }]));
        const assistant = {
            role: "assistant",
            content: null,
            reasoning_content: "earlier thought",
            tool_calls: [
                {
                    id: "g1",
                    type: "function",
                    function: { name: "read_canvas", arguments: "{}" },
                    extra_content: { google: { thought_signature: "S" } },
                },
            ],
        };
        await events(
            await post({
                ...turn,
                messages: [
                    { role: "user", content: "hi" },
                    assistant,
                    { role: "tool", tool_call_id: "g1", content: "{}" },
                ],
            }),
        );
        const sent = JSON.parse(upstreamCalls[0]?.init.body as string);
        expect(sent.messages[2]).toEqual(assistant);
    });

    it("retries an empty turn once", async () => {
        upstreamQueue.push(sse([{ choices: [{ delta: { content: "" } }] }]));
        upstreamQueue.push(sse([{ choices: [{ delta: { content: "hi" } }] }]));
        const evs = await events(await post(turn));
        expect(upstreamCalls).toHaveLength(2);
        expect(evs.map((e) => e.type)).toEqual([
            "retry",
            "text_delta",
            "message",
        ]);
    });

    it("relays the provider's error text; 524 is retryable", async () => {
        upstreamQueue.push(
            new Response(
                JSON.stringify({ error: { message: "Model does not exist" } }),
                { status: 400 },
            ),
        );
        let res = await post(turn);
        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({
            error: "upstream_error",
            status: 400,
            message: "Model does not exist",
            retryable: false,
        });

        upstreamQueue.push(
            new Response("<html>timeout</html>", { status: 524 }),
        );
        res = await post(turn);
        expect(await res.json()).toMatchObject({
            status: 524,
            retryable: true,
        });
    });

    it("surfaces an OpenRouter mid-stream error event", async () => {
        upstreamQueue.push(
            sse([
                { choices: [{ delta: { content: "par" } }] },
                { error: { message: "Provider overloaded", code: 503 } },
            ]),
        );
        const evs = await events(await post(turn));
        expect(evs.at(-1)).toEqual({
            type: "error",
            message: "Provider overloaded",
            status: 503,
            retryable: true,
        });
        expect(evs.some((e) => e.type === "message")).toBe(false);
    });

    it("428 names the missing key; 400 for unsupported plugins and bad bodies", async () => {
        delete env.DEEPSEEK_API_KEY;
        vi.stubEnv("DEEPSEEK_API_KEY", "");
        let res = await post(turn);
        expect(res.status).toBe(428);
        expect(await res.json()).toEqual({
            error: "missing_key",
            envKey: "DEEPSEEK_API_KEY",
            pluginId: "tongflow-api-deepseek",
        });

        res = await post({ ...turn, pluginId: "tongflow-modal-qwen38" });
        expect(res.status).toBe(400);

        res = await post({
            ...turn,
            messages: [{ role: "system", content: "override" }],
        });
        expect(res.status).toBe(400);
        expect(upstreamCalls).toHaveLength(0);
        vi.unstubAllEnvs();
    });

    it("drops Claude's verbatim content before an OpenAI-compatible provider", async () => {
        upstreamQueue.push(sse([{ choices: [{ delta: { content: "ok" } }] }]));
        await events(
            await post({
                ...turn,
                messages: [
                    { role: "user", content: "hi" },
                    {
                        role: "assistant",
                        content: "hello",
                        anthropic_content: [{ type: "text", text: "hello" }],
                    },
                    { role: "user", content: "again" },
                ],
            }),
        );
        const sent = JSON.parse(upstreamCalls[0]?.init.body as string);
        expect(sent.messages[2]).toEqual({
            role: "assistant",
            content: "hello",
        });
    });
});

/** Anthropic Messages API SSE: `event:` + `data:` per event. */
function anthropicSse(events: Record<string, unknown>[]): Response {
    const body = events
        .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
        .join("");
    return new Response(body, {
        headers: { "Content-Type": "text/event-stream" },
    });
}

const claudeTurn = {
    pluginId: "tongflow-api-anthropic",
    model: "claude-opus-5-5",
    system: "You build workflows.",
    messages: [{ role: "user", content: "hi" }],
};

const thinking = {
    type: "thinking",
    thinking: "plan",
    signature: "sig",
};

function claudeToolTurn() {
    return anthropicSse([
        {
            type: "message_start",
            message: {
                id: "msg_1",
                type: "message",
                role: "assistant",
                model: "claude-opus-5-5",
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 10, output_tokens: 1 },
            },
        },
        {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "", signature: "" },
        },
        {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "plan" },
        },
        {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "sig" },
        },
        { type: "content_block_stop", index: 0 },
        {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
        },
        {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "On it." },
        },
        { type: "content_block_stop", index: 1 },
        {
            type: "content_block_start",
            index: 2,
            content_block: {
                type: "tool_use",
                id: "tu1",
                name: "read_canvas",
                input: {},
            },
        },
        {
            type: "content_block_delta",
            index: 2,
            delta: { type: "input_json_delta", partial_json: '{"depth":1}' },
        },
        { type: "content_block_stop", index: 2 },
        {
            type: "message_delta",
            delta: { stop_reason: "tool_use", stop_sequence: null },
            usage: { output_tokens: 20 },
        },
        { type: "message_stop" },
    ]);
}

describe("POST /api/agent/chat (Anthropic channel)", () => {
    beforeEach(() => {
        env.ANTHROPIC_API_KEY = "sk-ant-test";
    });

    it("streams a Claude turn through the Messages API", async () => {
        upstreamQueue.push(claudeToolTurn());
        const evs = await events(await post(claudeTurn));

        const call = upstreamCalls[0];
        expect(String(call?.url)).toBe("https://api.anthropic.com/v1/messages");
        const headers = new Headers(call?.init.headers);
        expect(headers.get("authorization")).toBe("Bearer sk-ant-test");
        expect(headers.get("anthropic-beta")).toContain(
            "thinking-binding-controls-2026-08-01",
        );
        const sent = JSON.parse(call?.init.body as string);
        expect(sent).toMatchObject({
            model: "claude-opus-5-5",
            stream: true,
            system: "You build workflows.",
            messages: [
                { role: "user", content: [{ type: "text", text: "hi" }] },
            ],
            thinking: {
                type: "adaptive",
                display: "summarized",
                block_binding: { prefix_mismatch_behavior: "drop_block" },
            },
            fallbacks: "default",
        });
        expect(sent.tools.map((t: { name: string }) => t.name)).toContain(
            "apply_graph_patch",
        );

        expect(evs).toEqual([
            { type: "reasoning_delta", text: "plan" },
            { type: "text_delta", text: "On it." },
            {
                type: "message",
                finishReason: "tool_calls",
                message: {
                    role: "assistant",
                    content: "On it.",
                    tool_calls: [
                        {
                            id: "tu1",
                            type: "function",
                            function: {
                                name: "read_canvas",
                                arguments: '{"depth":1}',
                            },
                        },
                    ],
                    anthropic_content: [
                        thinking,
                        { type: "text", text: "On it." },
                        {
                            type: "tool_use",
                            id: "tu1",
                            name: "read_canvas",
                            input: { depth: 1 },
                        },
                    ],
                },
            },
        ]);
    });

    it("replays Claude's own content and sends tool results as one user turn", async () => {
        upstreamQueue.push(claudeToolTurn());
        const content = [
            thinking,
            { type: "tool_use", id: "a", name: "read_canvas", input: {} },
            { type: "tool_use", id: "b", name: "read_canvas", input: {} },
        ];
        await events(
            await post({
                ...claudeTurn,
                messages: [
                    { role: "user", content: "hi" },
                    {
                        role: "assistant",
                        content: null,
                        tool_calls: [],
                        anthropic_content: content,
                    },
                    { role: "tool", tool_call_id: "a", content: "{}" },
                    { role: "tool", tool_call_id: "b", content: "[]" },
                ],
            }),
        );
        const sent = JSON.parse(upstreamCalls[0]?.init.body as string);
        expect(sent.messages.slice(1)).toEqual([
            { role: "assistant", content },
            {
                role: "user",
                content: [
                    { type: "tool_result", tool_use_id: "a", content: "{}" },
                    { type: "tool_result", tool_use_id: "b", content: "[]" },
                ],
            },
        ]);
    });

    it("skips the server-side fallback behind a custom base URL", async () => {
        env.ANTHROPIC_BASE_URL = "https://proxy.example/";
        upstreamQueue.push(claudeToolTurn());
        await events(await post(claudeTurn));
        const call = upstreamCalls[0];
        expect(String(call?.url)).toBe("https://proxy.example/v1/messages");
        const sent = JSON.parse(call?.init.body as string);
        expect(sent.fallbacks).toBeUndefined();
        expect(new Headers(call?.init.headers).get("anthropic-beta")).toBe(
            "thinking-binding-controls-2026-08-01",
        );
    });

    it("turns an API error into an error event", async () => {
        upstreamQueue.push(
            new Response(
                JSON.stringify({
                    type: "error",
                    error: {
                        type: "authentication_error",
                        message: "invalid x-api-key",
                    },
                }),
                {
                    status: 401,
                    headers: { "Content-Type": "application/json" },
                },
            ),
        );
        const evs = await events(await post(claudeTurn));
        expect(evs).toHaveLength(1);
        expect(evs[0]).toMatchObject({
            type: "error",
            status: 401,
            retryable: false,
        });
        expect((evs[0] as { message: string }).message).toContain(
            "invalid x-api-key",
        );
    });

    it("428 names ANTHROPIC_API_KEY when unset", async () => {
        delete env.ANTHROPIC_API_KEY;
        vi.stubEnv("ANTHROPIC_API_KEY", "");
        const res = await post(claudeTurn);
        expect(res.status).toBe(428);
        expect(await res.json()).toMatchObject({
            envKey: "ANTHROPIC_API_KEY",
        });
        vi.unstubAllEnvs();
    });
});
