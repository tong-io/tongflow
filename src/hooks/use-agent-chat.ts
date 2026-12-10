"use client";

/**
 * Side-panel agent: panel state and the agent loop, run in the browser.
 *
 * A user turn POSTs the history to /api/agent/chat, shows the streamed text,
 * applies the model's graph-tool calls to the live canvas, appends the
 * results and POSTs again, until the model stops calling tools. The
 * assistant message from each `message` event is stored verbatim and sent
 * back unchanged (providers' reasoning fields must round-trip). The agent
 * only builds and edits; running is the user's. Nothing is persisted.
 */

import type { AgentAttachment, ToolResult } from "tongflow";
import { executeGraphTool, type FlowStore, renderCanvas } from "tongflow";
import {
    useFlow,
    usePluginsRegistryStore,
    useTaskStore,
} from "tongflow/canvas";
import { create } from "zustand";
import {
    type AgentTurnChanges,
    boundedWire,
    canUndoTurn,
    finishTurn,
    newTurnChanges,
    readAgentStream,
    recordStep,
    turnHasChanges,
    withDigest,
    withoutDigests,
} from "@/lib/agent/agent-turn";
import type {
    AgentAssistantMessage,
    AgentWireMessage,
} from "@/lib/agent/chat-stream";
import { buildAgentSystemPrompt } from "@/lib/agent/system-prompt";

/** Model calls per user turn before the loop gives up. */
export const MAX_AGENT_ROUNDS = 20;

export type AgentEntry =
    | { kind: "user"; text: string; attachments?: AgentAttachment[] }
    | { kind: "assistant"; text: string; streaming?: boolean }
    | {
          kind: "tool";
          name: string;
          args: Record<string, unknown>;
          result?: ToolResult;
      }
    | { kind: "changes"; turnId: string }
    | {
          kind: "error";
          code?: "turn_limit" | "no_model" | "missing_key";
          message: string;
          retryable?: boolean;
      };

export type AgentStatus = "idle" | "streaming" | "executing";

interface AgentChatState {
    open: boolean;
    status: AgentStatus;
    entries: AgentEntry[];
    /** History sent upstream (no system message). */
    wire: AgentWireMessage[];
    attachments: AgentAttachment[];
    pluginId: string;
    model: string;
    turns: Record<string, AgentTurnChanges>;
    /** Nodes outlined on the canvas: the latest turn's changes. */
    highlight: { added: string[]; changed: string[] } | null;
    /** The settings field to fill, after the route answered 428. */
    missingKey: string | null;

    toggle: () => void;
    setOpen: (open: boolean) => void;
    /** Switching channel starts a new conversation. */
    setChannel: (pluginId: string, model: string) => void;
    setModel: (model: string) => void;
    addAttachments: (files: Omit<AgentAttachment, "index">[]) => void;
    removeAttachment: (index: number) => void;
    send: (text: string) => Promise<void>;
    retry: () => Promise<void>;
    stop: () => void;
    newConversation: () => void;
    dismissMissingKey: () => void;
    undoTurn: (turnId: string) => void;
    showTurn: (turnId: string) => void;
}

let abortController: AbortController | null = null;
/** The turn whose edits are being recorded, kept across a retry. */
let activeTurn: AgentTurnChanges | null = null;

const flowStore = useFlow as unknown as FlowStore;

function canvasDigest(): string {
    const { nodes, edges, selectedNodes } = useFlow.getState();
    return renderCanvas(nodes, edges, {
        selectedIds: selectedNodes.map((n) => n.id),
        statusByNodeId: useTaskStore.getState().nodeExecutionStatusMap,
        maxText: 60,
    });
}

function graphState() {
    const { nodes, edges } = useFlow.getState();
    return { nodes, edges };
}

export function canUndoAgentTurn(turn: AgentTurnChanges): boolean {
    return canUndoTurn(turn, graphState());
}

