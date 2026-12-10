import Anthropic from "@anthropic-ai/sdk";
import type {
    BetaContentBlock,
    BetaContentBlockParam,
    BetaMessage,
    BetaMessageParam,
    BetaTool,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type {
    AgentAssistantMessage,
    AgentStreamEvent,
    AgentToolCall,
    AgentWireMessage,
} from "./chat-stream";
import { isRetryableStatus } from "./chat-stream";

/**
 * The side-panel agent's Anthropic channel: one turn through the official
 * SDK's Messages API instead of an OpenAI-compatible endpoint.
 *
 * The browser keeps history in the Chat Completions shape every other channel
 * uses. Converting it here keeps the agent loop provider-neutral. The one
 * thing a conversion cannot rebuild is Claude's own content (thinking blocks
 * and their signatures, fallback markers), which must go back unchanged on
 * the next turn: the assistant message carries it as `anthropic_content`, the
 * same way other providers' extra fields ride along, and it is replayed
 * verbatim.
 *
 * The panel edits history between turns (it strips the canvas digest from
 * older user messages and trims long histories), which breaks the binding of
 * later thinking blocks to their conversation. Each request therefore sets
 * `prefix_mismatch_behavior: "drop_block"`: the API drops the stale blocks
 * instead of failing with a 400, and the model re-plans without them.
 */

/** History field holding Claude's verbatim assistant content. */
export const ANTHROPIC_CONTENT_FIELD = "anthropic_content";

const MAX_TOKENS = 64_000;
const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Models with no server-side refusal fallback. */
const NO_FALLBACK_MODELS = new Set(["claude-haiku-5-5"]);
/** Effort per model; the rest run at `medium`. */
const EFFORT: Record<string, "medium" | "high"> = {
    "claude-fable-5-2": "high",
};
/** Assistant turns need at least one non-empty block. */
const EMPTY_ASSISTANT_TEXT = "(no reply)";

export interface AgentToolDef {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export function toAnthropicTools(defs: readonly AgentToolDef[]): BetaTool[] {
    return defs.map((def) => ({
        name: def.name,
        description: def.description,
        input_schema: def.parameters as BetaTool.InputSchema,
    }));
}

function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return content
            .map((part) =>
                typeof part === "object" &&
                part !== null &&
                (part as { type?: unknown }).type === "text" &&
                typeof (part as { text?: unknown }).text === "string"
                    ? (part as { text: string }).text
                    : "",
            )
            .join("");
    }
    return content == null ? "" : JSON.stringify(content);
}

/** A data URL as an inline image block; other image URLs by reference. */
function imageBlock(url: string): BetaContentBlockParam | null {
    const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/.exec(url);
    if (m) {
        return {
            type: "image",
            source: {
                type: "base64",
                media_type: m[1] as "image/png",
                data: m[2] as string,
            },
        };
    }
    return /^https?:\/\//.test(url)
        ? { type: "image", source: { type: "url", url } }
        : null;
}

function userBlocks(content: unknown): BetaContentBlockParam[] {
    const blocks: BetaContentBlockParam[] = [];
    if (Array.isArray(content)) {
        for (const part of content as Record<string, unknown>[]) {
            if (part?.type === "text" && typeof part.text === "string") {
                if (part.text) blocks.push({ type: "text", text: part.text });
            } else if (part?.type === "image_url") {
                const url = (part.image_url as { url?: unknown } | undefined)
                    ?.url;
                const block = typeof url === "string" ? imageBlock(url) : null;
                if (block) blocks.push(block);
            }
        }
    } else {
        const text = textOf(content);
        if (text) blocks.push({ type: "text", text });
    }
    return blocks;
}

