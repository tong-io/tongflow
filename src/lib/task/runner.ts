/**
 * Task dispatcher
 *
 * Routes to the matching handler based on task type + function.
 * Replaces the start_task / _execute_* functions from the Python main.py.
 */

import { eq } from "drizzle-orm";
import {
    ABI_NODES,
    logger,
    type NodeSlot,
    TaskStatus,
    WorkflowStatus,
} from "tongflow";
import { getDb, tasks, workflows } from "@/db";
import { executePlugin } from "@/lib/plugin-executor/execute";
import { prepareAssetInput } from "@/lib/plugin-executor/prepare-asset-input.server";
import { findMissingRequiredKey } from "@/lib/plugins/missing-env-key";
import { loadPluginEnvDecls } from "@/lib/plugins/plugin-env-manifests.server";
import { loadEnvStore } from "@/lib/settings/env-store.server";
import { serializeTaskErrorForDb } from "@/lib/task/error-envelope";
import { notifyTask, registerTask, removeTask } from "./emitter";
import { executeWorkflowViaEngine } from "./engine-delegate.server";

export function isNodeSlot(s: string): s is NodeSlot {
    return Object.hasOwn(ABI_NODES, s);
}

// ==================== Types ====================

export interface TaskData {
    taskId: string;
    nodeSlot: NodeSlot;
    pluginId: string;
    /** Selected model for router-style plugins; undefined = plugin default. */
    model?: string;
    /** Advanced parameters (plugin's `TONGFLOW_SLOT_PARAMS` keys); undefined =
     * plugin defaults. */
    params?: Record<string, unknown>;
    prompt: Record<string, unknown>;
    nodeId: string;
    workflowId?: number | null;
}

function parseParams(raw: string | null | undefined) {
    if (!raw) return undefined;
    try {
        const v = JSON.parse(raw) as unknown;
        return v && typeof v === "object" && !Array.isArray(v)
            ? (v as Record<string, unknown>)
            : undefined;
    } catch {
        return undefined;
    }
}

export interface HandlerResult {
    success?: boolean;
    file_key?: string;
    file_keys?: string[];
    text?: string;
    texts?: string[];
    result?: string;
    [key: string]: unknown;
}

export async function loadTaskData(taskId: string): Promise<TaskData | null> {
    const db = await getDb();

    const task = await db.query.tasks.findFirst({
        where: eq(tasks.id, taskId),
    });

    if (!task) return null;

    const prompt = JSON.parse(task.prompt) as Record<string, unknown>;
    const pluginId = (task.pluginId ?? "").trim();
    const nodeSlot = (task.feature ?? "").trim();

    if (!pluginId) return null;
    if (!nodeSlot) return null;
    if (!isNodeSlot(nodeSlot)) return null;

    return {
        taskId: task.id,
        nodeSlot,
        pluginId,
        model: (task.model ?? "").trim() || undefined,
        params: parseParams(task.params),
        prompt,
        nodeId: task.nodeId,
        workflowId: task.workflowId,
    };
}

/**
 * SSE entry point. Inspects the task row and routes single-node tasks to
 * `executeTask` and workflow tasks (`feature === "workflow"`) to
 * `executeWorkflowViaEngine` (the SDK engine), loading the workflow's
 * executable JSON on the way.
 */
export async function dispatchTask(taskId: string): Promise<void> {
    const db = await getDb();
    const task = await db.query.tasks.findFirst({
        where: eq(tasks.id, taskId),
    });

    if (!task) {
        notifyTask(
            taskId,
            TaskStatus.FAILED,
            {
                message: "Task not found or expired",
                errorCode: "task_not_found",
            },
            null,
        );
        return;
    }

    if (task.feature === "workflow") {
        // App runs carry their own executable (the snapshot with this run's
        // inputs baked in).
        if (task.executable) {
            return executeWorkflowViaEngine(taskId, task.executable, {});
        }
        if (!task.workflowId) {
            notifyTask(
                taskId,
                WorkflowStatus.WORKFLOW_FAILED,
                {
                    message: "Workflow task missing workflowId",
                    errorCode: "workflow_invalid",
                },
                null,
            );
            return;
        }
        const wf = await db.query.workflows.findFirst({
            where: eq(workflows.id, task.workflowId),
        });
        if (!wf?.executable) {
            notifyTask(
                taskId,
                WorkflowStatus.WORKFLOW_FAILED,
                {
                    message: "Workflow not found or has no executable data",
                    errorCode: "workflow_invalid",
                },
                null,
            );
            return;
        }
        return executeWorkflowViaEngine(taskId, wf.executable, {});
    }

    return executeTask(taskId);
}

/**
 * Execute a task (called by the SSE endpoint)
 *
 * Flow:
 * 1. Load task data from the DB
 * 2. Register AbortController
 * 3. Route to the matching handler
 * 4. Send completion/failure notifications
 * 5. Update DB status
 */
