import type { Node } from "@xyflow/react";
import { featureForNodeType, isAbiNodeType } from "tongflow";

/**
 * Give every executable node without a `pluginId` its slot's default plugin
 * (the head of `nodePluginMap[slot]`). On a mounted canvas the node's plugin
 * resolver already did this; a graph exported right after an agent patch may
 * not have rendered yet. Returns a new array; nodes that need nothing (or
 * have no installed plugin) are returned as-is.
 */
export function fillDefaultPluginIds(
    nodes: Node[],
    nodePluginMap: Record<string, string[]> | undefined,
): Node[] {
    if (!nodePluginMap) return nodes;
    return nodes.map((node) => {
        if (!isAbiNodeType(node.type)) return node;
        const data = (node.data ?? {}) as Record<string, unknown>;
        if (typeof data.pluginId === "string" && data.pluginId.trim()) {
            return node;
        }
        const feature = featureForNodeType(node.type);
        const head = feature ? nodePluginMap[feature]?.[0] : undefined;
        return head ? { ...node, data: { ...data, pluginId: head } } : node;
    });
}

/** The plugin ids a run of `nodes` would use, in node order. */
export function runPluginIds(nodes: Node[]): string[] {
    const ids: string[] = [];
    for (const node of nodes) {
        if (!isAbiNodeType(node.type)) continue;
        const pluginId = (node.data as Record<string, unknown> | undefined)
            ?.pluginId;
        if (typeof pluginId === "string" && pluginId.trim()) {
            ids.push(pluginId);
        }
    }
    return ids;
}
