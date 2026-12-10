/**
 * App snapshots: what publishing a workflow as an App freezes, and how one
 * run of that App turns the frozen workflow plus the link holder's inputs
 * into the executable the engine runs.
 *
 * Inputs and exposed parameters are baked into a per-run copy of the
 * executable (data-node `staticData`, executable `config` bindings) instead
 * of riding the engine's `inputs` map, so every runner (local engine, cloud
 * executor) runs an App task exactly like a saved workflow.
 *
 * Pure: no I/O, safe on both server and client.
 */

import type { Edge, Node } from "@xyflow/react";
import {
    type DataNode,
    type ExecutableWorkflow,
    exportWorkflow,
    getAbiNodeBySlot,
    type WorkflowOutput,
    WorkflowParser,
} from "tongflow";

export const APP_SNAPSHOT_VERSION = 1;

/** A data node's value: what a field holds and what a run bakes in. */
export interface AppFieldValue {
    texts?: string[];
    fileKeys?: string[];
}

/** One input the link holder fills: an unlocked level-0 data node. */
export interface AppField {
    /** Data node id; the key of this field in a run's `inputs`. */
    key: string;
    /** Canvas node type (`imageNode`, `addImageNode`, …). */
    nodeType: string;
    dataType: DataNode["dataType"];
    label?: string;
    /** The node's comment, shown as the field's "?" help. */
    comment?: string;
    /** No prefilled value: the run needs one. */
    required: boolean;
    /** The value the author left on the canvas; used when the run sends none. */
    defaultValue?: AppFieldValue;
}

export type AppParamType = "string" | "number" | "integer" | "boolean";

/** An executable-node parameter the author chose to expose. */
export interface AppParamRef {
    nodeId: string;
    field: string;
}

export interface AppParam extends AppParamRef {
    /** `<nodeId>.<field>`; the key of this parameter in a run's `params`. */
    key: string;
    nodeType: string;
    /** ABI slot of the node; with `field`, names the parameter. */
    feature: string;
    nodeLabel?: string;
    type: AppParamType;
    /** The value set on the canvas; used when the run sends none. */
    defaultValue?: unknown;
}

export interface AppOutput {
    name: string;
    nodeId: string;
    type: WorkflowOutput["type"];
    label?: string;
}

/** One executable node, for the run's progress steps. */
export interface AppStep {
    nodeId: string;
    nodeType: string;
    label?: string;
}

export interface AppSnapshot {
    version: typeof APP_SNAPSHOT_VERSION;
    /** The frozen executable (no `originalFlow`). Never sent to link holders. */
    workflow: ExecutableWorkflow;
    fields: AppField[];
    params: AppParam[];
    outputs: AppOutput[];
    steps: AppStep[];
}

/** What a link holder may see: the snapshot minus the frozen workflow. */
export type AppSnapshotView = Omit<AppSnapshot, "workflow" | "version">;

export type AppSnapshotError =
    | { code: "empty" }
    | { code: "invalid" }
    | { code: "nothingToRun" }
    | { code: "invalidParam"; nodeId: string; field: string };

export function appParamKey(ref: AppParamRef): string {
    return `${ref.nodeId}.${ref.field}`;
}

const PARAM_TYPES = new Set<string>(["string", "number", "integer", "boolean"]);

/**
 * The scalar ABI fields of an executable node that are not wired to another
 * node — the ones an author may expose. Model choice and advanced parameters
 * are not ABI fields and never qualify.
 */
export function exposableParamFields(
    workflow: ExecutableWorkflow,
    nodeId: string,
): { field: string; type: AppParamType }[] {
    const node = workflow.executableNodes.find((n) => n.id === nodeId);
    if (!node) return [];
    const inputs = getAbiNodeBySlot(node.feature)?.inputs as
        | { properties?: Record<string, unknown> }
        | undefined;
    const props = inputs?.properties ?? {};
    const out: { field: string; type: AppParamType }[] = [];
    for (const [field, schema] of Object.entries(props)) {
        const type = (schema as { type?: unknown }).type;
        if (typeof type !== "string" || !PARAM_TYPES.has(type)) continue;
        const binding = node.bindings[field];
        if (binding && binding.kind !== "config") continue;
        out.push({ field, type: type as AppParamType });
    }
    return out;
}

