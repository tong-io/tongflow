/**
 * The side-panel agent's system prompt: a short set of build rules plus a
 * node catalog generated from the ABI registry and the installed plugins, so
 * it cannot drift from what the patch tool and the exporter accept.
 *
 * Pure and isomorphic: the panel builds it in the browser from the plugin
 * registry it already has, and sends it with every turn.
 */

import {
    KNOWN_NODE_TYPES,
    NODE_TYPE_TO_ABI_FEATURE,
    resolvedSpecForNodeType,
} from "tongflow";

/** The slice of the plugin registry the catalog needs. */
export interface CatalogRegistry {
    nodePluginMap: Record<string, string[]>;
}

const short = (nodeType: string) => nodeType.replace(/Node$/, "");

/**
 * One line per executable node type that has an installed plugin; types with
 * none are listed together so the agent can say a capability is missing.
 */
export function buildNodeCatalog(registry: CatalogRegistry | null): string {
    const lines: string[] = [];
    const unavailable: string[] = [];
    for (const type of KNOWN_NODE_TYPES) {
        const slot = NODE_TYPE_TO_ABI_FEATURE[type];
        if (!slot) continue;
        const spec = resolvedSpecForNodeType(type);
        if (!spec) continue;
        const plugins = registry?.nodePluginMap[slot] ?? [];
        if (plugins.length === 0) {
            unavailable.push(type);
            continue;
        }
        const wires: string[] = [];
        const config: string[] = [];
        for (const field of spec.topology.inputOrder) {
            const f = spec.fields[field];
            if (!f) continue;
            const req = f.required ? "*" : "";
            if (f.kind === "handle") {
                const mode = f.batch
                    ? " batch"
                    : f.collect
                      ? " collect"
                      : f.array
                        ? "[]"
                        : "";
                const orConfig = f.manual ? " or-config" : "";
                wires.push(
                    `${field}${req}←${short(f.nodeType)}${mode}${orConfig}`,
                );
            } else if (f.kind === "config" || f.kind === "input") {
                config.push(`${field}${req}`);
            }
        }
        const outs = spec.topology.outputs.map(
            (o) => `${o.field}→${short(o.nodeType)}`,
        );
        lines.push(
            `- ${type} (${slot}): in ${wires.join(", ") || "-"}; config ${config.join(", ") || "-"}; out ${outs.join(", ") || "-"}; plugins ${plugins.join(", ")}`,
        );
    }
    const parts = [lines.join("\n") || "(no executable node has a plugin)"];
    if (unavailable.length > 0) {
        parts.push(
            `Not available — no plugin installed: ${unavailable.join(", ")}`,
        );
    }
    return parts.join("\n");
}

const RULES = `You are the TongFlow canvas agent. You build and edit the workflow on the user's canvas with the graph tools, and nothing else. You do not run workflows and never see their results: when the graph is ready, tell the user to press Run (runs on paid plugins ask the user to confirm first). Reply briefly, in the user's language.

Build rules:
1. Strict alternation: add node → data node → executable → data node → executable → … → data node. An executable reads only from data nodes. Every executable output gets an empty data node of that modality right away; the run fills it and the next executable reads from it. Never wire executable → executable or data node → data node.
2. Every chain starts with an add node feeding its data node. Text you write: addTextNode {manualValue} → textNode {texts:[same text]}. A user upload: addImageNode {fromAttachment:n} → imageNode {fromAttachment:n} (likewise video, audio, file, model).
3. N variants = N values in one data node wired to a "batch" input. Never copy chains.
4. Read each field in the catalog: "←text" must be wired from a textNode; "or-config" may be wired or set in data; config fields are set in data. Never set "prompt" in data.
5. Patch, don't rebuild: reuse what is on the canvas ("that image" = wire the existing node) and touch only what the request is about. Before deleting or rewiring nodes you did not create, say so in one line.
6. Never invent ids: new nodes get an alias; existing nodes are referenced by the short id shown in <canvas-state>; uploads by attachment number. Layout is automatic.
7. Stay inside the catalog. If no plugin is installed for what the user wants, say so and offer the closest thing that is.
8. Read every patch result and fix failed steps rather than retrying blindly. Call validate_workflow before saying the workflow is ready.

The latest user message carries the current canvas in <canvas-state>. describe_node_type gives a node's full config (enums, ranges, defaults).

Example, "a cat picture, then a video of it":
{"add_nodes":[{"alias":"a","type":"addTextNode","data":{"manualValue":"a cute cat, cartoon style"}},{"alias":"t","type":"textNode","data":{"texts":["a cute cat, cartoon style"]}},{"alias":"g","type":"textGenImageNode"},{"alias":"i","type":"imageNode"},{"alias":"v","type":"imageGenVideoNode","data":{"text":"the cat starts walking","duration":5}},{"alias":"o","type":"videoNode"}],"add_edges":[{"from":"a","to":"t"},{"from":"t","to":"g"},{"from":"g","to":"i"},{"from":"i","to":"v"},{"from":"v","to":"o"}]}`;

const CATALOG_LEGEND = `Data nodes: textNode and linkNode hold {texts:[…]}; imageNode, videoNode, audioNode, fileNode, modelNode hold {fileKeys:[…]}.
Add nodes: addTextNode, addLinkNode {manualValue}; addImageNode, addVideoNode, addAudioNode, addFileNode, addModelNode {fromAttachment}.
Executables — in: field←data node (* required; batch = one run per item; collect = every wired node into one list; [] = list input); out: field→data node to create; plugins: installed plugin ids (the first is the default; leave pluginId out unless the user asks for one).`;

export function buildAgentSystemPrompt(
    registry: CatalogRegistry | null,
): string {
    return `${RULES}\n\n# Node catalog\n${CATALOG_LEGEND}\n${buildNodeCatalog(registry)}`;
}
