/**
 * The one way the app runs a whole server workflow, shared by the canvas run
 * button (smart-island) and the App view:
 *
 *   fill default plugins → paid-plugin check → save → execute → stream
 *   progress over SSE and write outputs back onto the canvas.
 *
 * The confirmation itself is UI and stays with the caller: call
 * `prepareWorkflowRun` first, show `paidPlugins` to the user, then
 * `saveWorkflowForRun` + `startWorkflowRun` once they say yes.
 *
 * There is at most one workflow run at a time (the task store holds a single
 * `workflowExecutionStatus`), so the live run is module state rather than
 * per-component refs: a run outlives whichever view started it.
 *
 * Graphs with a browser-plugin node run through the canvas's own edge runner
 * instead (see `CanvasWorkflowRunner.handles`); this module never sees them.
 */

import type { Edge, Node } from "@xyflow/react";
import {
    exportWorkflow,
    getAbiNodeBySlot,
    logger,
    NodeStatus,
    resolveAbiOutputMappings,
    TaskStatus,
    WorkflowStatus,
} from "tongflow";
import type { SSEMessage } from "tongflow/canvas";
import {
    applyResolvedOutputRoutes,
    emitSSEConnected,
    emitSSETaskMessage,
    getTaskStopUrl,
    getTaskWaitUrl,
    saveFromTask,
    useFlow,
    usePluginsRegistryStore,
    useTaskStore,
} from "tongflow/canvas";
import { saveWorkflow } from "@/lib/api/workspace";
import type { PaidPlugin } from "@/lib/plugins/plugin-billing";
import { fillDefaultPluginIds, runPluginIds } from "./fill-default-plugins";

/** Localized strings the run reports through the progress toast. */
export interface WorkflowRunMessages {
    cancelling: string;
    cancelled: string;
}

export interface PreparedWorkflowRun {
    /** The canvas nodes with every empty `pluginId` set to its slot default. */
    nodes: Node[];
    /** Paid plugins the run would use; `null` when the check itself failed. */
    paidPlugins: PaidPlugin[] | null;
}

/** Ask the server which of `pluginIds` cost the user money. */
export async function fetchPaidPlugins(
    pluginIds: string[],
): Promise<PaidPlugin[] | null> {
    if (pluginIds.length === 0) return [];
    try {
        const res = await fetch("/api/workflow/paid-plugins", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pluginIds }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { plugins } = (await res.json()) as { plugins: PaidPlugin[] };
        return plugins;
    } catch (error) {
        logger.warn("[workflow-run] Paid-plugin check failed:", error);
        return null;
    }
}

/** Steps 1–2: fill default plugins and find the paid ones to confirm. */
export async function prepareWorkflowRun(
    nodes: Node[],
): Promise<PreparedWorkflowRun> {
    const filled = fillDefaultPluginIds(
        nodes,
        usePluginsRegistryStore.getState().registry?.nodePluginMap,
    );
    return {
        nodes: filled,
        paidPlugins: await fetchPaidPlugins(runPluginIds(filled)),
    };
}

/**
 * Step 3: persist the graph (with filled plugins) and return its id. Filled
 * plugin ids are written back to the canvas without an undo entry, so what
 * the canvas shows is what ran.
 */
export async function saveWorkflowForRun(args: {
    nodes: Node[];
    edges: Edge[];
    workflowId: number | null;
    name: string;
    description: string;
}): Promise<number> {
    const { nodes, edges, workflowId, name, description } = args;
    const executable = exportWorkflow(nodes, edges, {
        name,
        description,
        includeOriginalFlow: false,
    });
    const result = await saveWorkflow({
        ...(workflowId ? { workflowId } : {}),
        name,
        description,
        flow: { nodes, edges },
        executable,
    });

    const store = useFlow.getState();
    for (const node of nodes) {
        const current = store.nodes.find((n) => n.id === node.id);
        if (current && current.data !== node.data) {
            const pluginId = (node.data as Record<string, unknown>).pluginId;
            store.updates(
                node.id,
                { ...(current.data as Record<string, unknown>), pluginId },
                { history: false },
            );
        }
    }
    store.setWorkflowId(result.workflowId);
    store.setWorkflowName(name);
    store.setWorkflowDescription(description);
    return result.workflowId;
}

