"use client";

import { Check, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
    type Dispatch,
    type SetStateAction,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    MissingKeyDialog,
    type MissingKeyRequest,
} from "@/components/workspace/missing-key-dialog";
import { localizeTaskError } from "@/lib/task/error-localize";
import {
    AppH5Frame,
    AppH5Notice,
    type AppH5NoticeKind,
    PoweredBy,
} from "./app-h5-chrome";
import { AppH5Card, AppH5FieldCard, AppH5ParamsCard } from "./app-h5-fields";
import {
    type AppH5Backend,
    type AppH5View,
    buildRunRequest,
    type FormValues,
    initialFormValues,
    missingFields,
    type RunState,
    restoreFormValues,
    runProgress,
} from "./app-h5-model";
import {
    AppH5Results,
    resultItems,
    savableKeys,
    saveToDevice,
} from "./app-h5-results";
import { useAppRun } from "./use-app-run";

/** Refusals that replace the whole page. */
const NOTICE_FOR_CODE: Record<string, AppH5NoticeKind> = {
    APP_OFFLINE: "offline",
    APP_RUN_LIMIT_REACHED: "limit",
    APP_NOT_FOUND: "notFound",
};

/** Refusals explained in a line above the button. */
const MESSAGE_FOR_CODE: Record<string, string> = {
    APP_NOT_READY: "notReady",
    CONCURRENT_TASK_LIMIT_EXCEEDED: "busy",
    APP_INVALID_INPUT: "invalidInput",
    NETWORK: "network",
    RUN_LOST: "runLost",
};

/**
 * Failures the person fixes in their own settings, when the App runs on
 * their account: a missing key (fixed in place) or no compute connected.
 */
const SETUP_CODES = new Set([
    "missing_api_key",
    "modal_not_connected",
    "executor_provision_failed",
]);

/** Where a signed-in person sets up keys and compute. */
const SETTINGS_URL = "/workspace?settings=1";

/**
 * The form's values, kept for this tab under `storageKey` so they survive
 * the page leaving and coming back (signing in, a trip to settings).
 */
function useFormValues(
    view: AppH5View,
    storageKey?: string,
): [FormValues, Dispatch<SetStateAction<FormValues>>] {
    const [values, setValues] = useState(() => initialFormValues(view));
    // Restored after mount (the server renders the defaults), and nothing
    // is written before that, so a stored form is never overwritten.
    const restored = useRef(false);
    useEffect(() => {
        if (!storageKey || !restored.current) return;
        try {
            sessionStorage.setItem(storageKey, JSON.stringify(values));
        } catch {
            /* private mode: nothing kept */
        }
    }, [storageKey, values]);
    useEffect(() => {
        if (!storageKey) return;
        try {
            const raw = sessionStorage.getItem(storageKey);
            if (raw) setValues(restoreFormValues(view, JSON.parse(raw)));
        } catch {
            /* nothing usable kept */
        }
        restored.current = true;
    }, [storageKey, view]);
    return [values, setValues];
}

const primaryButton =
    "flex h-[52px] w-full items-center justify-center gap-2 rounded-[14px] bg-[#14171f] text-[16px] font-bold text-white disabled:opacity-40";
const ghostButton =
    "flex h-[52px] w-full items-center justify-center gap-2 rounded-[14px] bg-white text-[16px] font-bold text-[#14171f] border border-[#eceef1]";

function Hero({ view, coverUrl }: { view: AppH5View; coverUrl?: string }) {
    return (
        <header
            className="relative flex min-h-[220px] flex-col justify-end bg-cover bg-center px-5 pt-14 pb-5 text-white"
            style={{
                backgroundImage: coverUrl
                    ? `linear-gradient(180deg, rgba(0,0,0,0) 30%, rgba(0,0,0,.6)), url("${coverUrl}")`
                    : "linear-gradient(135deg, #14171f 0%, #24323b 55%, #3d6b1f 100%)",
            }}
        >
            <h1 className="text-[24px] leading-tight font-bold tracking-wide">
                {view.name}
            </h1>
            {view.description && (
                <p className="mt-1.5 text-[13px] leading-relaxed opacity-90">
                    {view.description}
                </p>
            )}
        </header>
    );
}

