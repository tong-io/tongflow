"use client";

/**
 * The side-panel agent: a fixed right column next to the canvas (the canvas
 * gives way). It builds and edits the workflow; running stays with the user.
 */

import {
    ArrowUp,
    KeyRound,
    Loader2,
    Paperclip,
    Plus,
    Square,
    X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
    type ChangeEvent,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";
import type { AgentAttachment } from "tongflow";
import {
    apiGet,
    Button,
    isImageFile,
    isVideoFile,
    pluginDisplayName,
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
    Textarea,
    useMultipleUpload,
    useNodePluginModels,
    usePluginsRegistry,
} from "tongflow/canvas";
import { useAgentChat } from "@/hooks/use-agent-chat";
import {
    type AgentChannel,
    defaultAgentChannel,
} from "@/lib/agent/chat-adapters";
import { MissingKeyDialog } from "../missing-key-dialog";
import { AgentEntryView } from "./agent-entry";

const CHANNEL_STORAGE_KEY = "agentChannel";
const CONNECT_VALUE = "__connect__";

function classifyFile(
    file: File,
): Pick<AgentAttachment, "modality" | "addNodeType"> {
    if (isImageFile(file)) {
        return { modality: "imageNode", addNodeType: "addImageNode" };
    }
    if (isVideoFile(file)) {
        return { modality: "videoNode", addNodeType: "addVideoNode" };
    }
    if (file.type.startsWith("audio/")) {
        return { modality: "audioNode", addNodeType: "addAudioNode" };
    }
    if (/\.(glb|gltf|obj|fbx|ply|splat|stl)$/i.test(file.name)) {
        return { modality: "modelNode", addNodeType: "addModelNode" };
    }
    return { modality: "fileNode", addNodeType: "addFileNode" };
}

function readRemembered(): { pluginId?: string; model?: string } {
    try {
        return JSON.parse(localStorage.getItem(CHANNEL_STORAGE_KEY) ?? "{}");
    } catch {
        return {};
    }
}

function remember(pluginId: string, model: string) {
    localStorage.setItem(
        CHANNEL_STORAGE_KEY,
        JSON.stringify({ pluginId, model }),
    );
}

/** Installed chat channels and whether each has its key; refetchable. */
function useAgentChannels(enabled: boolean) {
    const [channels, setChannels] = useState<AgentChannel[] | null>(null);
    const [failed, setFailed] = useState(false);
    const reload = useCallback(() => {
        apiGet<{ channels: AgentChannel[] }>("/api/agent/channels")
            .then((data) => {
                setChannels(data.channels);
                setFailed(false);
            })
            .catch(() => setFailed(true));
    }, []);
    useEffect(() => {
        if (enabled) reload();
    }, [enabled, reload]);
    return { channels, failed, reload };
}

function ChannelLabel({
    pluginId,
    names,
}: {
    pluginId: string;
    names: Record<string, string | undefined>;
}) {
    return <>{names[pluginId] ?? pluginDisplayName(pluginId)}</>;
}

export function AgentPanel() {
    const t = useTranslations("Agent");
    const open = useAgentChat((s) => s.open);
    const status = useAgentChat((s) => s.status);
    const entries = useAgentChat((s) => s.entries);
    const attachments = useAgentChat((s) => s.attachments);
    const pluginId = useAgentChat((s) => s.pluginId);
    const model = useAgentChat((s) => s.model);
    const missingKey = useAgentChat((s) => s.missingKey);
    const {
        setOpen,
        setChannel,
        setModel,
        send,
        stop,
        newConversation,
        addAttachments,
        removeAttachment,
        dismissMissingKey,
    } = useAgentChat.getState();

    const { registry } = usePluginsRegistry();
    const { channels, failed, reload } = useAgentChannels(open);
    const models = useNodePluginModels("gen-text", pluginId);
    const [connectKey, setConnectKey] = useState<string | null>(null);
    const [showConnect, setShowConnect] = useState(false);
    const [input, setInput] = useState("");
    const fileInputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const { upload, isUploading } = useMultipleUpload();

    const names: Record<string, string | undefined> = {};
    for (const [id, p] of Object.entries(registry?.plugins ?? {})) {
        names[id] = p.name;
    }
    const usable = channels?.filter((c) => c.hasKey) ?? [];
    const current = usable.find((c) => c.pluginId === pluginId);

    // Pick the channel: the remembered one if it still has a key, else the
    // first with a key in preference order.
    useEffect(() => {
        if (!channels) return;
        if (channels.some((c) => c.hasKey && c.pluginId === pluginId)) return;
        const remembered = readRemembered();
        const pick = defaultAgentChannel(channels, remembered.pluginId);
        if (!pick) return;
        setChannel(
            pick.pluginId,
            pick.pluginId === remembered.pluginId
                ? (remembered.model ?? "")
                : "",
        );
    }, [channels, pluginId, setChannel]);

    // Settle the model once the channel's model list is known.
    useEffect(() => {
        if (!pluginId || models.length === 0) return;
        if (!models.includes(model)) setModel(models[0] as string);
    }, [pluginId, model, models, setModel]);

    // Follow the conversation.
    useEffect(() => {
        const el = scrollRef.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }, [entries, status]);

    if (!open) return null;

    const busy = status !== "idle";
    const noKey = channels !== null && usable.length === 0;
    const connectChannels = (channels ?? []).filter((c) => !c.hasKey);

    const pickChannel = (value: string) => {
        if (value === CONNECT_VALUE) {
            setShowConnect(true);
            return;
        }
        if (value === pluginId) return;
        setChannel(value, "");
        remember(value, "");
    };
    const pickModel = (value: string) => {
        setModel(value);
        remember(pluginId, value);
    };

    const handleSend = () => {
        const text = input.trim();
        if (!text || busy || !current) return;
        setInput("");
        void send(text);
    };

    const handleFiles = async (e: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        const uploaded: Omit<AgentAttachment, "index">[] = [];
        // One file per call keeps name and mime paired with the result.
        for (const file of files) {
            const [res] = await upload([file]);
            if (!res) continue;
            uploaded.push({
                fileKey: res.key,
                url: res.url,
                name: file.name,
                mime: file.type || "application/octet-stream",
                size: file.size,
                ...classifyFile(file),
            });
        }
        if (uploaded.length > 0) addAttachments(uploaded);
    };

    const closeKeyDialog = () => {
        setConnectKey(null);
        dismissMissingKey();
        setShowConnect(false);
        reload();
    };

    const last = entries.at(-1);
    const showThinking =
        status === "streaming" && !(last?.kind === "assistant" && last.text);

    return (
        <aside className="flex h-full w-[380px] shrink-0 flex-col border-l bg-background">
            {/* Top bar: new conversation + channel / model */}
            <div className="flex items-center gap-1.5 border-b px-3 py-2">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={newConversation}
                    disabled={entries.length === 0 && !busy}
                    title={t("newConversation")}
                >
                    <Plus className="h-4 w-4" />
                </Button>
                {usable.length > 0 ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                        <Select
                            value={current ? pluginId : undefined}
                            onValueChange={pickChannel}
                        >
                            <SelectTrigger className="h-8 min-w-0 flex-1 text-xs">
                                <SelectValue placeholder={t("pickChannel")} />
                            </SelectTrigger>
                            <SelectContent>
                                {usable.map((c) => (
                                    <SelectItem
                                        key={c.pluginId}
                                        value={c.pluginId}
                                        className="text-xs"
                                    >
                                        <ChannelLabel
                                            pluginId={c.pluginId}
                                            names={names}
                                        />
                                        {c.experimental && (
                                            <span className="ml-1 text-muted-foreground">
                                                {t("experimental")}
                                            </span>
                                        )}
                                    </SelectItem>
                                ))}
                                {connectChannels.length > 0 && (
                                    <>
                                        <SelectSeparator />
                                        <SelectItem
                                            value={CONNECT_VALUE}
                                            className="text-xs"
                                        >
                                            {t("connectMore")}
                                        </SelectItem>
                                    </>
                                )}
                            </SelectContent>
                        </Select>
                        {models.length > 0 && (
                            <Select
                                value={
                                    models.includes(model) ? model : undefined
                                }
                                onValueChange={pickModel}
                            >
                                <SelectTrigger className="h-8 min-w-0 flex-1 text-xs">
                                    <SelectValue placeholder={t("pickModel")} />
                                </SelectTrigger>
                                <SelectContent>
                                    {models.map((m) => (
                                        <SelectItem
                                            key={m}
                                            value={m}
                                            className="text-xs"
                                        >
                                            {m}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    </div>
                ) : (
                    <div className="flex-1 text-sm font-medium">
                        {t("title")}
                    </div>
                )}
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() => setOpen(false)}
                    title={t("close")}
                >
                    <X className="h-4 w-4" />
                </Button>
            </div>

            {/* Conversation */}
            <div
                ref={scrollRef}
                className="flex-1 space-y-3 overflow-y-auto px-3 py-3"
            >
                {channels === null && !failed && (
                    <div className="flex justify-center py-8 text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                    </div>
                )}
                {failed && (
                    <p className="text-sm text-muted-foreground">
                        {t("channelsFailed")}
                    </p>
                )}
                {(noKey || showConnect) && channels && (
                    <div className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
                        <div className="flex items-center gap-1.5 font-medium">
                            <KeyRound className="h-4 w-4 text-amber-500" />
                            {channels.length === 0
                                ? t("noChannelTitle")
                                : t("connectTitle")}
                        </div>
                        <p className="text-xs text-muted-foreground">
                            {channels.length === 0
                                ? t("noChannelBody")
                                : t("connectBody")}
                        </p>
                        {connectChannels.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {connectChannels.map((c) => (
                                    <Button
                                        key={c.pluginId}
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 bg-background px-2 text-xs"
                                        onClick={() => setConnectKey(c.envKey)}
                                    >
                                        <ChannelLabel
                                            pluginId={c.pluginId}
                                            names={names}
                                        />
                                    </Button>
                                ))}
                            </div>
                        )}
                        {showConnect && !noKey && (
                            <button
                                type="button"
                                className="text-xs text-muted-foreground underline underline-offset-4"
                                onClick={() => setShowConnect(false)}
                            >
                                {t("connectLater")}
                            </button>
                        )}
                    </div>
                )}
                {current && entries.length === 0 && (
                    <div className="space-y-2 pt-2 text-sm text-muted-foreground">
                        <p>{t("emptyHint")}</p>
                        {[t("example1"), t("example2"), t("example3")].map(
                            (example) => (
                                <button
                                    key={example}
                                    type="button"
                                    className="w-full rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent"
                                    onClick={() => setInput(example)}
                                >
                                    {example}
                                </button>
                            ),
                        )}
                    </div>
                )}
                {entries.map((entry, i) => (
                    <AgentEntryView
                        // Append-only list: the index is stable.
                        key={`${entry.kind}-${i}`}
                        entry={entry}
                        isLast={i === entries.length - 1}
                    />
                ))}
                {showThinking && (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("thinking")}
                    </div>
                )}
            </div>

            {/* Attachments */}
            {attachments.length > 0 && (
                <div className="flex flex-wrap gap-1 px-3 pb-1">
                    {attachments.map((a) => (
                        <span
                            key={a.index}
                            className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs"
                        >
                            #{a.index} {a.name}
                            <button
                                type="button"
                                onClick={() => removeAttachment(a.index)}
                                disabled={busy}
                                className="hover:text-destructive"
                                aria-label={t("removeAttachment")}
                            >
                                <X className="h-3 w-3" />
                            </button>
                        </span>
                    ))}
                </div>
            )}

            {/* Composer */}
            <div className="border-t p-2">
                <Textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                        if (
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing
                        ) {
                            e.preventDefault();
                            handleSend();
                        }
                    }}
                    placeholder={t("placeholder")}
                    className="max-h-[160px] min-h-[64px] resize-none text-sm"
                    disabled={!current}
                />
                <div className="mt-1.5 flex items-center justify-between">
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={busy || isUploading || !current}
                        title={t("attach")}
                    >
                        {isUploading ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                            <Paperclip className="h-4 w-4" />
                        )}
                    </Button>
                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={handleFiles}
                    />
                    {busy ? (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            onClick={stop}
                        >
                            <Square className="mr-1 h-3.5 w-3.5" />
                            {t("stop")}
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            size="icon"
                            className="h-8 w-8 bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                            onClick={handleSend}
                            disabled={!input.trim() || !current}
                            title={t("send")}
                        >
                            <ArrowUp className="h-4 w-4" />
                        </Button>
                    )}
                </div>
            </div>

            <MissingKeyDialog
                purpose="agent"
                request={
                    connectKey
                        ? { key: connectKey }
                        : missingKey
                          ? { key: missingKey }
                          : null
                }
                onClose={closeKeyDialog}
            />
        </aside>
    );
}
