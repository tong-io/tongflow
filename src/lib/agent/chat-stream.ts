/**
 * Wire contract and stream assembly for `/api/agent/chat`.
 *
 * The agent loop runs in the browser; the route forwards one turn to an
 * OpenAI-compatible Chat Completions endpoint and streams it back. Providers
 * add their own fields to the assistant message that MUST come back unchanged
 * on the next turn or a tool loop breaks on turn two:
 *
 * - DeepSeek (thinking mode): `reasoning_content`
 * - OpenRouter reasoning models: `reasoning_details` (and `reasoning`)
 * - Gemini 3+ via the OpenAI layer: `tool_calls[i].extra_content.google.thought_signature`
 *
 * So the route rebuilds the whole assistant message from the deltas, keeping
 * every such field, and hands it to the browser in the final `message` event;
 * the browser stores it verbatim and sends it back as history.
 */

/** A chat message as sent upstream. Provider-specific fields ride along. */
export type AgentWireMessage = Record<string, unknown> & {
    role: "system" | "user" | "assistant" | "tool";
};

export interface AgentChatRequest {
    /** Plugin id picked in the panel (a key of `CHAT_ADAPTERS`). */
    pluginId: string;
    model: string;
    /** System prompt, built by the panel. */
    system?: string;
    /** History without the system message; assistant turns verbatim. */
    messages: AgentWireMessage[];
}

/** Assistant tool call as it accumulates (arguments are a JSON string). */
export interface AgentToolCall extends Record<string, unknown> {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
}

export type AgentAssistantMessage = Record<string, unknown> & {
    role: "assistant";
    content: string | null;
    tool_calls?: AgentToolCall[];
};

/** Server → browser SSE events. */
export type AgentStreamEvent =
    | { type: "text_delta"; text: string }
    /** Reasoning text, for a "thinking" indicator only; it is also kept in
     * the final message. */
    | { type: "reasoning_delta"; text: string }
    /** The upstream turn came back empty and is being retried once: drop
     * anything streamed so far. */
    | { type: "retry" }
    /** The complete assistant message: append to history as-is. */
    | {
          type: "message";
          message: AgentAssistantMessage;
          finishReason: string;
      }
    | {
          type: "error";
          /** The provider's own error text where there is one. */
          message: string;
          status?: number;
          /** Worth a retry button (524 / 429 / 5xx / dropped stream). */
          retryable?: boolean;
      };

/** HTTP statuses the UI should offer to retry. */
export function isRetryableStatus(status: number): boolean {
    return status === 429 || status >= 500;
}

/* ------------------------------------------------------------------ */
/* SSE parsing                                                          */
/* ------------------------------------------------------------------ */

/**
 * Incremental SSE reader: feed text chunks, get the `data:` payloads of the
 * complete events. Comment lines (OpenRouter's `: OPENROUTER PROCESSING`
 * keep-alives) and other fields are ignored; `[DONE]` is passed through.
 */
export function createSseParser(): (chunk: string) => string[] {
    let buffer = "";
    return (chunk) => {
        buffer += chunk;
        const out: string[] = [];
        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, "");
            const data = block
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).replace(/^ /, ""))
                .join("\n");
            if (data) out.push(data);
            boundary = buffer.search(/\r?\n\r?\n/);
        }
        return out;
    };
}

/* ------------------------------------------------------------------ */
/* Delta assembly                                                       */
/* ------------------------------------------------------------------ */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
    typeof v === "object" && v !== null && !Array.isArray(v);

/** Deep merge for provider extras (`extra_content`): later values win. */
function mergeObjects(target: Json, patch: Json): Json {
    const out: Json = { ...target };
    for (const [k, v] of Object.entries(patch)) {
        out[k] =
            isObject(v) && isObject(out[k])
                ? mergeObjects(out[k] as Json, v)
                : v;
    }
    return out;
}

// reasoning_details items stream in pieces; these fields are concatenated,
// everything else (type, id, format, signature, index) is overwritten.
const DETAIL_TEXT_FIELDS = new Set(["text", "summary", "data"]);

