"use client";

/**
 * The publish mode's right half: what the App is called, its cover, which
 * node parameters link holders may change, and — once published — its share
 * link (copy / QR code), run count and limit, revoking the link, taking the
 * App offline, and republishing (same link).
 */

import {
    Check,
    Copy,
    ImagePlus,
    Loader2,
    QrCode,
    RefreshCw,
} from "lucide-react";
import { useTranslations } from "next-intl";
import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import {
    Button,
    Checkbox,
    cn,
    getFileUrl,
    Input,
    showErrorToast,
    Textarea,
    useFlow,
    usePluginsRegistryStore,
} from "tongflow/canvas";
import {
    useFieldLabel,
    useNodeTitle,
    useParamLabel,
} from "@/components/app-h5/app-h5-fields";
import { appParamKey } from "@/lib/app/app-snapshot";
import { fillDefaultPluginIds } from "@/lib/workflow/fill-default-plugins";
import { saveWorkflowForRun } from "@/lib/workflow/workflow-run";
import { type ParamOption, paramsChanged } from "./publish-draft";
import { usePreviewModel } from "./publish-preview";
import { PublishError, usePublishStore } from "./publish-store";

function Section({
    title,
    hint,
    children,
}: {
    title: string;
    hint?: string;
    children: React.ReactNode;
}) {
    return (
        <section className="flex flex-col gap-2">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground">
                {title}
            </h3>
            {children}
            {hint && (
                <p className="text-[11.5px] leading-relaxed text-muted-foreground/80">
                    {hint}
                </p>
            )}
        </section>
    );
}

function Pill({
    tone,
    children,
}: {
    tone: "live" | "off" | "warn";
    children: React.ReactNode;
}) {
    return (
        <span
            className={cn(
                "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold",
                tone === "live" &&
                    "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300",
                tone === "off" && "bg-muted text-muted-foreground",
                tone === "warn" &&
                    "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300",
            )}
        >
            {children}
        </span>
    );
}

async function uploadCover(file: File): Promise<string> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch("/api/upload", { method: "POST", body: form });
    const body = (await res.json().catch(() => ({}))) as { fileKey?: string };
    if (!res.ok || !body.fileKey) throw new Error("upload failed");
    return body.fileKey;
}

function CoverPicker() {
    const t = useTranslations("AppPublish");
    const cover = usePublishStore((s) => s.draft.cover);
    const app = usePublishStore((s) => s.app);
    const inputRef = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);

    const apply = async (next: string | null) => {
        usePublishStore.getState().setDraft({ cover: next });
        if (app) await usePublishStore.getState().update({ cover: next });
    };

    return (
        <div className="flex items-center gap-3">
            <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-dashed bg-muted/40 text-muted-foreground hover:bg-muted"
                aria-label={t("coverUpload")}
            >
                {busy ? (
                    <Loader2 className="size-5 animate-spin" />
                ) : cover ? (
                    <img
                        src={getFileUrl(cover)}
                        alt=""
                        className="size-full object-cover"
                    />
                ) : (
                    <ImagePlus className="size-5" />
                )}
            </button>
            <div className="flex flex-col items-start gap-1 text-xs">
                <button
                    type="button"
                    className="font-medium hover:underline"
                    onClick={() => inputRef.current?.click()}
                >
                    {cover ? t("coverReplace") : t("coverUpload")}
                </button>
                {cover && (
                    <button
                        type="button"
                        className="text-muted-foreground hover:underline"
                        onClick={() => void apply(null)}
                    >
                        {t("coverRemove")}
                    </button>
                )}
                {!cover && !app && (
                    <span className="text-muted-foreground">
                        {t("coverDefault")}
                    </span>
                )}
            </div>
            <input
                ref={inputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    setBusy(true);
                    try {
                        await apply(await uploadCover(file));
                    } catch {
                        showErrorToast({ message: t("coverFailed") });
                    } finally {
                        setBusy(false);
                    }
                }}
            />
        </div>
    );
}