export const useAgentChat = create<AgentChatState>((set, get) => {
    const append = (entry: AgentEntry) =>
        set((s) => ({ entries: [...s.entries, entry] }));

    /** Replace the last entry matching `pick`. */
    const patchLast = (
        pick: (e: AgentEntry) => boolean,
        update: (e: AgentEntry) => AgentEntry,
    ) =>
        set((s) => {
            const entries = [...s.entries];
            for (let i = entries.length - 1; i >= 0; i--) {
                const e = entries[i] as AgentEntry;
                if (pick(e)) {
                    entries[i] = update(e);
                    break;
                }
            }
            return { entries };
        });

    /** Close the recording turn: its card, its highlight, its attachments. */
    const endTurn = () => {
        const turn = activeTurn;
        activeTurn = null;
        if (!turn) return;
        set({ attachments: [] });
        finishTurn(turn, graphState());
        if (!turnHasChanges(turn)) return;
        set((s) => ({
            turns: { ...s.turns, [turn.id]: { ...turn } },
            highlight: { added: turn.added, changed: turn.changed },
            entries: [...s.entries, { kind: "changes", turnId: turn.id }],
        }));
    };

    /** One model call after another until the model stops calling tools. */
    const runLoop = async () => {
        abortController = new AbortController();
        const { signal } = abortController;
        try {
            for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
                set({ status: "streaming" });
                const { pluginId, model, wire } = get();
                const registry = usePluginsRegistryStore.getState().registry;
                const response = await fetch("/api/agent/chat", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    signal,
                    body: JSON.stringify({
                        pluginId,
                        model,
                        system: buildAgentSystemPrompt(registry),
                        messages: boundedWire(wire),
                    }),
                });

                if (!response.ok) {
                    const err = (await response.json().catch(() => ({}))) as {
                        envKey?: string;
                        message?: string;
                        error?: string;
                        retryable?: boolean;
                    };
                    if (response.status === 428 && err.envKey) {
                        set({ missingKey: err.envKey });
                        append({
                            kind: "error",
                            code: "missing_key",
                            message: err.envKey,
                            retryable: true,
                        });
                    } else {
                        append({
                            kind: "error",
                            message:
                                err.message ??
                                err.error ??
                                `HTTP ${response.status}`,
                            retryable: err.retryable ?? response.status >= 500,
                        });
                    }
                    return;
                }

                append({ kind: "assistant", text: "", streaming: true });
                const isStreaming = (e: AgentEntry) =>
                    e.kind === "assistant" && Boolean(e.streaming);
                let text = "";
                let message: AgentAssistantMessage | null = null;
                for await (const event of readAgentStream(response)) {
                    if (event.type === "text_delta") {
                        text += event.text;
                        const shown = text;
                        patchLast(isStreaming, (e) => ({ ...e, text: shown }));
                    } else if (event.type === "retry") {
                        text = "";
                        patchLast(isStreaming, (e) => ({ ...e, text: "" }));
                    } else if (event.type === "message") {
                        message = event.message;
                    } else if (event.type === "error") {
                        patchLast(isStreaming, (e) => ({
                            ...e,
                            streaming: false,
                        }));
                        append({
                            kind: "error",
                            message: event.message,
                            retryable: event.retryable,
                        });
                        return;
                    }
                }
                // Settle the bubble on the final text; drop it when empty.
                const finalText = message?.content ?? text;
                set((s) => {
                    const entries = [...s.entries];
                    for (let i = entries.length - 1; i >= 0; i--) {
                        const e = entries[i] as AgentEntry;
                        if (isStreaming(e)) {
                            if (finalText.trim()) {
                                entries[i] = {
                                    kind: "assistant",
                                    text: finalText,
                                };
                            } else entries.splice(i, 1);
                            break;
                        }
                    }
                    return { entries };
                });
                if (!message) {
                    append({
                        kind: "error",
                        message: "The stream ended without a reply.",
                        retryable: true,
                    });
                    return;
                }

                const assistant = message;
                set((s) => ({ wire: [...s.wire, assistant] }));
                const calls = assistant.tool_calls ?? [];
                if (calls.length === 0) return;

                // Apply tool calls one by one so the canvas grows step by step.
                set({ status: "executing" });
                const turn = activeTurn;
                for (const call of calls) {
                    let args: Record<string, unknown> = {};
                    let result: ToolResult;
                    try {
                        args = JSON.parse(call.function.arguments || "{}");
                    } catch {
                        args = {};
                    }
                    append({ kind: "tool", name: call.function.name, args });
                    try {
                        result = executeGraphTool(
                            flowStore,
                            call.function.name,
                            args,
                            {
                                attachments: get().attachments,
                                historySource: `agent:${turn?.id ?? "turn"}`,
                                registry:
                                    usePluginsRegistryStore.getState().registry,
                                statusByNodeId:
                                    useTaskStore.getState()
                                        .nodeExecutionStatusMap,
                                onStep: (step) => {
                                    if (turn) {
                                        recordStep(
                                            turn,
                                            step,
                                            useFlow.getState().nodes,
                                        );
                                    }
                                },
                            },
                        );
                    } catch (e) {
                        result = {
                            ok: false,
                            error: e instanceof Error ? e.message : String(e),
                        };
                    }
                    if (turn && call.function.name === "apply_graph_patch") {
                        set({
                            highlight: {
                                added: [...turn.added],
                                changed: [...turn.changed],
                            },
                        });
                    }
                    patchLast(
                        (e) => e.kind === "tool" && !e.result,
                        (e) => ({ ...e, result }) as AgentEntry,
                    );
                    set((s) => ({
                        wire: [
                            ...s.wire,
                            {
                                role: "tool",
                                tool_call_id: call.id,
                                content: JSON.stringify(result),
                            },
                        ],
                    }));
                }
            }
            append({
                kind: "error",
                code: "turn_limit",
                message: `stopped after ${MAX_AGENT_ROUNDS} rounds`,
            });
        } catch (e) {
            if ((e as Error).name !== "AbortError") {
                append({
                    kind: "error",
                    message: e instanceof Error ? e.message : String(e),
                    retryable: true,
                });
            }
        } finally {
            if (abortController?.signal === signal) abortController = null;
            set((s) => ({
                status: "idle",
                entries: s.entries
                    .filter(
                        (e) =>
                            !(
                                e.kind === "assistant" &&
                                e.streaming &&
                                !e.text.trim()
                            ),
                    )
                    .map((e) =>
                        e.kind === "assistant" && e.streaming
                            ? { kind: "assistant", text: e.text }
                            : e,
                    ),
            }));
            // A turn that can be retried keeps recording into the same card.
            const last = get().entries.at(-1);
            if (!(last?.kind === "error" && last.retryable)) endTurn();
        }
    };

    const reset = () => {
        abortController?.abort();
        abortController = null;
        activeTurn = null;
        set({
            status: "idle",
            entries: [],
            wire: [],
            attachments: [],
            turns: {},
            highlight: null,
            missingKey: null,
        });
    };

    return {
        open: false,
        status: "idle",
        entries: [],
        wire: [],
        attachments: [],
        pluginId: "",
        model: "",
        turns: {},
        highlight: null,
        missingKey: null,

        toggle: () => set((s) => ({ open: !s.open })),
        setOpen: (open) => set({ open }),

        setChannel: (pluginId, model) => {
            if (pluginId !== get().pluginId) reset();
            set({ pluginId, model });
        },
        setModel: (model) => set({ model }),

        addAttachments: (files) =>
            set((s) => ({
                attachments: [
                    ...s.attachments,
                    ...files.map((f, i) => ({
                        ...f,
                        index: s.attachments.length + i + 1,
                    })),
                ],
            })),
        removeAttachment: (index) =>
            set((s) => ({
                attachments: s.attachments
                    .filter((a) => a.index !== index)
                    .map((a, i) => ({ ...a, index: i + 1 })),
            })),

        send: async (text) => {
            const state = get();
            const trimmed = text.trim();
            if (state.status !== "idle" || !trimmed) return;
            if (!state.pluginId) return;
            if (!state.model) {
                append({ kind: "error", code: "no_model", message: "" });
                return;
            }
            const attachments = state.attachments;
            // A pending retryable turn is closed by the next message; its
            // attachments are gone, this message's stay for the whole turn.
            endTurn();
            activeTurn = newTurnChanges(
                crypto.randomUUID().slice(0, 8),
                graphState(),
            );
            const content = withDigest(trimmed, canvasDigest(), attachments);
            set((s) => ({
                highlight: null,
                missingKey: null,
                attachments,
                wire: [...withoutDigests(s.wire), { role: "user", content }],
                entries: [
                    ...s.entries,
                    {
                        kind: "user",
                        text: trimmed,
                        ...(attachments.length > 0 ? { attachments } : {}),
                    },
                ],
            }));
            await runLoop();
        },

        retry: async () => {
            const { status, entries, wire } = get();
            const last = entries.at(-1);
            if (status !== "idle" || last?.kind !== "error") return;
            if (wire.at(-1)?.role === "assistant") return;
            set({ entries: entries.slice(0, -1), missingKey: null });
            await runLoop();
        },

        stop: () => {
            abortController?.abort();
        },

        newConversation: reset,

        dismissMissingKey: () => set({ missingKey: null }),

        undoTurn: (turnId) => {
            const turn = get().turns[turnId];
            if (!turn || !canUndoTurn(turn, graphState())) return;
            const flow = useFlow.getState();
            // The undo is itself one undoable step.
            flow.commitHistory(`agent-undo:${turnId}`);
            flow.resetHistoryCoalescing();
            useFlow.setState({
                nodes: turn.before.nodes,
                edges: turn.before.edges,
            });
            set((s) => ({
                turns: { ...s.turns, [turnId]: { ...turn, undone: true } },
                highlight: null,
            }));
        },

        showTurn: (turnId) => {
            const turn = get().turns[turnId];
            if (!turn || turn.undone) return;
            set({ highlight: { added: turn.added, changed: turn.changed } });
        },
    };
});