function parseArguments(args: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(args || "{}");
        return typeof parsed === "object" &&
            parsed !== null &&
            !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

function assistantBlocks(m: AgentWireMessage): BetaContentBlockParam[] {
    const verbatim = m[ANTHROPIC_CONTENT_FIELD];
    if (Array.isArray(verbatim) && verbatim.length > 0) {
        // Response blocks are valid request blocks: replay them unchanged.
        return verbatim as BetaContentBlockParam[];
    }
    const blocks: BetaContentBlockParam[] = [];
    const text = textOf(m.content);
    if (text) blocks.push({ type: "text", text });
    for (const call of (m.tool_calls as AgentToolCall[] | undefined) ?? []) {
        blocks.push({
            type: "tool_use",
            id: call.id,
            name: call.function.name,
            input: parseArguments(call.function.arguments),
        });
    }
    return blocks.length > 0
        ? blocks
        : [{ type: "text", text: EMPTY_ASSISTANT_TEXT }];
}

/**
 * Chat Completions history → Messages API history. Tool results become
 * `tool_result` blocks, and consecutive user-side messages merge into one user
 * turn so parallel tool results travel together.
 */
export function toAnthropicMessages(
    messages: readonly AgentWireMessage[],
): BetaMessageParam[] {
    const out: BetaMessageParam[] = [];
    const pushUser = (blocks: BetaContentBlockParam[]) => {
        if (blocks.length === 0) return;
        const last = out.at(-1);
        if (last?.role === "user" && Array.isArray(last.content)) {
            last.content.push(...blocks);
        } else {
            out.push({ role: "user", content: blocks });
        }
    };
    for (const m of messages) {
        if (m.role === "user") {
            pushUser(userBlocks(m.content));
        } else if (m.role === "tool") {
            pushUser([
                {
                    type: "tool_result",
                    tool_use_id: String(m.tool_call_id ?? ""),
                    content: textOf(m.content) || "(empty)",
                },
            ]);
        } else if (m.role === "assistant") {
            out.push({ role: "assistant", content: assistantBlocks(m) });
        }
    }
    return out;
}

/** Messages API response → the assistant message the panel stores. */
export function fromAnthropicMessage(
    message: Pick<BetaMessage, "content">,
): AgentAssistantMessage {
    let text = "";
    const toolCalls: AgentToolCall[] = [];
    for (const block of message.content as BetaContentBlock[]) {
        if (block.type === "text") text += block.text;
        else if (block.type === "tool_use") {
            toolCalls.push({
                id: block.id,
                type: "function",
                function: {
                    name: block.name,
                    arguments: JSON.stringify(block.input ?? {}),
                },
            });
        }
    }
    return {
        role: "assistant",
        content: text || null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        [ANTHROPIC_CONTENT_FIELD]: message.content,
    };
}

const FINISH_REASONS: Record<string, string> = {
    end_turn: "stop",
    tool_use: "tool_calls",
    max_tokens: "length",
};

export interface AnthropicTurn {
    apiKey: string;
    baseUrl: string;
    /** A user-set base URL (a proxy): no server-side fallback then. */
    customBaseUrl: boolean;
    model: string;
    system?: string;
    messages: readonly AgentWireMessage[];
    tools: readonly AgentToolDef[];
    signal: AbortSignal;
}

/** The request body for one agent turn (exported for tests). */
export function anthropicTurnParams(turn: AnthropicTurn) {
    const fallback = !turn.customBaseUrl && !NO_FALLBACK_MODELS.has(turn.model);
    return {
        model: turn.model,
        max_tokens: MAX_TOKENS,
        ...(turn.system ? { system: turn.system } : {}),
        messages: toAnthropicMessages(turn.messages),
        tools: toAnthropicTools(turn.tools),
        thinking: {
            type: "adaptive" as const,
            display: "summarized" as const,
            block_binding: { prefix_mismatch_behavior: "drop_block" as const },
        },
        output_config: { effort: EFFORT[turn.model] ?? "medium" },
        betas: fallback
            ? [THINKING_BINDING_BETA, FALLBACK_BETA]
            : [THINKING_BINDING_BETA],
        ...(fallback ? { fallbacks: "default" as const } : {}),
    };
}

/**
 * Run one turn, reporting deltas and the final message through `emit`.
 * Errors before any output are thrown as `Anthropic.APIError` so the route can
 * answer with JSON; later ones are emitted as `error` events.
 */
export async function streamAnthropicTurn(
    turn: AnthropicTurn,
    emit: (event: AgentStreamEvent) => void,
): Promise<void> {
    const client = new Anthropic({
        apiKey: turn.apiKey,
        baseURL: turn.baseUrl,
    });
    const stream = client.beta.messages.stream(anthropicTurnParams(turn), {
        signal: turn.signal,
    });
    for await (const event of stream) {
        if (event.type !== "content_block_delta") continue;
        if (event.delta.type === "text_delta") {
            emit({ type: "text_delta", text: event.delta.text });
        } else if (event.delta.type === "thinking_delta") {
            emit({ type: "reasoning_delta", text: event.delta.thinking });
        }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
        const why = final.stop_details?.explanation;
        emit({
            type: "error",
            message: why
                ? `Claude declined this request: ${why}`
                : "Claude declined this request.",
            retryable: false,
        });
        return;
    }
    emit({
        type: "message",
        message: fromAnthropicMessage(final),
        finishReason: FINISH_REASONS[final.stop_reason ?? ""] ?? "stop",
    });
}

/** An SDK error as the route's `error` event / JSON fields. */
export function anthropicErrorFields(e: unknown): {
    message: string;
    status?: number;
    retryable: boolean;
} {
    if (e instanceof Anthropic.APIError && typeof e.status === "number") {
        return {
            message: e.message,
            status: e.status,
            retryable: isRetryableStatus(e.status),
        };
    }
    return {
        message: e instanceof Error ? e.message : String(e),
        retryable: true,
    };
}
