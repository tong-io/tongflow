"use client";

import { useReactFlow } from "@xyflow/react";
import {
    AlertCircle,
    Check,
    Crosshair,
    Paperclip,
    RotateCcw,
    Undo2,
    X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { PatchStepResult } from "tongflow";
import { Button, cn, useFlow } from "tongflow/canvas";
import { type AgentEntry, useAgentChat } from "@/hooks/use-agent-chat";
import { canUndoTurn } from "@/lib/agent/agent-turn";

function ToolLine({ entry }: { entry: Extract<AgentEntry, { kind: "tool" }> }) {
    const t = useTranslations("Agent.tools");
    const label =
        entry.name === "apply_graph_patch"
            ? t("patch")
            : entry.name === "read_canvas"
              ? t("read")
              : entry.name === "validate_workflow"
                ? t("validate")
                : entry.name === "describe_node_type"
                  ? t("describe", { type: String(entry.args.type ?? "") })
                  : entry.name;
    const result = entry.result;
    const steps = (result as { steps?: PatchStepResult[] } | undefined)?.steps;
    const failedSteps = steps?.filter((s) => !s.ok) ?? [];
    const invalid =
        entry.name === "validate_workflow" &&
        result?.ok &&
        (result as { valid?: boolean }).valid === false;
    const failed = result && (!result.ok || invalid);
    return (
        <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
            {!result ? (
                <span className="mt-1 h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500" />
            ) : failed ? (
                <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
            ) : (
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
            )}
            <span className="min-w-0">
                {label}
                {failedSteps.length > 0 && (
                    <span className="text-amber-700 dark:text-amber-400">
                        {" · "}
                        {t("stepsFailed", {
                            failed: failedSteps.length,
                            total: steps?.length ?? 0,
                        })}
                    </span>
                )}
                {invalid && (
                    <span className="text-amber-700 dark:text-amber-400">
                        {" · "}
                        {t("needsFix")}
                    </span>
                )}
            </span>
        </div>
    );
}

function ChangesCard({ turnId }: { turnId: string }) {
    const t = useTranslations("Agent.changes");
    const turn = useAgentChat((s) => s.turns[turnId]);
    const undoTurn = useAgentChat((s) => s.undoTurn);
    const showTurn = useAgentChat((s) => s.showTurn);
    const nodes = useFlow((s) => s.nodes);
    const edges = useFlow((s) => s.edges);
    const { fitView } = useReactFlow();
    if (!turn) return null;

    const parts: string[] = [];
    if (turn.added.length > 0)
        parts.push(t("added", { count: turn.added.length }));
    if (turn.edgesAdded > 0) parts.push(t("edges", { count: turn.edgesAdded }));
    if (turn.changed.length > 0)
        parts.push(t("changed", { count: turn.changed.length }));
    if (turn.removed > 0) parts.push(t("removed", { count: turn.removed }));

    const focusIds = [...turn.added, ...turn.changed];
    const undoable = canUndoTurn(turn, { nodes, edges });

    const locate = () => {
        showTurn(turnId);
        void fitView({
            nodes: focusIds.map((id) => ({ id })),
            padding: 0.35,
            duration: 400,
            maxZoom: 1,
        });
    };

    return (
        <div
            className={cn(
                "rounded-lg border px-3 py-2.5 text-xs space-y-2",
                turn.undone
                    ? "border-dashed text-muted-foreground"
                    : "border-emerald-200 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-950/30",
            )}
        >
            <div className="font-medium">
                {turn.undone ? t("undone") : t("title")}
            </div>
            <div className={cn(turn.undone && "line-through")}>
                {parts.join(t("separator"))}
            </div>
            {!turn.undone && (
                <>
                    <div className="flex gap-1.5">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={focusIds.length === 0}
                            onClick={locate}
                        >
                            <Crosshair className="mr-1 h-3.5 w-3.5" />
                            {t("locate")}
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={!undoable}
                            title={undoable ? undefined : t("undoBlocked")}
                            onClick={() => undoTurn(turnId)}
                        >
                            <Undo2 className="mr-1 h-3.5 w-3.5" />
                            {t("undo")}
                        </Button>
                    </div>
                    <div className="text-muted-foreground">{t("runHint")}</div>
                </>
            )}
        </div>
    );
}

export function AgentEntryView({
    entry,
    isLast,
}: {
    entry: AgentEntry;
    isLast: boolean;
}) {
    const t = useTranslations("Agent");
    const retry = useAgentChat((s) => s.retry);
    const busy = useAgentChat((s) => s.status !== "idle");

    switch (entry.kind) {
        case "user":
            return (
                <div className="flex flex-col items-end gap-1">
                    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-emerald-600 px-3 py-2 text-sm text-white">
                        {entry.text}
                    </div>
                    {entry.attachments && entry.attachments.length > 0 && (
                        <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
                            {entry.attachments.map((a) => (
                                <span
                                    key={a.index}
                                    className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                                >
                                    <Paperclip className="h-3 w-3" />#{a.index}{" "}
                                    {a.name}
                                </span>
                            ))}
                        </div>
                    )}
                </div>
            );
        case "assistant":
            return (
                <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                    {entry.text}
                    {entry.streaming && (
                        <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-foreground/60 align-middle" />
                    )}
                </div>
            );
        case "tool":
            return <ToolLine entry={entry} />;
        case "changes":
            return <ChangesCard turnId={entry.turnId} />;
        case "error":
            return (
                <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                    <div className="flex items-start gap-1.5">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0 whitespace-pre-wrap break-words">
                            {entry.code === "turn_limit"
                                ? t("turnLimit")
                                : entry.code === "no_model"
                                  ? t("noModel")
                                  : entry.code === "missing_key"
                                    ? t("missingKey", { key: entry.message })
                                    : t("failed", { message: entry.message })}
                        </span>
                    </div>
                    {entry.retryable && isLast && (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={busy}
                            onClick={() => void retry()}
                        >
                            <RotateCcw className="mr-1 h-3.5 w-3.5" />
                            {t("retry")}
                        </Button>
                    )}
                </div>
            );
    }
}