function nodeData(node: Node | undefined): Record<string, unknown> {
    return (node?.data as Record<string, unknown> | undefined) ?? {};
}

function cleanValue(
    value: AppFieldValue | undefined,
): AppFieldValue | undefined {
    if (!value) return undefined;
    const texts = value.texts?.filter((t) => typeof t === "string" && t !== "");
    const fileKeys = value.fileKeys?.filter(
        (k) => typeof k === "string" && k !== "",
    );
    const out: AppFieldValue = {
        ...(texts?.length ? { texts } : {}),
        ...(fileKeys?.length ? { fileKeys } : {}),
    };
    return out.texts || out.fileKeys ? out : undefined;
}

/** Data nodes that something actually reads from. */
function consumedDataNodeIds(workflow: ExecutableWorkflow): Set<string> {
    const ids = new Set<string>();
    for (const n of workflow.executableNodes) {
        for (const b of Object.values(n.bindings)) {
            if (b.kind !== "handle") continue;
            for (const s of b.sources) ids.add(s.fromNodeId);
        }
    }
    for (const e of workflow.dataNodeEdges) ids.add(e.source);
    return ids;
}

/**
 * Freeze a saved workflow (`flow` nodes/edges, plugins already filled) into
 * an App snapshot. Fields are the unlocked level-0 data nodes that feed the
 * graph, in canvas reading order; locked ones keep their value and stay
 * hidden.
 */
