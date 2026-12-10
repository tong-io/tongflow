"use client";

import { AlertTriangle, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
    Button,
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Label,
    pluginDisplayName,
    Textarea,
} from "tongflow/canvas";
import type { PaidPlugin } from "@/lib/plugins/plugin-billing";

interface SaveExecuteDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    isNewWorkflow: boolean;
    tempName: string;
    tempDescription: string;
    onNameChange: (value: string) => void;
    onDescriptionChange: (value: string) => void;
    onConfirm: () => void;
    isSaving: boolean;
    /** Paid plugins this run uses: `undefined` while checking, `null` when
     * the check failed, `[]` for a free run. */
    paidPlugins?: PaidPlugin[] | null;
    onSwitchPlugin?: (pluginId: string) => void;
}

/**
 * The one dialog before a manual run: names a new workflow, and asks the
 * user to confirm when the run would cost money (paid-run confirmation).
 */
export function SaveExecuteDialog({
    open,
    onOpenChange,
    isNewWorkflow,
    tempName,
    tempDescription,
    onNameChange,
    onDescriptionChange,
    onConfirm,
    isSaving,
    paidPlugins,
    onSwitchPlugin,
}: SaveExecuteDialogProps) {
    const t = useTranslations("Workspace.smartIsland");
    const checking = paidPlugins === undefined;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                aria-describedby={undefined}
                className="max-h-[90vh] overflow-y-auto"
            >
                <DialogHeader>
                    <DialogTitle>
                        {isNewWorkflow
                            ? t("saveWorkflow")
                            : t("executeWorkflow")}
                    </DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground mb-4">
                    {isNewWorkflow
                        ? t("executeConfirmDescNew")
                        : t("executeConfirmDescSaved")}
                </p>

                {isNewWorkflow && (
                    <div className="space-y-4">
                        <div className="space-y-2">
                            <Label htmlFor="workflow-name">
                                {t("workflowName")}
                            </Label>
                            <Input
                                id="workflow-name"
                                value={tempName}
                                onChange={(e) => onNameChange(e.target.value)}
                                placeholder={t("workflowNamePlaceholder")}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="workflow-description">
                                {t("workflowDescription")}
                            </Label>
                            <Textarea
                                id="workflow-description"
                                value={tempDescription}
                                onChange={(e) =>
                                    onDescriptionChange(e.target.value)
                                }
                                placeholder={t("workflowDescPlaceholder")}
                                rows={3}
                            />
                        </div>
                    </div>
                )}

                {checking && (
                    <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t("paidChecking")}
                    </p>
                )}
                {paidPlugins === null && (
                    <p className="mt-4 text-sm text-amber-700 dark:text-amber-400">
                        {t("paidCheckFailed")}
                    </p>
                )}
                {paidPlugins && paidPlugins.length > 0 && (
                    <PaidPluginList
                        plugins={paidPlugins}
                        onSwitchPlugin={onSwitchPlugin}
                    />
                )}

                <DialogFooter className="mt-4">
                    <DialogClose asChild>
                        <Button variant="outline">{t("cancel")}</Button>
                    </DialogClose>
                    <Button onClick={onConfirm} disabled={isSaving || checking}>
                        {isSaving ? (
                            <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                {isNewWorkflow ? t("saving") : t("executing")}
                            </>
                        ) : isNewWorkflow ? (
                            t("saveAndExecute")
                        ) : (
                            t("confirmExecute")
                        )}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function PaidPluginList({
    plugins,
    onSwitchPlugin,
}: {
    plugins: PaidPlugin[];
    onSwitchPlugin?: (pluginId: string) => void;
}) {
    const t = useTranslations("Workspace.smartIsland");
    const anyMissing = plugins.some((p) => p.keys.some((k) => !k.set));

    return (
        <div className="mt-4 space-y-3 rounded-lg border border-amber-300/70 bg-amber-50 p-3 dark:border-amber-500/40 dark:bg-amber-950/30">
            <div className="space-y-1">
                <p className="text-sm font-medium">{t("paidTitle")}</p>
                <p className="text-xs text-muted-foreground">{t("paidHint")}</p>
            </div>
            <ul className="space-y-2">
                {plugins.map((p) => (
                    <li
                        key={p.pluginId}
                        className="flex items-start justify-between gap-3 rounded-md bg-background/70 p-2"
                    >
                        <div className="min-w-0 space-y-1">
                            <p className="truncate text-sm font-medium">
                                {p.name || pluginDisplayName(p.pluginId)}
                            </p>
                            <p className="text-xs text-muted-foreground">
                                {t(
                                    p.billing === "modal"
                                        ? "paidBillingModal"
                                        : "paidBillingApi",
                                )}
                            </p>
                            {p.keys.length > 0 && (
                                <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                                    {p.keys.map((k) => (
                                        <span
                                            key={k.key}
                                            className={
                                                k.set
                                                    ? "text-muted-foreground"
                                                    : "text-red-600 dark:text-red-400"
                                            }
                                        >
                                            <code>{k.key}</code>{" "}
                                            {k.set
                                                ? t("paidKeySet")
                                                : t("paidKeyMissing")}
                                        </span>
                                    ))}
                                </p>
                            )}
                        </div>
                        {onSwitchPlugin && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="shrink-0"
                                onClick={() => onSwitchPlugin(p.pluginId)}
                            >
                                {t("paidSwitchPlugin")}
                            </Button>
                        )}
                    </li>
                ))}
            </ul>
            {anyMissing && (
                <p className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
                    <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                    {t("paidKeyMissingHint")}
                </p>
            )}
        </div>
    );
}