export async function executeTask(taskId: string): Promise<void> {
    const taskData = await loadTaskData(taskId);
    if (!taskData) {
        notifyTask(
            taskId,
            TaskStatus.FAILED,
            {
                message: "Task not found or expired",
                errorCode: "task_not_found",
            },
            null,
        );
        return;
    }

    // Preflight: a plugin whose required API key is unset can only die on
    // startup — fail fast with a coded error the UI turns into a guided
    // "paste your key" dialog, instead of spawning the plugin.
    const stored = await loadEnvStore();
    const missing = findMissingRequiredKey(
        loadPluginEnvDecls(),
        taskData.pluginId,
        (key) => Boolean(stored[key]?.trim() || process.env[key]?.trim()),
    );
    if (missing) {
        const failMsg = `${missing.key} is not set — add it in TongFlow Settings.`;
        notifyTask(
            taskId,
            TaskStatus.FAILED,
            {
                message: failMsg,
                errorCode: "missing_api_key",
                errorParams: {
                    key: missing.key,
                    ...(missing.url && { url: missing.url }),
                },
            },
            taskData.nodeId,
        );
        const preflightDb = await getDb();
        await preflightDb
            .update(tasks)
            .set({
                status: "failed",
                error: serializeTaskErrorForDb({
                    message: failMsg,
                    errorCode: "missing_api_key",
                    errorParams: {
                        key: missing.key,
                        ...(missing.url && { url: missing.url }),
                    },
                }),
            })
            .where(eq(tasks.id, taskId));
        return;
    }

    const controller = registerTask(taskId);

    try {
        // Mark task running in DB
        const db = await getDb();
        await db
            .update(tasks)
            .set({ status: "processing" })
            .where(eq(tasks.id, taskId));

        logger.info(
            `[TaskRunner] task=${taskId} starting nodeSlot=${taskData.nodeSlot} plugin=${taskData.pluginId} nodeId=${taskData.nodeId}`,
        );

        notifyTask(
            taskId,
            TaskStatus.RUNNING,
            { message: "Task started" },
            taskData.nodeId,
        );

        // Resolve `$ref: Asset` fields (fileKey/URL/dataURL → inline bytes),
        // then hand the payload straight to the plugin. The contract is
        // enforced by the generated Pydantic models on the plugin side; the
        // runner does not validate at runtime.
        logger.info(`[TaskRunner] task=${taskId} preparing assets`);
        const businessInput = await prepareAssetInput(
            taskData.nodeSlot,
            taskData.prompt,
        );
        logger.info(
            `[TaskRunner] task=${taskId} assets ready, invoking plugin`,
        );
        const result = await executePlugin({
            pluginId: taskData.pluginId,
            nodeSlot: taskData.nodeSlot,
            model: taskData.model,
            params: taskData.params,
            input: businessInput as never,
            taskId,
            signal: controller.signal,
        });

        // Abort if executor cancelled early
        if (controller.signal.aborted) {
            return; // Cancel notifications come from abortTask
        }

        if (result == null || typeof result !== "object") {
            throw new Error("Handler returned no result");
        }

        // Emit completion payloads
        if (result.success === false) {
            const rec = result as Record<string, unknown>;
            const rawErr = rec.error;
            const failMsg =
                typeof rawErr === "string" && rawErr.trim().length > 0
                    ? rawErr.trim()
                    : "Task failed";
            logger.info(
                `[TaskRunner] task=${taskId} plugin returned success=false: ${failMsg}`,
            );
            notifyTask(
                taskId,
                TaskStatus.FAILED,
                result as Record<string, unknown>,
                taskData.nodeId,
            );
            await db
                .update(tasks)
                .set({
                    status: "failed",
                    error: serializeTaskErrorForDb({
                        message: failMsg,
                        // Coded plugin failures (tongflow.errors.failure_payload)
                        // localize in the history list too.
                        ...(typeof rec.errorCode === "string" && {
                            errorCode: rec.errorCode,
                            errorParams: rec.errorParams as Record<
                                string,
                                string | number
                            >,
                        }),
                    }),
                })
                .where(eq(tasks.id, taskId));
        } else {
            logger.info(
                `[TaskRunner] task=${taskId} plugin returned success=true`,
            );
            notifyTask(
                taskId,
                TaskStatus.COMPLETED,
                result as Record<string, unknown>,
                taskData.nodeId,
            );
            await db
                .update(tasks)
                .set({
                    status: "completed",
                    result: JSON.stringify(result),
                })
                .where(eq(tasks.id, taskId));
        }
    } catch (error) {
        if (controller.signal.aborted) return;

        const errorMsg =
            error instanceof Error ? error.message : "Unknown error";
        const errorStack =
            error instanceof Error && error.stack ? error.stack : errorMsg;
        logger.error(`[TaskRunner] Task ${taskId} failed:\n${errorStack}`);

        notifyTask(
            taskId,
            TaskStatus.FAILED,
            {
                message: "Task execution failed",
                error: errorMsg,
            },
            taskData.nodeId,
        );

        const db = await getDb();
        await db
            .update(tasks)
            .set({
                status: "failed",
                error: serializeTaskErrorForDb({ message: errorMsg }),
            })
            .where(eq(tasks.id, taskId));
    } finally {
        removeTask(taskId);
    }
}