function ParamList({ options }: { options: ParamOption[] }) {
    const t = useTranslations("AppPublish");
    const paramLabel = useParamLabel();
    const nodeTitle = useNodeTitle();
    const exposed = usePublishStore((s) => s.draft.exposedParams);
    const ticked = new Set(exposed.map(appParamKey));

    if (options.length === 0) {
        return (
            <p className="text-xs text-muted-foreground">{t("paramsNone")}</p>
        );
    }
    return (
        <div className="flex flex-col">
            {options.map((o) => (
                <label
                    key={o.key}
                    htmlFor={`param-${o.key}`}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md px-1 py-1.5 text-sm hover:bg-muted/50"
                >
                    <Checkbox
                        id={`param-${o.key}`}
                        checked={ticked.has(o.key)}
                        onCheckedChange={() =>
                            usePublishStore.getState().toggleParam({
                                nodeId: o.nodeId,
                                field: o.field,
                            })
                        }
                    />
                    <span className="truncate text-muted-foreground">
                        {nodeTitle(o.nodeType, o.nodeLabel)}
                    </span>
                    <span className="text-muted-foreground/60">·</span>
                    <span className="truncate font-medium">
                        {paramLabel(o)}
                    </span>
                </label>
            ))}
        </div>
    );
}

function ShareLink() {
    const t = useTranslations("AppPublish");
    const app = usePublishStore((s) => s.app);
    const [copied, setCopied] = useState(false);
    const [qr, setQr] = useState<string | null>(null);
    const url = app ? `${window.location.origin}${app.path}` : "";

    useEffect(() => {
        setQr(null);
    }, [url]);

    if (!app) return null;
    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-muted/60 py-1 pr-1 pl-2.5">
                <code className="min-w-0 flex-1 truncate text-xs">{url}</code>
                <Button
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    aria-label={t("copyLink")}
                    onClick={async () => {
                        await navigator.clipboard.writeText(url);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                    }}
                >
                    {copied ? (
                        <Check className="size-3.5" />
                    ) : (
                        <Copy className="size-3.5" />
                    )}
                </Button>
                <Button
                    size="icon"
                    variant={qr ? "secondary" : "ghost"}
                    className="size-7"
                    aria-label={t("qrCode")}
                    onClick={async () => {
                        setQr(
                            qr
                                ? null
                                : await QRCode.toDataURL(url, {
                                      margin: 1,
                                      width: 360,
                                  }),
                        );
                    }}
                >
                    <QrCode className="size-3.5" />
                </Button>
            </div>
            {qr && (
                <div className="flex flex-col items-center gap-1.5 rounded-lg border p-3">
                    <img src={qr} alt={t("qrCode")} className="size-40" />
                    <p className="text-[11px] text-muted-foreground">
                        {t("qrHint")}
                    </p>
                </div>
            )}
        </div>
    );
}

