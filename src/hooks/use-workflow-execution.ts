"use client";

/**
 * Workflow execution hook: the run button's dialog state around the shared
 * run (`@/lib/workflow/workflow-run`). Clicking run opens one dialog that
 * names a new workflow and, when the run would use paid plugins (the user's
 * own API keys or Modal GPU time), lists them with their billing and key
 * status for the user to confirm.
 */

import { type Edge, type Node, useReactFlow } from "@xyflow/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { logger } from "tongflow";
import {
    showErrorToast,
    TASK_CANCEL_REQUEST_EVENT,
    useFlow,
    usePluginsRegistryStore,
    useTaskStore,
} from "tongflow/canvas";
import type { PaidPlugin } from "@/lib/plugins/plugin-billing";
import { fillDefaultPluginIds } from "@/lib/workflow/fill-default-plugins";
import {
    detachWorkflowRun,
    hasActiveWorkflowRun,
    prepareWorkflowRun,
    saveWorkflowForRun,
    startWorkflowRun,
    stopWorkflowRun,
} from "@/lib/workflow/workflow-run";

interface UseWorkflowExecutionArgs {
    nodes: Node[];
    edges: Edge[];
    workflowId: number | null;
    workflowName: string;
    workflowDescription: string;
    defaultWorkflowName: string;
    t: (key: string) => string;
}

export interface UseWorkflowExecutionResult {
    showSaveDialog: boolean;
    setShowSaveDialog: (open: boolean) => void;
    tempName: string;
    setTempName: (v: string) => void;
    tempDescription: string;
    setTempDescription: (v: string) => void;
    isSaving: boolean;
    /** `undefined` while checking; `null` when the check failed. */
    paidPlugins: PaidPlugin[] | null | undefined;
    handleExecuteClick: () => void;
    handleSaveAndExecute: () => Promise<void>;
    handleStop: () => Promise<void>;
    /** Leave the dialog for the canvas, focused on a node using `pluginId`. */
    handleSwitchPlugin: (pluginId: string) => void;
}

// Views that mount this hook; the live stream is dropped when the last goes.
let mountedHosts = 0;

export function useWorkflowExecution(
    args: UseWorkflowExecutionArgs,
): UseWorkflowExecutionResult {
    const {
        nodes,
        edges,
        workflowId,
        workflowName,
        workflowDescription,
        defaultWorkflowName,
        t,
    } = args;
    const tToast = useTranslations("Workspace.toast");
    const { fitView } = useReactFlow();

    const [showSaveDialog, setShowSaveDialog] = useState(false);
    const [tempName, setTempName] = useState("");
    const [tempDescription, setTempDescription] = useState("");
    const [isSaving, setIsSaving] = useState(false);
    const [paidPlugins, setPaidPlugins] = useState<
        PaidPlugin[] | null | undefined
    >(undefined);
    // Ignores a check that resolves after a newer click.
    const checkSeq = useRef(0);

    const handleExecuteClick = useCallback(() => {
        // Always open the dialog so the latest canvas is persisted before exec
        setTempName(workflowName || defaultWorkflowName);
        setTempDescription(workflowDescription || "");
        setPaidPlugins(undefined);
        setShowSaveDialog(true);
        const seq = ++checkSeq.current;
        void prepareWorkflowRun(nodes).then(({ paidPlugins: paid }) => {
            if (seq === checkSeq.current) setPaidPlugins(paid);
        });
    }, [workflowName, workflowDescription, defaultWorkflowName, nodes]);

    const handleSaveAndExecute = useCallback(async () => {
        const name = (workflowId ? workflowName : tempName)?.trim();
        const description =
            (workflowId ? workflowDescription : tempDescription) || "";
        if (!name) {
            showErrorToast({ message: t("enterWorkflowName") });
            return;
        }

        setIsSaving(true);
        let savedId: number;
        try {
            savedId = await saveWorkflowForRun({
                nodes: fillDefaultPluginIds(
                    nodes,
                    usePluginsRegistryStore.getState().registry?.nodePluginMap,
                ),
                edges,
                workflowId,
                name,
                description,
            });
            toast.success(t("saveSuccess"));
            setShowSaveDialog(false);
        } catch (error) {
            logger.error("[workflow-exec] Save failed:", error);
            showErrorToast({ message: t("saveFailed") });
            return;
        } finally {
            setIsSaving(false);
        }

        try {
            await startWorkflowRun(savedId);
        } catch (error) {
            // The pre-flight 400 (e.g. uninstalled plugins) and the
            // concurrent-limit 429 land here; surface them.
            showErrorToast({
                message:
                    error instanceof Error
                        ? error.message
                        : tToast("taskFailed"),
            });
        }
    }, [
        workflowId,
        workflowName,
        workflowDescription,
        tempName,
        tempDescription,
        nodes,
        edges,
        t,
        tToast,
    ]);

    const handleStop = useCallback(
        () =>
            stopWorkflowRun({
                cancelling: tToast("cancelling"),
                cancelled: tToast("cancelled"),
            }),
        [tToast],
    );

    const handleSwitchPlugin = useCallback(
        (pluginId: string) => {
            checkSeq.current++;
            setShowSaveDialog(false);
            useTaskStore.getState().setWorkspaceMode("create");
            const target = fillDefaultPluginIds(
                useFlow.getState().nodes,
                usePluginsRegistryStore.getState().registry?.nodePluginMap,
            ).find(
                (n) =>
                    (n.data as Record<string, unknown> | undefined)
                        ?.pluginId === pluginId,
            );
            if (!target) return;
            // Let the canvas become visible (App view hides it) first.
            requestAnimationFrame(() => {
                void fitView({
                    nodes: [{ id: target.id }],
                    duration: 300,
                    maxZoom: 1,
                });
            });
        },
        [fitView],
    );

    // External cancel button (smart-island execute button) dispatches this
    // window event. Several views may listen; `stopWorkflowRun` ignores
    // repeats while a cancel is pending.
    useEffect(() => {
        const handleCancelRequest = () => {
            if (hasActiveWorkflowRun()) void handleStop();
        };
        window.addEventListener(TASK_CANCEL_REQUEST_EVENT, handleCancelRequest);
        return () => {
            window.removeEventListener(
                TASK_CANCEL_REQUEST_EVENT,
                handleCancelRequest,
            );
        };
    }, [handleStop]);

    // Leaving the workspace closes the live stream; the task itself keeps
    // running server-side.
    useEffect(() => {
        mountedHosts++;
        return () => {
            mountedHosts--;
            if (mountedHosts === 0) detachWorkflowRun();
        };
    }, []);

    return {
        showSaveDialog,
        setShowSaveDialog,
        tempName,
        setTempName,
        tempDescription,
        setTempDescription,
        isSaving,
        paidPlugins,
        handleExecuteClick,
        handleSaveAndExecute,
        handleStop,
        handleSwitchPlugin,
    };
}
