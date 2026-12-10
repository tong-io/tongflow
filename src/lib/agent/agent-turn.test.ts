import type { Edge, Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
    boundedWire,
    canUndoTurn,
    finishTurn,
    newTurnChanges,
    readAgentStream,
    recordStep,
    stripDigest,
    turnHasChanges,
    withDigest,
    withoutDigests,
} from "./agent-turn";
import type { AgentWireMessage } from "./chat-stream";

const node = (id: string, data: Record<string, unknown> = {}): Node => ({
    id,
    type: "textNode",
    position: { x: 0, y: 0 },
    data,
});
const edge = (id: string): Edge => ({ id, source: "a", target: "b" });

describe("canvas digest", () => {
    it("rides on the message and strips cleanly", () => {
        const content = withDigest("make a cat", "canvas: empty", [
            {
                index: 1,
                fileKey: "k",
                url: "u",
                name: "cat.png",
                mime: "image/png",
                modality: "imageNode",
                addNodeType: "addImageNode",
            },
        ]);
        expect(content).toContain("<canvas-state>");
        expect(content).toContain('#1 imageNode "cat.png" (image/png)');
        expect(stripDigest(content)).toBe("make a cat");
    });

    it("strips old digests from user messages only", () => {
        const wire: AgentWireMessage[] = [
            { role: "user", content: withDigest("hi", "canvas: empty", []) },
            { role: "assistant", content: "ok" },
        ];
        expect(withoutDigests(wire)).toEqual([
            { role: "user", content: "hi" },
            { role: "assistant", content: "ok" },
        ]);
    });
});

describe("boundedWire", () => {
    const exchange = (n: number): AgentWireMessage[] => [
        { role: "user", content: `u${n}` },
        {
            role: "assistant",
            content: null,
            tool_calls: [
                {
                    id: `c${n}`,
                    type: "function",
                    function: { name: "read_canvas", arguments: "{}" },
                },
            ],
        },
        { role: "tool", tool_call_id: `c${n}`, content: "{}" },
        { role: "assistant", content: `a${n}` },
    ];

    it("leaves short histories alone", () => {
        const wire = exchange(1);
        expect(boundedWire(wire, 10)).toBe(wire);
    });

    it("drops whole exchanges and always starts with the user", () => {
        const wire = [...exchange(1), ...exchange(2), ...exchange(3)];
        const out = boundedWire(wire, 6);
        expect(out[0]).toEqual({ role: "user", content: "u3" });
        expect(out).toHaveLength(4);
    });

    it("keeps the latest exchange even when it alone is too big", () => {
        const wire = [...exchange(1), ...exchange(2)];
        const out = boundedWire(wire, 2);
        expect(out[0]).toEqual({ role: "user", content: "u2" });
        expect(out).toHaveLength(4);
    });

    it("trims by size too", () => {
        const big = "x".repeat(1000);
        const wire: AgentWireMessage[] = [
            { role: "user", content: big },
            { role: "assistant", content: big },
            { role: "user", content: "short" },
        ];
        expect(boundedWire(wire, 100, 500)).toEqual([
            { role: "user", content: "short" },
        ]);
    });
});

describe("turn changes", () => {
    it("records added and edited nodes from the patch steps", () => {
        const before = { nodes: [node("n1aaaaaaaa")], edges: [] };
        const turn = newTurnChanges("t1", before);
        const after = [node("n1aaaaaaaa"), node("n2bbbbbbbb")];
        recordStep(
            turn,
            { op: "add_node", ref: "x", ok: true, nodeId: "n2bbbbbbbb" },
            after,
        );
        recordStep(
            turn,
            { op: "update_node", ref: "n1aaaaaa", ok: true },
            after,
        );
        recordStep(
            turn,
            { op: "update_node", ref: "n2bbbbbbbb", ok: true },
            after,
        );
        recordStep(turn, { op: "add_node", ref: "bad", ok: false }, after);
        expect(turn.added).toEqual(["n2bbbbbbbb"]);
        // Editing a node added this turn keeps it green, not amber.
        expect(turn.changed).toEqual(["n1aaaaaaaa"]);
    });

    it("counts edges and removals by diff when the turn ends", () => {
        const turn = newTurnChanges("t1", {
            nodes: [node("keep"), node("gone"), node("edited")],
            edges: [edge("old")],
        });
        turn.added = ["a", "b"];
        turn.changed = ["edited"];
        const after = {
            nodes: [node("keep"), node("b")],
            edges: [edge("old"), edge("new1"), edge("new2")],
        };
        finishTurn(turn, after);
        // "a" was added then removed again; "edited" was removed afterwards.
        expect(turn.added).toEqual(["b"]);
        expect(turn.changed).toEqual([]);
        expect(turn.edgesAdded).toBe(2);
        expect(turn.removed).toBe(2);
        expect(turn.after).toBe(after);
        expect(turnHasChanges(turn)).toBe(true);
        expect(
            turnHasChanges(newTurnChanges("t2", { nodes: [], edges: [] })),
        ).toBe(false);
    });

    it("allows undo only while nodes and edges are the same set", () => {
        const turn = newTurnChanges("t1", { nodes: [], edges: [] });
        turn.after = { nodes: [node("a"), node("b")], edges: [edge("e1")] };
        // Data edits and reordering don't block it.
        expect(
            canUndoTurn(turn, {
                nodes: [node("b", { texts: ["x"] }), node("a")],
                edges: [edge("e1")],
            }),
        ).toBe(true);
        expect(
            canUndoTurn(turn, { nodes: [node("a")], edges: [edge("e1")] }),
        ).toBe(false);
        expect(canUndoTurn(turn, { nodes: turn.after.nodes, edges: [] })).toBe(
            false,
        );
        expect(canUndoTurn({ ...turn, undone: true }, turn.after)).toBe(false);
        expect(canUndoTurn({ ...turn, after: undefined }, turn.after)).toBe(
            false,
        );
    });
});

describe("readAgentStream", () => {
    it("yields events across chunk boundaries and skips bad frames", async () => {
        const chunks = [
            'data: {"type":"text_delta","text":"he"}\n\ndata: {"ty',
            'pe":"text_delta","text":"llo"}\n\ndata: not json\n\n',
            'data: {"type":"message","message":{"role":"assistant","content":"hello"},"finishReason":"stop"}\n\n',
        ];
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                const enc = new TextEncoder();
                for (const c of chunks) controller.enqueue(enc.encode(c));
                controller.close();
            },
        });
        const events = [];
        for await (const e of readAgentStream(new Response(body)))
            events.push(e);
        expect(events.map((e) => e.type)).toEqual([
            "text_delta",
            "text_delta",
            "message",
        ]);
    });
});
