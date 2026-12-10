import type { NextRequest } from "next/server";
import { TONGFLOW_TOOL_DEFS } from "tongflow";
import {
    ANTHROPIC_CONTENT_FIELD,
    anthropicErrorFields,
    streamAnthropicTurn,
} from "@/lib/agent/anthropic-chat";
import { resolveChatProvider } from "@/lib/agent/chat-adapters";
import {
    type AgentChatRequest,
    type AgentStreamEvent,
    AssistantMessageAssembler,
    createSseParser,
    isRetryableStatus,
} from "@/lib/agent/chat-stream";
import { jsonStringifyForSse } from "@/lib/json-sse";
import { loadEnvStore } from "@/lib/settings/env-store.server";

export const runtime = "nodejs";

/**
 * POST /api/agent/chat — one stateless streaming turn of the side-panel agent.
 *
 * The loop (tool execution, canvas edits, history) lives in the browser. This
 * route only adds the user's key for the picked plugin, the graph tools and
 * the system prompt, forwards to the provider's OpenAI-compatible Chat
 * Completions endpoint (Anthropic: its Messages API through the official SDK,
 * see `anthropic-chat.ts`), and re-emits the stream as `AgentStreamEvent`s. One
 * upstream fetch piped to one response keeps it Workers-compatible.
 *
 * Errors before streaming are JSON: 400 bad request / unsupported plugin,
 * 413 too large, 428 missing key (`envKey` names the settings field), 502
 * provider refused (`message` is the provider's own text, `status` its HTTP
 * status, `retryable` for 524 / 429 / 5xx).
 */

/** Total serialized request budget — the panel trims long histories. */
const MAX_BODY_BYTES = 400_000;
const MAX_MESSAGES = 120;
/** Provider error bodies are relayed, capped. */
const MAX_ERROR_CHARS = 2_000;

const TOOLS = TONGFLOW_TOOL_DEFS.map((def) => ({
    type: "function" as const,
    function: {
        name: def.name,
        description: def.description,
        parameters: def.parameters,
    },
}));

function parseRequest(raw: string): AgentChatRequest | null {
    let body: unknown;
    try {
        body = JSON.parse(raw);
    } catch {
        return null;
    }
    const b = body as Partial<AgentChatRequest>;
    if (
        typeof b.pluginId !== "string" ||
        typeof b.model !== "string" ||
        !b.model.trim() ||
        (b.system !== undefined && typeof b.system !== "string") ||
        !Array.isArray(b.messages) ||
        b.messages.length === 0 ||
        b.messages.length > MAX_MESSAGES ||
        !b.messages.every(
            (m) =>
                typeof m === "object" &&
                m !== null &&
                ["user", "assistant", "tool"].includes(
                    (m as { role?: unknown }).role as string,
                ),
        )
    ) {
        return null;
    }
    return b as AgentChatRequest;
}

/** The provider's error text: `error.message` when JSON, else the body. */
function providerErrorText(body: string, status: number): string {
    try {
        const parsed = JSON.parse(body) as {
            error?: { message?: unknown } | string;
            message?: unknown;
        };
        const err = parsed.error;
        const text =
            (typeof err === "string" && err) ||
            (typeof err === "object" &&
                typeof err?.message === "string" &&
                err.message) ||
            (typeof parsed.message === "string" && parsed.message);
        if (text) return text.slice(0, MAX_ERROR_CHARS);
    } catch {
        /* not JSON */
    }
    return (body.trim() || `HTTP ${status}`).slice(0, MAX_ERROR_CHARS);
}