function RunLimit() {
    const t = useTranslations("AppPublish");
    const app = usePublishStore((s) => s.app);
    const [value, setValue] = useState("");
    const [confirmRotate, setConfirmRotate] = useState(false);

    useEffect(() => {
        setValue(app?.maxRuns ? String(app.maxRuns) : "");
    }, [app?.maxRuns]);

    if (!app) return null;

    // Each opener runs it on their own account: no allowance of the
    // author's to cap, and the link stays as shared.
    if (app.runsAs === "viewer") {
        return (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>{t("runCount", { count: app.runCount })}</span>
                <span>{t("viewerRunsNote")}</span>
            </div>
        );
    }

    const saveLimit = async () => {
        const trimmed = value.trim();
        const next = trimmed === "" ? null : Number(trimmed);
        if (next !== null && !(Number.isInteger(next) && next > 0)) {
            setValue(app.maxRuns ? String(app.maxRuns) : "");
            showErrorToast({ message: t("limitInvalid") });
            return;
        }
        if (next === app.maxRuns) return;
        try {
            await usePublishStore.getState().update({ maxRuns: next });
        } catch {
            showErrorToast({ message: t("updateFailed") });
        }
    };

    return (
        <div className="flex flex-col gap-2 text-xs">
            <div className="flex items-center gap-1.5 text-muted-foreground">
                <span>{t("runCount", { count: app.runCount })}</span>
                <span>·</span>
                <span>{t("limitLabel")}</span>
                <Input
                    value={value}
                    inputMode="numeric"
                    placeholder={t("limitNone")}
                    onChange={(e) => setValue(e.target.value)}
                    onBlur={() => void saveLimit()}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    className="h-7 w-20 px-2 text-xs"
                />
            </div>
            <div className="flex items-center gap-2">
                {confirmRotate ? (
                    <>
                        <span className="flex-1 text-amber-700 dark:text-amber-400">
                            {t("rotateConfirm")}
                        </span>
                        <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => setConfirmRotate(false)}
                        >
                            {t("cancel")}
                        </Button>
                        <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 text-xs"
                            onClick={async () => {
                                setConfirmRotate(false);
                                try {
                                    await usePublishStore
                                        .getState()
                                        .update({ rotateToken: true });
                                    toast.success(t("rotated"));
                                } catch {
                                    showErrorToast({
                                        message: t("updateFailed"),
                                    });
                                }
                            }}
                        >
                            {t("rotateDo")}
                        </Button>
                    </>
                ) : (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="-ml-2 h-7 gap-1.5 text-xs text-muted-foreground"
                        onClick={() => setConfirmRotate(true)}
                    >
                        <RefreshCw className="size-3" />
                        {t("rotate")}
                    </Button>
                )}
            </div>
        </div>
    );
}

