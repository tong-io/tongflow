/**
 * Pure pieces of the side-panel agent loop: the canvas digest riding on the
 * latest user message, history trimming, the per-turn change record behind
 * the canvas highlights and the "this turn" card, and SSE reading.
 */

import type { Edge, Node } from "@xyflow/react";
import type { AgentAttachment, PatchStepResult } from "tongflow";
import { resolveNodeRef } from "tongflow";
import {
    type AgentStreamEvent,
    type AgentWireMessage,
    createSseParser,
} from "./chat-stream";

/* ------------------------------------------------------------------ */
/* Canvas digest                                                        */
/* ------------------------------------------------------------------ */

const DIGEST_OPEN = "\n\n<canvas-state>\n";
const DIGEST_CLOSE = "\n</canvas-state>";

/** Drop the digest from an older user message so stale snapshots don't pile up. */
export function stripDigest(content: string): string {
    const at = content.indexOf(DIGEST_OPEN);
    return at >= 0 ? content.slice(0, at) : content;
}

export function withDigest(
    text: string,
    canvas: string,
    attachments: readonly AgentAttachment[],
): string {
    const files =
        attachments.length > 0
            ? `\nattachments:\n${attachments
                  .map(
                      (a) =>
                          `  #${a.index} ${a.modality} "${a.name}" (${a.mime})`,
                  )
                  .join("\n")}`
            : "";
    return `${text}${DIGEST_OPEN}${canvas}${files}${DIGEST_CLOSE}`;
}

/** History with every user message's digest removed. */
export function withoutDigests(wire: AgentWireMessage[]): AgentWireMessage[] {
    return wire.map((m) =>
        m.role === "user" && typeof m.content === "string"
            ? { ...m, content: stripDigest(m.content) }
            : m,
    );
}

/* ------------------------------------------------------------------ */
/* History trimming                                                     */
/* ------------------------------------------------------------------ */

export const MAX_WIRE_MESSAGES = 60;
/** Well under the route's 400 KB body cap, leaving room for the prompt. */
export const MAX_WIRE_CHARS = 250_000;

/**
 * Drop the oldest exchanges until the history fits. Cuts only at a user
 * message, so an assistant turn is never separated from its tool results and
 * the history always opens with the user.
 */
export function boundedWire(
    wire: AgentWireMessage[],
    maxMessages = MAX_WIRE_MESSAGES,
    maxChars = MAX_WIRE_CHARS,
): AgentWireMessage[] {
    const size = (list: AgentWireMessage[]) => JSON.stringify(list).length;
    let start = 0;
    while (
        start < wire.length - 1 &&
        (wire.length - start > maxMessages ||
            size(wire.slice(start)) > maxChars)
    ) {
        let next = start + 1;
        while (next < wire.length && wire[next]?.role !== "user") next++;
        // No later user message to cut at: keep the current exchange whole.
        if (next >= wire.length) break;
        start = next;
    }
    return start === 0 ? wire : wire.slice(start);
}

/* ------------------------------------------------------------------ */
/* Per-turn changes                                                     */
/* ------------------------------------------------------------------ */

export interface GraphState {
    nodes: Node[];
    edges: Edge[];
}

/** What one user turn did to the canvas. */
export interface AgentTurnChanges {
    id: string;
    /** Nodes created this turn (green on the canvas). */
    added: string[];
    /** Existing nodes whose data this turn changed (amber). */
    changed: string[];
    removed: number;
    edgesAdded: number;
    /** The canvas before the turn's first edit: what "undo turn" restores. */
    before: GraphState;
    /** The canvas when the turn ended. */
    after?: GraphState;
    undone?: boolean;
}

export function newTurnChanges(
    id: string,
    before: GraphState,
): AgentTurnChanges {
    return { id, added: [], changed: [], removed: 0, edgesAdded: 0, before };
}

/** Fold one successful patch step into the turn's nodes. */
export function recordStep(
    turn: AgentTurnChanges,
    step: PatchStepResult,
    nodesAfter: Node[],
): void {
    if (!step.ok) return;
    switch (step.op) {
        case "add_node":
            if (step.nodeId && !turn.added.includes(step.nodeId)) {
                turn.added.push(step.nodeId);
            }
            break;
        case "update_node": {
            const { id } = resolveNodeRef(step.ref, nodesAfter);
            if (id && !turn.added.includes(id) && !turn.changed.includes(id)) {
                turn.changed.push(id);
            }
            break;
        }
    }
}

/**
 * Close the record against the final canvas: drop nodes removed later in the
 * same turn, and count edges and removals by diff (a node and its incoming
 * edge are often created together, so steps alone undercount edges).
 */
export function finishTurn(turn: AgentTurnChanges, after: GraphState): void {
    const alive = new Set(after.nodes.map((n) => n.id));
    turn.added = turn.added.filter((id) => alive.has(id));
    turn.changed = turn.changed.filter((id) => alive.has(id));
    const edgesBefore = new Set(turn.before.edges.map((e) => e.id));
    turn.edgesAdded = after.edges.filter((e) => !edgesBefore.has(e.id)).length;
    turn.removed = turn.before.nodes.filter((n) => !alive.has(n.id)).length;
    turn.after = after;
}

export function turnHasChanges(turn: AgentTurnChanges): boolean {
    return (
        turn.added.length > 0 ||
        turn.changed.length > 0 ||
        turn.removed > 0 ||
        turn.edgesAdded > 0
    );
}

const idsOf = (items: { id: string }[]) =>
    items
        .map((i) => i.id)
        .sort()
        .join("\n");

/**
 * "Undo turn" is offered while nobody has added or removed nodes or edges
 * since the turn ended. Data edits and layout moves don't block it: node
 * components write defaults into fresh nodes on mount, and the undo itself
 * is undoable.
 */
export function canUndoTurn(
    turn: AgentTurnChanges,
    current: GraphState,
): boolean {
    if (turn.undone || !turn.after) return false;
    return (
        idsOf(turn.after.nodes) === idsOf(current.nodes) &&
        idsOf(turn.after.edges) === idsOf(current.edges)
    );
}

/* ------------------------------------------------------------------ */
/* SSE                                                                  */
/* ------------------------------------------------------------------ */

export async function* readAgentStream(
    response: Response,
): AsyncGenerator<AgentStreamEvent> {
    const reader = response.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    const parse = createSseParser();
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const data of parse(decoder.decode(value, { stream: true }))) {
            try {
                yield JSON.parse(data) as AgentStreamEvent;
            } catch {
                // A malformed frame is skipped; the final `message` decides.
            }
        }
    }
}