export async function POST(request: NextRequest) {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) {
        return Response.json({ error: "request_too_large" }, { status: 413 });
    }
    const body = parseRequest(raw);
    if (!body) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
    }

    const env = await loadEnvStore();
    // Same rule as plugin runs: outside the managed cloud a key may come from
    // the shell environment; in managed mode only the user's stored keys count.
    const managed = process.env.NEXT_PUBLIC_MANAGED_PLUGINS === "1";
    const resolved = resolveChatProvider(
        body.pluginId,
        (key) => env[key]?.trim() || (managed ? undefined : process.env[key]),
    );
    if (!resolved.ok) {
        return resolved.error === "missing_key"
            ? Response.json(
                  {
                      error: "missing_key",
                      envKey: resolved.envKey,
                      pluginId: body.pluginId,
                  },
                  { status: 428 },
              )
            : Response.json({ error: resolved.error }, { status: 400 });
    }

    if (resolved.protocol === "anthropic") {
        return anthropicResponse(body, resolved, request);
    }

    const upstreamBody = JSON.stringify({
        model: body.model,
        stream: true,
        messages: [
            ...(body.system ? [{ role: "system", content: body.system }] : []),
            // Claude's verbatim content only means something to Anthropic.
            ...body.messages.map((m) => {
                if (!(ANTHROPIC_CONTENT_FIELD in m)) return m;
                const { [ANTHROPIC_CONTENT_FIELD]: _claude, ...rest } = m;
                return rest;
            }),
        ],
        tools: TOOLS,
        tool_choice: "auto",
    });
    const callUpstream = () =>
        fetch(resolved.url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "text/event-stream",
                Authorization: `Bearer ${resolved.apiKey}`,
            },
            body: upstreamBody,
            signal: request.signal,
        });

    // Errors before the first byte go back as JSON so the panel can show the
    // provider's own message.
    let upstream: Response;
    try {
        upstream = await callUpstream();
    } catch (e) {
        if (request.signal.aborted) return new Response(null, { status: 499 });
        return Response.json(
            {
                error: "upstream_error",
                message: e instanceof Error ? e.message : String(e),
                retryable: true,
            },
            { status: 502 },
        );
    }
    if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => "");
        return Response.json(
            {
                error: "upstream_error",
                status: upstream.status,
                message: providerErrorText(text, upstream.status),
                retryable: isRetryableStatus(upstream.status),
            },
            { status: 502 },
        );
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            let closed = false;
            const close = () => {
                if (closed) return;
                closed = true;
                try {
                    controller.close();
                } catch {
                    /* already closed */
                }
            };
            const emit = (event: AgentStreamEvent) => {
                if (closed) return;
                controller.enqueue(
                    encoder.encode(`data: ${jsonStringifyForSse(event)}\n\n`),
                );
            };
            request.signal.addEventListener("abort", close);

            /** Streams one upstream response; returns null on a stream error. */
            const pump = async (
                response: Response,
            ): Promise<{
                assembler: AssistantMessageAssembler;
                finishReason: string;
            } | null> => {
                const assembler = new AssistantMessageAssembler();
                const parse = createSseParser();
                const decoder = new TextDecoder();
                const reader = (
                    response.body as ReadableStream<Uint8Array>
                ).getReader();
                let finishReason = "stop";
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done || closed) break;
                    for (const data of parse(
                        decoder.decode(value, { stream: true }),
                    )) {
                        if (data === "[DONE]") continue;
                        let chunk: {
                            choices?: {
                                delta?: Record<string, unknown>;
                                finish_reason?: string | null;
                            }[];
                            error?: { message?: string; code?: number };
                        };
                        try {
                            chunk = JSON.parse(data);
                        } catch {
                            continue;
                        }
                        // OpenRouter reports mid-stream failures as an event
                        // under an HTTP 200.
                        if (chunk.error) {
                            const status =
                                typeof chunk.error.code === "number"
                                    ? chunk.error.code
                                    : undefined;
                            emit({
                                type: "error",
                                message:
                                    chunk.error.message ??
                                    JSON.stringify(chunk.error),
                                ...(status ? { status } : {}),
                                retryable: status
                                    ? isRetryableStatus(status)
                                    : true,
                            });
                            return null;
                        }
                        // Some gateways send chunks with empty `choices`.
                        const choice = chunk.choices?.[0];
                        if (!choice) continue;
                        if (choice.delta) {
                            const added = assembler.push(choice.delta);
                            if (added.text) {
                                emit({ type: "text_delta", text: added.text });
                            }
                            if (added.reasoning) {
                                emit({
                                    type: "reasoning_delta",
                                    text: added.reasoning,
                                });
                            }
                        }
                        if (choice.finish_reason) {
                            finishReason = choice.finish_reason;
                        }
                    }
                }
                return { assembler, finishReason };
            };

            try {
                let result = await pump(upstream);
                // Some gateways intermittently answer with nothing at all;
                // retry such a turn once, as the plugins do.
                if (result?.assembler.isEmpty() && !closed) {
                    emit({ type: "retry" });
                    const again = await callUpstream();
                    if (!again.ok || !again.body) {
                        const text = await again.text().catch(() => "");
                        emit({
                            type: "error",
                            status: again.status,
                            message: providerErrorText(text, again.status),
                            retryable: isRetryableStatus(again.status),
                        });
                        result = null;
                    } else {
                        result = await pump(again);
                    }
                }
                if (result) {
                    emit({
                        type: "message",
                        message: result.assembler.message(),
                        finishReason: result.finishReason,
                    });
                }
            } catch (e) {
                if (!request.signal.aborted) {
                    emit({
                        type: "error",
                        message: e instanceof Error ? e.message : String(e),
                        retryable: true,
                    });
                }
            } finally {
                close();
            }
        },
    });

    return new Response(stream, { headers: SSE_HEADERS });
}

const SSE_HEADERS = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
};

/** One turn on the Anthropic channel; every failure is an `error` event. */
function anthropicResponse(
    body: AgentChatRequest,
    resolved: { url: string; apiKey: string; customBaseUrl?: boolean },
    request: NextRequest,
): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            let closed = false;
            const close = () => {
                if (closed) return;
                closed = true;
                try {
                    controller.close();
                } catch {
                    /* already closed */
                }
            };
            const emit = (event: AgentStreamEvent) => {
                if (closed) return;
                controller.enqueue(
                    encoder.encode(`data: ${jsonStringifyForSse(event)}\n\n`),
                );
            };
            request.signal.addEventListener("abort", close);
            try {
                await streamAnthropicTurn(
                    {
                        apiKey: resolved.apiKey,
                        baseUrl: resolved.url,
                        customBaseUrl: Boolean(resolved.customBaseUrl),
                        model: body.model,
                        system: body.system,
                        messages: body.messages,
                        tools: TONGFLOW_TOOL_DEFS,
                        signal: request.signal,
                    },
                    emit,
                );
            } catch (e) {
                if (!request.signal.aborted) {
                    emit({ type: "error", ...anthropicErrorFields(e) });
                }
            } finally {
                close();
            }
        },
    });
    return new Response(stream, { headers: SSE_HEADERS });
}