function Progress({ view, state }: { view: AppH5View; state: RunState }) {
    const t = useTranslations("AppPage");
    const tTitles = useTranslations("Workspace.nodes.titles");
    const percent = runProgress(state, view.steps.length);
    const done = state.phase === "running" ? state.done : [];
    const current = state.phase === "running" ? state.current : undefined;
    const title = (nodeType: string, label?: string) => {
        if (label?.trim()) return label.trim();
        const key = nodeType.replace(/Node$/, "");
        return tTitles.has(key) ? tTitles(key) : nodeType;
    };
    return (
        <AppH5Card>
            <div className="flex items-center justify-between text-[15px] font-semibold">
                <span>{t("generating")}</span>
                <span className="text-sm text-[#6b7280]">
                    {view.steps.length > 0 &&
                        t("stepOf", {
                            current: Math.min(
                                done.length + 1,
                                view.steps.length,
                            ),
                            total: view.steps.length,
                        })}
                </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[#e5e7eb]">
                <div
                    className="h-full rounded-full bg-gradient-to-r from-[#16a34a] to-[#85F224] transition-all duration-500"
                    style={{ width: `${Math.max(percent, 4)}%` }}
                />
            </div>
            <ol className="flex flex-col gap-1.5 text-[13px]">
                {view.steps.map((s) => {
                    const isDone = done.includes(s.nodeId);
                    const isCurrent = current === s.nodeId;
                    return (
                        <li
                            key={s.nodeId}
                            className={`flex items-center gap-2 ${isDone ? "text-[#16a34a]" : isCurrent ? "text-[#14171f]" : "text-[#9ca3af]"}`}
                        >
                            {isDone ? (
                                <Check className="size-3.5" />
                            ) : isCurrent ? (
                                <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                                <span className="mx-[5px] size-1 rounded-full bg-current" />
                            )}
                            <span className="truncate">
                                {title(s.nodeType, s.label)}
                            </span>
                        </li>
                    );
                })}
            </ol>
            <p className="text-xs text-[#9ca3af]">
                {done.length === 0 && !current ? t("waiting") : t("keepOpen")}
            </p>
        </AppH5Card>
    );
}

/**
 * The App as its link holder sees it: cover, one card per field, a pinned
 * Generate button, live progress, then results. Rendered by the share-link
 * page and, with another backend, by the editor's preview.
 */
export function AppH5({
    view,
    backend,
    storageKey,
    initialNotice,
    embedded = false,
    describeRefusal,
    runsAs = "author",
    formStorageKey,
}: {
    view: AppH5View;
    backend: AppH5Backend;
    /** Where to remember the live run so a reload resumes it. */
    storageKey?: string;
    initialNotice?: AppH5NoticeKind;
    /** Inside the editor's phone preview rather than a page of its own. */
    embedded?: boolean;
    /**
     * Explains a refused run in this host's words (the editor preview talks
     * to the author, not a link holder); `null` falls back to the default.
     */
    describeRefusal?: (code: string, detail?: string) => string | null;
    /**
     * Whose run it is: the author's (link holders can only tell them when
     * something is off) or the viewer's own (missing keys and compute are
     * theirs to set up, so the page offers the fix).
     */
    runsAs?: "author" | "viewer";
    /** Where to keep the form while the page is away (e.g. signing in). */
    formStorageKey?: string;
}) {
    const t = useTranslations("AppPage");
    const tErr = useTranslations("TaskErrors");
    const [values, setValues] = useFormValues(view, formStorageKey);
    const { state, start, stop, reset } = useAppRun(backend, storageKey);
    const [saving, setSaving] = useState(false);
    const [keyRequest, setKeyRequest] = useState<MissingKeyRequest | null>(
        null,
    );

    const missing = missingFields(view, values);
    const failedCode = state.phase === "failed" ? state.code : undefined;
    const notice =
        initialNotice ?? (failedCode ? NOTICE_FOR_CODE[failedCode] : undefined);

    const items = useMemo(
        () =>
            state.phase === "done"
                ? resultItems(view.outputs, state.outputs)
                : [],
        [state, view.outputs],
    );
    const keysToSave = savableKeys(items);

    if (notice) {
        return (
            <AppH5Frame embedded={embedded}>
                <AppH5Notice kind={notice} />
            </AppH5Frame>
        );
    }

    const busy = state.phase === "starting" || state.phase === "running";
    const showForm = !busy && state.phase !== "done";
    const failedDetail = state.phase === "failed" ? state.detail : undefined;
    const inlineMessage = failedCode
        ? (describeRefusal?.(failedCode, failedDetail) ??
          (MESSAGE_FOR_CODE[failedCode]
              ? t(MESSAGE_FOR_CODE[failedCode])
              : null))
        : null;
    const runFailed = state.phase === "failed" && !inlineMessage;
    const setup =
        runFailed &&
        runsAs === "viewer" &&
        failedCode &&
        SETUP_CODES.has(failedCode)
            ? {
                  message: localizeTaskError(tErr, {
                      message: failedDetail,
                      errorCode: failedCode,
                      errorParams: state.params,
                  }),
                  missingKey:
                      failedCode === "missing_api_key" &&
                      typeof state.params?.key === "string"
                          ? {
                                key: state.params.key,
                                url:
                                    typeof state.params.url === "string"
                                        ? state.params.url
                                        : undefined,
                            }
                          : null,
              }
            : null;

    const generate = () => {
        if (missing.length > 0) return;
        void start(buildRunRequest(view, values));
    };

    return (
        <AppH5Frame embedded={embedded}>
            <Hero
                view={view}
                coverUrl={view.cover ? backend.fileUrl(view.cover) : undefined}
            />

            <div className="flex-1 pb-4">
                {busy && <Progress view={view} state={state} />}

                {state.phase === "done" && (
                    <AppH5Card>
                        <div className="text-[15px] font-semibold">
                            {t("results")}
                        </div>
                        <AppH5Results items={items} backend={backend} />
                        {keysToSave.length > 0 && (
                            <button
                                type="button"
                                onClick={reset}
                                className={ghostButton}
                            >
                                {t("runAgain")}
                            </button>
                        )}
                    </AppH5Card>
                )}

                {setup && (
                    <AppH5Card>
                        <div className="text-[15px] font-semibold">
                            {t("setupTitle")}
                        </div>
                        <p className="text-sm leading-relaxed text-[#6b7280]">
                            {setup.message}
                        </p>
                        {setup.missingKey ? (
                            <button
                                type="button"
                                onClick={() => setKeyRequest(setup.missingKey)}
                                className={ghostButton}
                            >
                                {t("addKey")}
                            </button>
                        ) : (
                            <a href={SETTINGS_URL} className={ghostButton}>
                                {t("openSettings")}
                            </a>
                        )}
                    </AppH5Card>
                )}

                {runFailed && !setup && (
                    <AppH5Card>
                        <div className="text-[15px] font-semibold">
                            {t("failedTitle")}
                        </div>
                        <p className="text-sm leading-relaxed text-[#6b7280]">
                            {t(
                                runsAs === "viewer"
                                    ? "failedHintViewer"
                                    : "failedHint",
                            )}
                        </p>
                        {state.phase === "failed" && state.detail && (
                            <p className="rounded-xl bg-[#f6f7f9] p-2.5 font-mono text-[11px] leading-relaxed break-words text-[#9ca3af]">
                                {state.detail}
                            </p>
                        )}
                    </AppH5Card>
                )}

                {state.phase === "stopped" && (
                    <p className="mx-4 mt-3 text-center text-sm text-[#6b7280]">
                        {t("stoppedTitle")}
                    </p>
                )}

                {showForm && (
                    <>
                        {view.fields.map((field) => (
                            <AppH5FieldCard
                                key={field.key}
                                field={field}
                                value={values.fields[field.key]}
                                backend={backend}
                                onChange={(v) =>
                                    setValues((prev) => ({
                                        ...prev,
                                        fields: {
                                            ...prev.fields,
                                            [field.key]: v,
                                        },
                                    }))
                                }
                            />
                        ))}
                        <AppH5ParamsCard
                            params={view.params}
                            values={values.params}
                            onChange={(key, v) =>
                                setValues((prev) => ({
                                    ...prev,
                                    params: { ...prev.params, [key]: v },
                                }))
                            }
                        />
                    </>
                )}

                <PoweredBy />
            </div>

            {/* The fade above the button lets taps through to the content. */}
            <div className="pointer-events-none sticky bottom-0 z-10 bg-gradient-to-b from-[#f6f7f9]/0 via-[#f6f7f9] to-[#f6f7f9] px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] [&>*]:pointer-events-auto">
                {inlineMessage && (
                    <p className="mb-2 text-center text-[13px] text-[#ef4444]">
                        {inlineMessage}
                    </p>
                )}
                {busy ? (
                    <button
                        type="button"
                        onClick={() => void stop()}
                        disabled={state.phase === "starting"}
                        className={ghostButton}
                    >
                        {state.phase === "starting" ? (
                            <Loader2 className="size-5 animate-spin" />
                        ) : (
                            t("stop")
                        )}
                    </button>
                ) : state.phase === "done" ? (
                    keysToSave.length > 0 ? (
                        <button
                            type="button"
                            disabled={saving}
                            onClick={async () => {
                                setSaving(true);
                                try {
                                    await saveToDevice(backend, keysToSave);
                                } finally {
                                    setSaving(false);
                                }
                            }}
                            className={primaryButton}
                        >
                            {saving ? (
                                <Loader2 className="size-5 animate-spin" />
                            ) : (
                                t("saveAll")
                            )}
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={reset}
                            className={primaryButton}
                        >
                            {t("runAgain")}
                        </button>
                    )
                ) : (
                    <>
                        {missing.length > 0 && (
                            <p className="mb-2 text-center text-xs text-[#9ca3af]">
                                {t("fillRequired", { count: missing.length })}
                            </p>
                        )}
                        <button
                            type="button"
                            onClick={generate}
                            disabled={missing.length > 0}
                            className={primaryButton}
                        >
                            {runFailed ? t("tryAgain") : t("generate")}
                        </button>
                    </>
                )}
            </div>
            <MissingKeyDialog
                request={keyRequest}
                purpose="app"
                onClose={() => {
                    setKeyRequest(null);
                    reset();
                }}
            />
        </AppH5Frame>
    );
}