export function buildAppSnapshot(args: {
    nodes: Node[];
    edges: Edge[];
    name: string;
    description?: string;
    exposedParams: AppParamRef[];
}):
    | { ok: true; snapshot: AppSnapshot }
    | { ok: false; error: AppSnapshotError } {
    const { nodes, edges } = args;
    if (nodes.length === 0) return { ok: false, error: { code: "empty" } };
    if (!new WorkflowParser({ nodes, edges }).isValid()) {
        return { ok: false, error: { code: "invalid" } };
    }

    const workflow = exportWorkflow(nodes, edges, {
        name: args.name,
        description: args.description,
        includeOriginalFlow: false,
    });
    if (workflow.executableNodes.length === 0) {
        return { ok: false, error: { code: "nothingToRun" } };
    }

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const consumed = consumedDataNodeIds(workflow);
    const position = (id: string) => byId.get(id)?.position ?? { x: 0, y: 0 };

    const fields: AppField[] = workflow.dataNodes
        .filter(
            (d) =>
                d.level === 0 &&
                consumed.has(d.id) &&
                nodeData(byId.get(d.id)).locked !== true,
        )
        .sort((a, b) => {
            const pa = position(a.id);
            const pb = position(b.id);
            return pa.y - pb.y || pa.x - pb.x;
        })
        .map((d) => {
            const defaultValue = cleanValue(d.staticData);
            return {
                key: d.id,
                nodeType: d.type,
                dataType: d.dataType,
                ...(d.label ? { label: d.label } : {}),
                ...(d.comment ? { comment: d.comment } : {}),
                required: !defaultValue,
                ...(defaultValue ? { defaultValue } : {}),
            };
        });

    const params: AppParam[] = [];
    const seen = new Set<string>();
    for (const ref of args.exposedParams) {
        const key = appParamKey(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        const node = workflow.executableNodes.find((n) => n.id === ref.nodeId);
        const spec = exposableParamFields(workflow, ref.nodeId).find(
            (f) => f.field === ref.field,
        );
        if (!node || !spec) {
            return {
                ok: false,
                error: {
                    code: "invalidParam",
                    nodeId: ref.nodeId,
                    field: ref.field,
                },
            };
        }
        const binding = node.bindings[ref.field];
        params.push({
            key,
            nodeId: node.id,
            field: ref.field,
            nodeType: node.type,
            feature: node.feature,
            ...(node.label ? { nodeLabel: node.label } : {}),
            type: spec.type,
            ...(binding?.kind === "config"
                ? { defaultValue: binding.value }
                : {}),
        });
    }

    const fieldIds = new Set(fields.map((f) => f.key));
    const outputs: AppOutput[] = workflow.outputs
        // A level-0 leaf is both a field and an output; showing it as a
        // result would just mirror the input.
        .filter((o) => !fieldIds.has(o.nodeId))
        .map((o) => {
            const label = nodeData(byId.get(o.nodeId)).label;
            return {
                name: o.name,
                nodeId: o.nodeId,
                type: o.type,
                ...(typeof label === "string" && label ? { label } : {}),
            };
        });

    const steps: AppStep[] = workflow.executableNodes.map((n) => ({
        nodeId: n.id,
        nodeType: n.type,
        ...(n.label ? { label: n.label } : {}),
    }));

    return {
        ok: true,
        snapshot: {
            version: APP_SNAPSHOT_VERSION,
            workflow,
            fields,
            params,
            outputs,
            steps,
        },
    };
}

export function appSnapshotView(snapshot: AppSnapshot): AppSnapshotView {
    const { fields, params, outputs, steps } = snapshot;
    return { fields, params, outputs, steps };
}

/** File keys a link holder may read because the snapshot shows them. */
export function appSnapshotFileKeys(snapshot: AppSnapshot): Set<string> {
    const keys = new Set<string>();
    for (const f of snapshot.fields) {
        for (const k of f.defaultValue?.fileKeys ?? []) keys.add(k);
    }
    return keys;
}

/**
 * Every file key a snapshot refers to: what it shows (field defaults) and
 * what it runs on (data nodes' frozen values, locked ones included).
 */
export function appSnapshotAllFileKeys(snapshot: AppSnapshot): Set<string> {
    const keys = appSnapshotFileKeys(snapshot);
    for (const d of snapshot.workflow.dataNodes) {
        for (const k of d.staticData?.fileKeys ?? []) keys.add(k);
    }
    return keys;
}

/**
 * The snapshot with every file key passed through `map` (both where it is
 * shown and where it runs), e.g. after its files were copied elsewhere.
 */
export function mapAppSnapshotFileKeys(
    snapshot: AppSnapshot,
    map: (key: string) => string,
): AppSnapshot {
    const next = structuredClone(snapshot);
    for (const f of next.fields) {
        if (f.defaultValue?.fileKeys) {
            f.defaultValue.fileKeys = f.defaultValue.fileKeys.map(map);
        }
    }
    for (const d of next.workflow.dataNodes) {
        if (d.staticData?.fileKeys) {
            d.staticData.fileKeys = d.staticData.fileKeys.map(map);
        }
    }
    return next;
}

/* ------------------------------------------------------------------ */
/* One run                                                             */
/* ------------------------------------------------------------------ */

/** Limits on what one run may send. */
export const APP_RUN_LIMITS = {
    valuesPerField: 20,
    textLength: 20_000,
} as const;

export interface AppRunRequest {
    inputs?: Record<string, unknown>;
    params?: Record<string, unknown>;
}

export type AppRunError =
    | { code: "unknownField"; key: string }
    | { code: "invalidField"; key: string }
    | { code: "missingField"; key: string }
    | { code: "unknownParam"; key: string }
    | { code: "invalidParam"; key: string };

function isStringArray(v: unknown): v is string[] {
    return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function readFieldValue(
    field: AppField,
    raw: unknown,
    isAllowedFileKey: (key: string) => boolean,
): AppFieldValue | "invalid" | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "object" || Array.isArray(raw)) return "invalid";
    const { texts, fileKeys, ...rest } = raw as Record<string, unknown>;
    if (Object.keys(rest).length > 0) return "invalid";
    const isText = field.dataType === "text";
    if (texts !== undefined) {
        if (!isText || !isStringArray(texts)) return "invalid";
        if (texts.length > APP_RUN_LIMITS.valuesPerField) return "invalid";
        if (texts.some((t) => t.length > APP_RUN_LIMITS.textLength)) {
            return "invalid";
        }
    }
    if (fileKeys !== undefined) {
        if (isText || !isStringArray(fileKeys)) return "invalid";
        if (fileKeys.length > APP_RUN_LIMITS.valuesPerField) return "invalid";
        if (!fileKeys.every(isAllowedFileKey)) return "invalid";
    }
    return cleanValue({
        texts: texts as string[] | undefined,
        fileKeys: fileKeys as string[] | undefined,
    });
}