/* ------------------------------------------------------------------ */
/* Live run (steps 4–5)                                                */
/* ------------------------------------------------------------------ */

interface ActiveRun {
    taskId: string | null;
    eventSource: EventSource | null;
    cancelTimeout: ReturnType<typeof setTimeout> | null;
    /** Nodes whose outputs landed during this run, tidied once at the end. */
    touched: Set<string>;
}

let active: ActiveRun | null = null;

function closeEventSource(run: ActiveRun) {
    run.eventSource?.close();
    run.eventSource = null;
}

function clearCancelTimeout(run: ActiveRun) {
    if (run.cancelTimeout) {
        clearTimeout(run.cancelTimeout);
        run.cancelTimeout = null;
    }
}

function finish(run: ActiveRun) {
    closeEventSource(run);
    clearCancelTimeout(run);
    run.taskId = null;
    if (active === run) active = null;
}

// Tidy exactly the components whose outputs materialized, once, at a
// terminal state (never mid-run, so results appearing don't fight the user).
function tidyRunComponents(run: ActiveRun) {
    const touched = [...run.touched];
    run.touched = new Set();
    if (touched.length > 0) {
        useFlow.getState().autoLayout(touched, { history: false });
    }
}

// Same canvas-side projection used by edit mode: look up the node's ABI
// output routes and let `expands` merge each channel into the existing
// downstream data node (or spawn one if absent).
function applyNodeOutput(
    run: ActiveRun,
    sourceNodeId: string,
    output: Record<string, unknown>,
) {
    const { nodes, expands } = useFlow.getState();
    const data = nodes.find((n) => n.id === sourceNodeId)?.data as
        | Record<string, unknown>
        | undefined;
    const feature = data?.feature as string | undefined;
    if (!feature) return;
    const abiNode = getAbiNodeBySlot(feature);
    if (!abiNode) return;
    const routes = resolveAbiOutputMappings(abiNode);
    if (routes.length === 0) return;
    applyResolvedOutputRoutes(sourceNodeId, output, routes, expands);
    run.touched.add(sourceNodeId);
}

function backupSave(taskId: string, message: SSEMessage, label: string) {
    saveFromTask({ taskId, status: message.status, data: message.data })
        .then((result) => {
            logger.debug(`[workflow-run] Backup save (${label}):`, result);
        })
        .catch((err) => {
            logger.warn(`[workflow-run] Backup save (${label}) failed:`, err);
        });
}

function handleMessage(run: ActiveRun, taskId: string, message: SSEMessage) {
    const tasks = useTaskStore.getState();
    emitSSETaskMessage({
        id: taskId,
        status: message.status,
        nodeId: message.nodeId || null,
        data: message.data,
    });

    switch (message.status) {
        case WorkflowStatus.WORKFLOW_STARTED:
        case "NODE_PROGRESS":
            break;

        case NodeStatus.NODE_STARTED:
        case NodeStatus.NODE_RUNNING:
            if (message.nodeId) {
                tasks.setNodeExecutionStatus(message.nodeId, "running");
            }
            break;

        case NodeStatus.NODE_COMPLETED:
            if (message.nodeId) {
                tasks.setNodeExecutionStatus(message.nodeId, "completed");
                const output = message.data?.output;
                if (output) {
                    applyNodeOutput(
                        run,
                        message.nodeId,
                        output as Record<string, unknown>,
                    );
                }
            }
            break;

        case NodeStatus.NODE_FAILED:
            if (message.nodeId) {
                tasks.setNodeExecutionStatus(message.nodeId, "failed");
            }
            break;

        case WorkflowStatus.WORKFLOW_COMPLETED:
        case TaskStatus.COMPLETED:
            tasks.setWorkflowExecutionStatus("completed");
            tidyRunComponents(run);
            backupSave(taskId, message, "completed");
            finish(run);
            break;

        case WorkflowStatus.WORKFLOW_CANCELLED:
        case TaskStatus.CANCELLED:
            backupSave(taskId, message, "cancelled");
            tasks.clearNodeExecutionStatus();
            tasks.setWorkflowExecutionStatus("idle");
            tidyRunComponents(run);
            finish(run);
            break;

        case WorkflowStatus.WORKFLOW_FAILED:
        case TaskStatus.FAILED:
            backupSave(taskId, message, "failed");
            tasks.setWorkflowExecutionStatus("failed");
            tidyRunComponents(run);
            finish(run);
            break;

        default:
            logger.debug("[workflow-run] Unknown SSE status:", message.status);
    }
}

