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
});