function readParamValue(param: AppParam, raw: unknown): unknown | "invalid" {
    switch (param.type) {
        case "boolean":
            return typeof raw === "boolean" ? raw : "invalid";
        case "integer":
            return Number.isInteger(raw) ? raw : "invalid";
        case "number":
            return typeof raw === "number" && Number.isFinite(raw)
                ? raw
                : "invalid";
        case "string":
            return typeof raw === "string" &&
                raw.length <= APP_RUN_LIMITS.textLength
                ? raw
                : "invalid";
    }
}

/**
 * The executable one App run executes: the snapshot's workflow with the
 * link holder's field values written into the data nodes (and the data
 * nodes they pass straight into) and exposed parameters written into their
 * `config` bindings. Fields left empty keep the author's value.
 *
 * `isAllowedFileKey` decides which uploaded files a run may reference; a
 * field's own default files are always allowed.
 */
export function materializeAppRun(
    snapshot: AppSnapshot,
    request: AppRunRequest,
    isAllowedFileKey: (key: string) => boolean,
):
    | { ok: true; workflow: ExecutableWorkflow }
    | { ok: false; error: AppRunError } {
    const fieldsByKey = new Map(snapshot.fields.map((f) => [f.key, f]));
    const paramsByKey = new Map(snapshot.params.map((p) => [p.key, p]));
    const inputs = request.inputs ?? {};
    const params = request.params ?? {};

    for (const key of Object.keys(inputs)) {
        if (!fieldsByKey.has(key)) {
            return { ok: false, error: { code: "unknownField", key } };
        }
    }
    for (const key of Object.keys(params)) {
        if (!paramsByKey.has(key)) {
            return { ok: false, error: { code: "unknownParam", key } };
        }
    }

    const values = new Map<string, AppFieldValue>();
    for (const field of snapshot.fields) {
        const defaults = new Set(field.defaultValue?.fileKeys ?? []);
        const value = readFieldValue(
            field,
            inputs[field.key],
            (k) => defaults.has(k) || isAllowedFileKey(k),
        );
        if (value === "invalid") {
            return {
                ok: false,
                error: { code: "invalidField", key: field.key },
            };
        }
        if (value) values.set(field.key, value);
        else if (field.required) {
            return {
                ok: false,
                error: { code: "missingField", key: field.key },
            };
        }
    }

    const paramValues = new Map<string, unknown>();
    for (const param of snapshot.params) {
        const raw = params[param.key];
        if (raw === undefined || raw === null) continue;
        const value = readParamValue(param, raw);
        if (value === "invalid") {
            return {
                ok: false,
                error: { code: "invalidParam", key: param.key },
            };
        }
        paramValues.set(param.key, value);
    }

    const workflow = structuredClone(snapshot.workflow);
    const dataNodes = new Map(workflow.dataNodes.map((d) => [d.id, d]));

    // A data node fed by another data node (an Add node's materialized
    // child) is what consumers bind to, so the value has to flow down to it.
    const passTargets = (id: string): string[] =>
        workflow.dataNodeEdges
            .filter((e) => e.source === id && dataNodes.has(e.target))
            .map((e) => e.target);

    for (const [key, value] of values) {
        const visited = new Set<string>();
        const queue = [key];
        while (queue.length > 0) {
            const id = queue.shift() as string;
            if (visited.has(id)) continue;
            visited.add(id);
            const node = dataNodes.get(id);
            if (!node) continue;
            node.staticData = { ...value };
            queue.push(...passTargets(id));
        }
    }

    for (const param of snapshot.params) {
        if (!paramValues.has(param.key)) continue;
        const node = workflow.executableNodes.find(
            (n) => n.id === param.nodeId,
        );
        if (!node) continue;
        node.bindings[param.field] = {
            kind: "config",
            value: paramValues.get(param.key),
        };
    }

    return { ok: true, workflow };
}