function mergeReasoningDetails(target: Json[], items: unknown[]): void {
    for (const raw of items) {
        if (!isObject(raw)) continue;
        const index = typeof raw.index === "number" ? raw.index : undefined;
        const existing =
            index === undefined
                ? undefined
                : target.find((d) => d.index === index);
        if (!existing) {
            target.push({ ...raw });
            continue;
        }
        for (const [k, v] of Object.entries(raw)) {
            if (
                DETAIL_TEXT_FIELDS.has(k) &&
                typeof v === "string" &&
                typeof existing[k] === "string"
            ) {
                existing[k] = (existing[k] as string) + v;
            } else {
                existing[k] = v;
            }
        }
    }
}

/**
 * Rebuilds one assistant message from streamed `choices[0].delta`s. Known
 * fields merge by their streaming rules; any other provider field on the
 * delta is kept too (strings concatenate, objects deep-merge).
 */
export class AssistantMessageAssembler {
    private content = "";
    private hasContent = false;
    private readonly toolCalls = new Map<number, AgentToolCall>();
    private reasoningDetails: Json[] = [];
    private extras: Json = {};

    /** Feed one delta; returns the visible text and reasoning it added. */
    push(delta: Json): { text?: string; reasoning?: string } {
        const added: { text?: string; reasoning?: string } = {};
        for (const [key, value] of Object.entries(delta)) {
            if (value === null || value === undefined || key === "role") {
                continue;
            }
            if (key === "content") {
                if (typeof value === "string" && value) {
                    this.content += value;
                    this.hasContent = true;
                    added.text = value;
                }
            } else if (key === "tool_calls" && Array.isArray(value)) {
                value.forEach((tc, position) => {
                    if (isObject(tc)) this.pushToolCall(tc, position);
                });
            } else if (key === "reasoning_details" && Array.isArray(value)) {
                mergeReasoningDetails(this.reasoningDetails, value);
            } else if (typeof value === "string") {
                const prev = this.extras[key];
                this.extras[key] =
                    typeof prev === "string" ? prev + value : value;
                if (key === "reasoning_content" || key === "reasoning") {
                    if (value) added.reasoning = value;
                }
            } else if (isObject(value)) {
                const prev = this.extras[key];
                this.extras[key] = isObject(prev)
                    ? mergeObjects(prev, value)
                    : value;
            } else {
                this.extras[key] = value;
            }
        }
        return added;
    }

    private pushToolCall(tc: Json, position: number) {
        const index = typeof tc.index === "number" ? tc.index : position;
        const call: AgentToolCall = this.toolCalls.get(index) ?? {
            id: "",
            type: "function",
            function: { name: "", arguments: "" },
        };
        for (const [k, v] of Object.entries(tc)) {
            if (k === "index" || v === null || v === undefined) continue;
            if (k === "id" && typeof v === "string" && v) {
                call.id = v;
            } else if (k === "function" && isObject(v)) {
                if (typeof v.name === "string" && v.name) {
                    call.function.name = v.name;
                }
                if (typeof v.arguments === "string") {
                    call.function.arguments += v.arguments;
                }
            } else if (k === "type") {
                // always "function"
            } else if (isObject(v)) {
                // e.g. Gemini's extra_content.google.thought_signature
                call[k] = isObject(call[k])
                    ? mergeObjects(call[k] as Json, v)
                    : v;
            } else {
                call[k] = v;
            }
        }
        this.toolCalls.set(index, call);
    }

    /** True when the turn produced neither text nor a tool call. */
    isEmpty(): boolean {
        return !this.content.trim() && this.toolCalls.size === 0;
    }

    message(): AgentAssistantMessage {
        const toolCalls = [...this.toolCalls.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, call]) => call);
        return {
            ...this.extras,
            ...(this.reasoningDetails.length > 0
                ? { reasoning_details: this.reasoningDetails }
                : {}),
            role: "assistant",
            content: this.hasContent ? this.content : null,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        };
    }
}
