"use client";

/**
 * The publish mode's left half: the App in a phone, exactly as a link holder
 * would get it (same `AppH5` component), built from the current canvas and
 * the panel's draft. Filling it in and tapping Generate runs the current
 * workflow on the author's own keys, after the same paid-run confirmation
 * as the canvas run button.
 */

import { useReactFlow } from "@xyflow/react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import {
    getFileUrl,
    useFlow,
    usePluginsRegistryStore,
    useTaskStore,
} from "tongflow/canvas";
import { useShallow } from "zustand/react/shallow";
import { AppH5 } from "@/components/app-h5/app-h5";
import { AppH5Error, CANCELLED } from "@/components/app-h5/app-h5-model";
import { createHttpBackend } from "@/components/app-h5/http-backend";
import { SaveExecuteDialog } from "@/components/workspace/save-execute-dialog";
import type { AppParamRef } from "@/lib/app/app-snapshot";
import { fillDefaultPluginIds } from "@/lib/workflow/fill-default-plugins";
import {
    prepareWorkflowRun,
    saveWorkflowForRun,
} from "@/lib/workflow/workflow-run";
import {
    type PreviewModel,
    previewFormKey,
    previewModel,
} from "./publish-draft";
import { PREVIEW_RUN_KEY, usePublishStore } from "./publish-store";

/** The preview for the current canvas and draft, kept in step with both. */
export function usePreviewModel(): PreviewModel {
    const { nodes, edges } = useFlow(
        useShallow((s) => ({ nodes: s.nodes, edges: s.edges })),
    );
    const pluginMap = usePluginsRegistryStore((s) => s.registry?.nodePluginMap);
    const draft = usePublishStore((s) => s.draft);
    return useMemo(
        () =>
            previewModel(fillDefaultPluginIds(nodes, pluginMap), edges, draft),
        [nodes, edges, pluginMap, draft],
    );
}

/** Ask the author (paid run, or a workflow still to be named) and wait. */
function askAuthor(
    isNew: boolean,
    paidPlugins: Awaited<ReturnType<typeof prepareWorkflowRun>>["paidPlugins"],
) {
    return new Promise<{ name: string; description: string } | null>(
        (resolve) => {
            usePublishStore.getState().ask({
                isNew,
                paidPlugins,
                answer: (a) => {
                    usePublishStore.getState().ask(null);
                    resolve(a);
                },
            });
        },
    );
}

export function PublishPreview() {
    const t = useTranslations("AppPublish");
    const model = usePreviewModel();
    const loadSeq = usePublishStore((s) => s.loadSeq);
    const question = usePublishStore((s) => s.question);
    const { fitView } = useReactFlow();

    // The run reads the parameters ticked right now, not at mount.
    const exposedRef = useRef<AppParamRef[]>([]);
    exposedRef.current = model.ok
        ? model.view.params.map((p) => ({ nodeId: p.nodeId, field: p.field }))
        : [];

    const backend = useMemo(() => {
        const base = () =>
            `/api/workflow/${usePublishStore.getState().workflowId}/app/preview`;
        return createHttpBackend({
            fileUrl: getFileUrl,
            uploadUrl: "/api/upload",
            runUrl: base,
            waitUrl: (taskId) =>
                `${base()}?taskId=${encodeURIComponent(taskId)}`,
            stopUrl: "/api/task/stop",
            async beforeRun() {
                const flow = useFlow.getState();
                const prepared = await prepareWorkflowRun(flow.nodes);
                const isNew = !flow.workflowId;
                let name = flow.workflowName;
                let description = flow.workflowDescription;
                const paid = prepared.paidPlugins;
                if (isNew || paid === null || paid.length > 0) {
                    const answer = await askAuthor(isNew, paid);
                    if (!answer) throw new AppH5Error(CANCELLED);
                    if (isNew) {
                        name = answer.name;
                        description = answer.description;
                    }
                }
                try {
                    await usePublishStore.getState().saveOwnWorkflow(() =>
                        saveWorkflowForRun({
                            nodes: prepared.nodes,
                            edges: flow.edges,
                            workflowId: flow.workflowId,
                            name,
                            description,
                        }),
                    );
                } catch {
                    throw new AppH5Error("SAVE_FAILED");
                }
                return { exposedParams: exposedRef.current };
            },
        });
    }, []);

    const describeRefusal = (code: string, detail?: string) => {
        switch (code) {
            case "APP_NOT_READY":
                return t("preview.notReady", { detail: detail ?? "" });
            case "APP_PUBLISH_FAILED":
                // The same reasons publishing gives, said the same way.
                return detail && t.has(`refusal.${detail}`)
                    ? t(`refusal.${detail}`)
                    : t("preview.cannotRun");
            case "SAVE_FAILED":
                return t("preview.saveFailed");
            case "CONCURRENT_TASK_LIMIT_EXCEEDED":
                return t("preview.busy");
            default:
                return null;
        }
    };

    const [tempName, setTempName] = useState("");
    const [tempDescription, setTempDescription] = useState("");
    useEffect(() => {
        if (question?.isNew) {
            const flow = useFlow.getState();
            setTempName(
                usePublishStore.getState().draft.name || flow.workflowName,
            );
            setTempDescription(flow.workflowDescription);
        }
    }, [question]);

    const switchPlugin = (pluginId: string) => {
        question?.answer(null);
        useTaskStore.getState().setWorkspaceMode("create");
        const target = fillDefaultPluginIds(
            useFlow.getState().nodes,
            usePluginsRegistryStore.getState().registry?.nodePluginMap,
        ).find(
            (n) =>
                (n.data as Record<string, unknown> | undefined)?.pluginId ===
                pluginId,
        );
        if (!target) return;
        requestAnimationFrame(() => {
            void fitView({
                nodes: [{ id: target.id }],
                duration: 300,
                maxZoom: 1,
            });
        });
    };

    return (
        <div className="absolute inset-0 z-5 flex flex-col items-center justify-center gap-3 bg-[#eceef2] px-6 pt-20 pb-6 dark:bg-[#16181d]">
            <p className="text-xs text-muted-foreground">{t("preview.hint")}</p>
            <div className="relative h-[min(780px,100%)] w-[375px] shrink-0 overflow-hidden rounded-[44px] border-[10px] border-[#14171f] bg-[#f6f7f9] shadow-2xl">
                {model.ok ? (
                    <AppH5
                        key={`${loadSeq}:${previewFormKey(model.view)}`}
                        view={model.view}
                        backend={backend}
                        storageKey={PREVIEW_RUN_KEY}
                        embedded
                        describeRefusal={describeRefusal}
                    />
                ) : (
                    <div className="flex h-full items-center justify-center px-8 text-center text-sm leading-relaxed text-[#6b7280]">
                        {t(`preview.error.${model.error.code}`)}
                    </div>
                )}
            </div>
            <SaveExecuteDialog
                open={question !== null}
                onOpenChange={(open) => {
                    if (!open) question?.answer(null);
                }}
                isNewWorkflow={question?.isNew ?? false}
                tempName={tempName}
                tempDescription={tempDescription}
                onNameChange={setTempName}
                onDescriptionChange={setTempDescription}
                onConfirm={() => {
                    if (question?.isNew && !tempName.trim()) return;
                    question?.answer({
                        name: tempName.trim(),
                        description: tempDescription,
                    });
                }}
                isSaving={false}
                paidPlugins={question?.paidPlugins}
                onSwitchPlugin={switchPlugin}
            />
        </div>
    );
}
