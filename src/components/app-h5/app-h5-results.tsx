"use client";

import { Check, Copy, Download, FileIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { AppOutput } from "@/lib/app/app-snapshot";
import type { AppH5Backend } from "./app-h5-model";

export interface ResultItem {
    output: AppOutput;
    values: string[];
}

/** The outputs of a finished run that hold something, in App order. */
export function resultItems(
    outputs: AppOutput[],
    values: Record<string, string[]>,
): ResultItem[] {
    return outputs
        .map((output) => ({ output, values: values[output.name] ?? [] }))
        .filter((r) => r.values.length > 0);
}

function isFileOutput(output: AppOutput) {
    return output.type !== "text" && output.type !== "text[]";
}

/** File outputs' keys, for "save all". */
export function savableKeys(items: ResultItem[]): string[] {
    return items.filter((r) => isFileOutput(r.output)).flatMap((r) => r.values);
}

const fileName = (key: string) => key.split("/").pop() || "file";

/**
 * Save files to the device: the share sheet on phones that can share files
 * (that is how a picture reaches the photo album), else plain downloads.
 */
export async function saveToDevice(
    backend: AppH5Backend,
    keys: string[],
): Promise<void> {
    if (keys.length === 0) return;
    try {
        const files = await Promise.all(
            keys.map(async (key) => {
                const res = await fetch(backend.fileUrl(key));
                const blob = await res.blob();
                return new File([blob], fileName(key), { type: blob.type });
            }),
        );
        if (navigator.canShare?.({ files })) {
            await navigator.share({ files });
            return;
        }
    } catch (e) {
        // The user closed the share sheet: nothing more to do.
        if (e instanceof DOMException && e.name === "AbortError") return;
    }
    for (const key of keys) {
        const a = document.createElement("a");
        a.href = backend.fileUrl(key);
        a.download = fileName(key);
        document.body.appendChild(a);
        a.click();
        a.remove();
    }
}

function SaveButton({ onClick }: { onClick: () => void }) {
    const t = useTranslations("AppPage");
    return (
        <button
            type="button"
            aria-label={t("save")}
            onClick={onClick}
            className="absolute right-2 bottom-2 flex size-8 items-center justify-center rounded-full bg-white/90 text-[#14171f] shadow"
        >
            <Download className="size-4" />
        </button>
    );
}

function TextResult({ text }: { text: string }) {
    const t = useTranslations("AppPage");
    const [copied, setCopied] = useState(false);
    return (
        <div className="rounded-2xl bg-[#f6f7f9] p-3">
            <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                {text}
            </p>
            <div className="mt-1 flex justify-end">
                <button
                    type="button"
                    onClick={() => {
                        void navigator.clipboard?.writeText(text);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                    }}
                    className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[#4b5563]"
                >
                    {copied ? (
                        <Check className="size-3.5 text-[#16a34a]" />
                    ) : (
                        <Copy className="size-3.5" />
                    )}
                    {copied ? t("copied") : t("copy")}
                </button>
            </div>
        </div>
    );
}

function ResultBlock({
    item,
    backend,
}: {
    item: ResultItem;
    backend: AppH5Backend;
}) {
    const { output, values } = item;
    const save = (key: string) => void saveToDevice(backend, [key]);

    if (!isFileOutput(output)) {
        return (
            <div className="flex flex-col gap-2">
                {values.map((text, i) => (
                    // Texts can repeat; their order is their identity.
                    <TextResult key={`${i}:${text.length}`} text={text} />
                ))}
            </div>
        );
    }
    if (output.type === "image") {
        return (
            <div className="grid grid-cols-2 gap-2.5">
                {values.map((key) => (
                    <div
                        key={key}
                        className="relative overflow-hidden rounded-2xl bg-[#f3f4f6]"
                    >
                        <a
                            href={backend.fileUrl(key)}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            <img
                                src={backend.fileUrl(key)}
                                alt=""
                                className="aspect-[3/4] w-full object-cover"
                            />
                        </a>
                        <SaveButton onClick={() => save(key)} />
                    </div>
                ))}
            </div>
        );
    }
    if (output.type === "video") {
        return (
            <div className="flex flex-col gap-2.5">
                {values.map((key) => (
                    <div
                        key={key}
                        className="relative overflow-hidden rounded-2xl bg-black"
                    >
                        <video
                            src={backend.fileUrl(key)}
                            controls
                            playsInline
                            className="w-full"
                        />
                        <SaveButton onClick={() => save(key)} />
                    </div>
                ))}
            </div>
        );
    }
    if (output.type === "audio") {
        return (
            <div className="flex flex-col gap-2">
                {values.map((key) => (
                    <div key={key} className="flex items-center gap-2">
                        <audio
                            src={backend.fileUrl(key)}
                            controls
                            className="min-w-0 flex-1"
                        />
                        <button
                            type="button"
                            onClick={() => save(key)}
                            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#f6f7f9]"
                        >
                            <Download className="size-4" />
                        </button>
                    </div>
                ))}
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-2">
            {values.map((key) => (
                <button
                    key={key}
                    type="button"
                    onClick={() => save(key)}
                    className="flex items-center gap-2 rounded-2xl bg-[#f6f7f9] px-3 py-3 text-left text-sm"
                >
                    <FileIcon className="size-5 shrink-0 text-[#6b7280]" />
                    <span className="min-w-0 flex-1 truncate">
                        {fileName(key)}
                    </span>
                    <Download className="size-4 shrink-0" />
                </button>
            ))}
        </div>
    );
}

export function AppH5Results({
    items,
    backend,
}: {
    items: ResultItem[];
    backend: AppH5Backend;
}) {
    const t = useTranslations("AppPage");
    if (items.length === 0) {
        return <p className="text-sm text-[#6b7280]">{t("noResults")}</p>;
    }
    return (
        <div className="flex flex-col gap-4">
            {items.map((item) => (
                <div key={item.output.name} className="flex flex-col gap-2">
                    {items.length > 1 && item.output.label && (
                        <span className="text-xs font-semibold text-[#6b7280]">
                            {item.output.label}
                        </span>
                    )}
                    <ResultBlock item={item} backend={backend} />
                </div>
            ))}
        </div>
    );
}