export function PublishPanel() {
    const t = useTranslations("AppPublish");
    const app = usePublishStore((s) => s.app);
    const loading = usePublishStore((s) => s.loading);
    const draft = usePublishStore((s) => s.draft);
    const workflowId = useFlow((s) => s.workflowId);
    const model = usePreviewModel();
    const fieldLabel = useFieldLabel();
    const [publishing, setPublishing] = useState(false);
    const [statusBusy, setStatusBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        setError(null);
    }, [app]);

    // Name and description: drafts before the first publish; once
    // published, saved straight onto the App when the field is left.
    const saveText = async (key: "name" | "description") => {
        if (!app) return;
        const value = draft[key].trim();
        const current = (key === "name" ? app.name : app.description) ?? "";
        if (value === current) return;
        if (key === "name" && !value) {
            usePublishStore.getState().setDraft({ name: app.name });
            return;
        }
        try {
            await usePublishStore.getState().update({ [key]: value || null });
        } catch {
            showErrorToast({ message: t("updateFailed") });
        }
    };

    const publish = async () => {
        setError(null);
        setPublishing(true);
        try {
            const flow = useFlow.getState();
            const isNew = !flow.workflowId;
            const id = await usePublishStore.getState().saveOwnWorkflow(() =>
                saveWorkflowForRun({
                    nodes: fillDefaultPluginIds(
                        flow.nodes,
                        usePluginsRegistryStore.getState().registry
                            ?.nodePluginMap,
                    ),
                    edges: flow.edges,
                    workflowId: flow.workflowId,
                    // A workflow saved for the first time takes the App's name.
                    name: isNew
                        ? draft.name.trim() || flow.workflowName
                        : flow.workflowName,
                    description: isNew
                        ? draft.description
                        : flow.workflowDescription,
                }),
            );
            const store = usePublishStore.getState();
            // Ticked parameters the canvas no longer offers are dropped.
            if (model.ok) {
                store.setDraft({
                    exposedParams: model.view.params.map((p) => ({
                        nodeId: p.nodeId,
                        field: p.field,
                    })),
                });
            }
            await usePublishStore.getState().publish(id);
            toast.success(app ? t("republished") : t("published"));
        } catch (e) {
            setError(
                e instanceof PublishError
                    ? t(`refusal.${e.refusal}`)
                    : t("publishFailed"),
            );
        } finally {
            setPublishing(false);
        }
    };

    const setStatus = async (status: "live" | "offline") => {
        setStatusBusy(true);
        try {
            await usePublishStore.getState().update({ status });
        } catch {
            showErrorToast({ message: t("updateFailed") });
        } finally {
            setStatusBusy(false);
        }
    };

    const needsRepublish =
        app !== null && (app.workflowChanged || paramsChanged(app, draft));

    return (
        <aside className="flex h-full w-[380px] shrink-0 flex-col border-l bg-background">
            <div className="flex items-center gap-2 border-b px-4 py-3">
                <h2 className="flex-1 truncate text-[15px] font-semibold">
                    {t("title")}
                </h2>
                {loading ? (
                    <Loader2 className="size-4 animate-spin text-muted-foreground" />
                ) : app ? (
                    <>
                        {app.workflowChanged && (
                            <Pill tone="warn">{t("workflowChanged")}</Pill>
                        )}
                        <Pill tone={app.status === "live" ? "live" : "off"}>
                            {app.status === "live" ? t("live") : t("offline")}
                        </Pill>
                    </>
                ) : (
                    <Pill tone="off">{t("unpublished")}</Pill>
                )}
            </div>

            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
                <Section title={t("basics")}>
                    <Input
                        value={draft.name}
                        placeholder={t("namePlaceholder")}
                        maxLength={200}
                        onChange={(e) =>
                            usePublishStore
                                .getState()
                                .setDraft({ name: e.target.value })
                        }
                        onBlur={() => void saveText("name")}
                    />
                    <Textarea
                        value={draft.description}
                        placeholder={t("descriptionPlaceholder")}
                        maxLength={2000}
                        rows={3}
                        onChange={(e) =>
                            usePublishStore
                                .getState()
                                .setDraft({ description: e.target.value })
                        }
                        onBlur={() => void saveText("description")}
                    />
                </Section>

                <Section title={t("cover")}>
                    <CoverPicker />
                </Section>

                <Section title={t("inputs")} hint={t("inputsHint")}>
                    {model.ok && model.view.fields.length > 0 ? (
                        <ul className="flex flex-col gap-1 text-sm">
                            {model.view.fields.map((f) => (
                                <li
                                    key={f.key}
                                    className="flex items-center gap-2"
                                >
                                    <span className="truncate">
                                        {fieldLabel(f)}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {f.required
                                            ? t("required")
                                            : t("optional")}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="text-xs text-muted-foreground">
                            {t("inputsNone")}
                        </p>
                    )}
                </Section>

                <Section title={t("params")} hint={t("paramsHint")}>
                    <ParamList options={model.ok ? model.paramOptions : []} />
                </Section>
            </div>

            <div className="flex flex-col gap-3 border-t px-4 py-3">
                {app && (
                    <>
                        <ShareLink />
                        <RunLimit />
                    </>
                )}
                {!app && !workflowId && (
                    <p className="text-xs text-muted-foreground">
                        {t("saveFirstHint")}
                    </p>
                )}
                {error && <p className="text-xs text-destructive">{error}</p>}
                <div className="flex gap-2">
                    {app && (
                        <Button
                            variant="outline"
                            className="flex-1"
                            disabled={statusBusy}
                            onClick={() =>
                                void setStatus(
                                    app.status === "live" ? "offline" : "live",
                                )
                            }
                        >
                            {app.status === "live"
                                ? t("takeOffline")
                                : t("bringOnline")}
                        </Button>
                    )}
                    <Button
                        className={cn("flex-[2]", !app && "flex-1")}
                        variant={
                            app && !needsRepublish ? "secondary" : "default"
                        }
                        disabled={publishing || loading || !model.ok}
                        onClick={() => void publish()}
                    >
                        {publishing && (
                            <Loader2 className="size-4 animate-spin" />
                        )}
                        {app ? t("republish") : t("publish")}
                    </Button>
                </div>
            </div>
        </aside>
    );
}
