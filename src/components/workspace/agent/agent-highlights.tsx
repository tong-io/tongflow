"use client";

import { useAgentChat } from "@/hooks/use-agent-chat";

/** CSS attribute selectors only take quoted strings; ids are uuids anyway. */
const selector = (id: string) =>
    `.react-flow__node[data-id="${id.replace(/["\\]/g, "")}"]`;

/**
 * Outlines what the agent's latest turn did: new nodes green, edited nodes
 * amber. A stylesheet keyed by node id, so node components stay untouched.
 */
export function AgentHighlights() {
    const highlight = useAgentChat((s) => s.highlight);
    if (!highlight) return null;
    const rules: string[] = [];
    if (highlight.added.length > 0) {
        rules.push(
            `${highlight.added.map(selector).join(",")}{outline:2px solid #10b981;outline-offset:3px;border-radius:12px}`,
        );
    }
    if (highlight.changed.length > 0) {
        rules.push(
            `${highlight.changed.map(selector).join(",")}{outline:2px solid #f59e0b;outline-offset:3px;border-radius:12px}`,
        );
    }
    if (rules.length === 0) return null;
    return <style>{rules.join("\n")}</style>;
}