/**
 * Steps 4–5: execute a saved workflow and stream it onto the canvas. Resolves
 * once the task is created; throws when the server refuses the run (the
 * pre-flight 400 for uninstalled plugins, the concurrent-limit 429, …), after
 * marking the run failed.
 */
export async function startWorkflowRun(workflowId: number): Promise<void> {
    const tasks = useTaskStore.getState();
    if (active) finish(active);
    const run: ActiveRun = {
        taskId: null,
        eventSource: null,
        cancelTimeout: null,
        touched: new Set(),
    };
    active = run;

    tasks.clearNodeExecutionStatus();
    tasks.setWorkflowExecutionStatus("running");

    try {
        const response = await fetch("/api/workflow/execute", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workflowId }),
        });
        if (!response.ok) {
            const errorData = (await response.json().catch(() => ({}))) as {
                error?: string;
                message?: string;
            };
            throw new Error(
                errorData.message ||
                    errorData.error ||
                    `API request failed: ${response.status}`,
            );
        }
        const { taskId } = (await response.json()) as { taskId: string };
        logger.debug("[workflow-run] Task created:", taskId);
        run.taskId = taskId;

        const eventSource = new EventSource(getTaskWaitUrl(taskId));
        run.eventSource = eventSource;
        eventSource.onopen = () => emitSSEConnected(taskId);
        eventSource.onmessage = (event) => {
            try {
                handleMessage(run, taskId, JSON.parse(event.data));
            } catch (e) {
                logger.error("[workflow-run] Bad SSE message:", e);
            }
        };
        eventSource.onerror = (error) => {
            logger.error("[workflow-run] SSE connection error:", error);
            useTaskStore.getState().setWorkflowExecutionStatus("failed");
            closeEventSource(run);
        };
    } catch (error) {
        logger.error("[workflow-run] Execution failed:", error);
        tasks.setWorkflowExecutionStatus("failed");
        finish(run);
        throw error;
    }
}

function cleanupAfterCancel(run: ActiveRun) {
    finish(run);
    const tasks = useTaskStore.getState();
    tasks.clearNodeExecutionStatus();
    tasks.setWorkflowExecutionStatus("idle");
}

/** True while a run started here has a task in flight. */
export function hasActiveWorkflowRun(): boolean {
    return Boolean(active?.taskId);
}

/**
 * Cancel the live run. The backend confirms over SSE; if that never arrives
 * within 10 s the cancel is surfaced locally so the UI doesn't hang.
 * Repeated calls while a cancel is pending are ignored.
 */
export async function stopWorkflowRun(
    messages: WorkflowRunMessages,
): Promise<void> {
    const run = active;
    const taskId = run?.taskId;
    if (!run || !taskId) {
        if (run) cleanupAfterCancel(run);
        return;
    }
    if (run.cancelTimeout) return;

    emitSSETaskMessage({
        id: taskId,
        status: TaskStatus.RUNNING,
        nodeId: null,
        data: { message: messages.cancelling },
    });
    const cancelLocally = () => {
        emitSSETaskMessage({
            id: taskId,
            status: TaskStatus.CANCELLED,
            nodeId: null,
            data: { message: messages.cancelled },
        });
        cleanupAfterCancel(run);
    };

    // Mark the cancel pending before the request so a second call is a no-op.
    run.cancelTimeout = setTimeout(cancelLocally, 10000);
    try {
        const response = await fetch(getTaskStopUrl(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ taskId }),
        });
        if (!response.ok) {
            throw new Error(`Stop request failed: ${response.status}`);
        }
    } catch (error) {
        logger.error("[workflow-run] Failed to send stop request:", error);
        cancelLocally();
    }
}

/** Drop the live stream without cancelling the task (workspace unmount). */
export function detachWorkflowRun(): void {
    if (active) finish(active);
}
