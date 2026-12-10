"use client";

import { FileIcon, Loader2, Minus, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import type { AppField, AppFieldValue, AppParam } from "@/lib/app/app-snapshot";
import { type AppH5Backend, AppH5Error } from "./app-h5-model";
import { MODEL_FILE_ACCEPT } from "./model-file-accept";

const MAX_FILES = 9;

const ACCEPT: Partial<Record<AppField["dataType"], string>> = {
    image: "image/*",
    video: "video/*",
    audio: "audio/*",
    model: MODEL_FILE_ACCEPT,
};

const UPLOAD_LABEL: Record<AppField["dataType"], string> = {
    text: "uploadFile",
    image: "uploadImage",
    video: "uploadVideo",
    audio: "uploadAudio",
    model: "uploadModel",
    file: "uploadFile",
};

/** A white rounded card holding one question of the form. */
export function AppH5Card({ children }: { children: React.ReactNode }) {
    return (
        <section className="mx-4 mt-3 flex flex-col gap-2.5 rounded-[20px] border border-[#eceef1] bg-white p-4">
            {children}
        </section>
    );
}

/** A field's title row: name, required mark, and the "?" note. */
function FieldLabel({
    label,
    required,
    help,
}: {
    label: string;
    required?: boolean;
    help?: string;
}) {
    const t = useTranslations("AppPage");
    const [open, setOpen] = useState(false);
    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-[15px] font-semibold">
                <span>{label}</span>
                {required && (
                    <span className="text-xs font-medium text-[#ef4444]">
                        * {t("required")}
                    </span>
                )}
                {help && (
                    <button
                        type="button"
                        aria-label={t("help")}
                        aria-expanded={open}
                        onClick={() => setOpen((v) => !v)}
                        className="flex size-[18px] items-center justify-center rounded-full bg-[#e5e7eb] text-[11px] font-bold text-[#4b5563]"
                    >
                        ?
                    </button>
                )}
            </div>
            {help && open && (
                <p className="rounded-xl bg-[#14171f] px-3 py-2 text-[13px] leading-relaxed text-white">
                    {help}
                </p>
            )}
        </div>
    );
}

export function useFieldLabel() {
    const t = useTranslations();
    return (field: Pick<AppField, "label" | "dataType">) =>
        field.label?.trim() ||
        t(`Workspace.appView.fieldType.${field.dataType}`);
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

function TextInput({
    value,
    onChange,
}: {
    value: AppFieldValue | undefined;
    onChange: (v: AppFieldValue) => void;
}) {
    const t = useTranslations("AppPage");
    return (
        <textarea
            value={value?.texts?.[0] ?? ""}
            onChange={(e) => onChange({ texts: [e.target.value] })}
            placeholder={t("textPlaceholder")}
            rows={3}
            className="w-full resize-none rounded-[14px] border-[1.5px] border-[#eceef1] bg-white p-3 text-[16px] leading-relaxed outline-none focus:border-[#14171f]"
        />
    );
}

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

function FileThumb({
    url,
    fileKey,
    dataType,
    onRemove,
}: {
    url: string;
    fileKey: string;
    dataType: AppField["dataType"];
    onRemove: () => void;
}) {
    const t = useTranslations("AppPage");
    return (
        <div className="relative aspect-square overflow-hidden rounded-2xl bg-[#f3f4f6]">
            {dataType === "image" ? (
                <img src={url} alt="" className="size-full object-cover" />
            ) : dataType === "video" ? (
                <video
                    src={url}
                    muted
                    playsInline
                    preload="metadata"
                    className="size-full object-cover"
                />
            ) : (
                <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-[#6b7280]">
                    <FileIcon className="size-6" strokeWidth={1.6} />
                    <span className="max-w-full truncate text-[11px]">
                        {fileKey.split("/").pop()}
                    </span>
                </div>
            )}
            <button
                type="button"
                aria-label={t("remove")}
                onClick={onRemove}
                className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full bg-black/55 text-white"
            >
                <X className="size-3.5" />
            </button>
        </div>
    );
}

function FileInput({
    field,
    value,
    onChange,
    backend,
}: {
    field: AppField;
    value: AppFieldValue | undefined;
    onChange: (v: AppFieldValue) => void;
    backend: AppH5Backend;
}) {
    const t = useTranslations("AppPage");
    const inputRef = useRef<HTMLInputElement>(null);
    const [progress, setProgress] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const keys = value?.fileKeys ?? [];
    // Latest keys for uploads finishing after other changes.
    const keysRef = useRef(keys);
    keysRef.current = keys;

    const pick = async (files: FileList | null) => {
        if (!files || files.length === 0) return;
        setError(null);
        const room = MAX_FILES - keysRef.current.length;
        for (const file of Array.from(files).slice(0, room)) {
            setProgress(0);
            try {
                const { fileKey } = await backend.upload(file, setProgress);
                onChange({ fileKeys: [...keysRef.current, fileKey] });
            } catch (e) {
                setError(
                    e instanceof AppH5Error && e.code === "APP_UPLOAD_TOO_LARGE"
                        ? t("uploadTooLarge")
                        : t("uploadFailed"),
                );
                break;
            }
        }
        setProgress(null);
        if (inputRef.current) inputRef.current.value = "";
    };

    const uploading = progress !== null;
    const tile = (big: boolean) => (
        <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className={
                big
                    ? "flex h-[150px] w-full flex-col items-center justify-center gap-1 rounded-2xl border-[1.5px] border-dashed border-[#cfd5dd] bg-[#f6f7f9] text-[#6b7280]"
                    : "flex aspect-square flex-col items-center justify-center gap-1 rounded-2xl border-[1.5px] border-dashed border-[#cfd5dd] bg-[#f6f7f9] text-[#6b7280]"
            }
        >
            {uploading ? (
                <>
                    <Loader2 className="size-5 animate-spin" />
                    <span className="text-xs">
                        {t("uploading", { percent: progress })}
                    </span>
                </>
            ) : big ? (
                <>
                    <Plus className="size-7" strokeWidth={1.6} />
                    <span className="text-sm">
                        {t(UPLOAD_LABEL[field.dataType])}
                    </span>
                    <span className="text-[11px] text-[#9ca3af]">
                        {t("uploadLimit")}
                    </span>
                </>
            ) : (
                <>
                    <Plus className="size-5" strokeWidth={1.6} />
                    <span className="text-[11px]">{t("addMore")}</span>
                </>
            )}
        </button>
    );

    return (
        <div className="flex flex-col gap-2">
            <input
                ref={inputRef}
                type="file"
                multiple
                accept={ACCEPT[field.dataType]}
                className="hidden"
                onChange={(e) => void pick(e.target.files)}
            />
            {keys.length === 0 ? (
                tile(true)
            ) : (
                <div className="grid grid-cols-3 gap-2">
                    {keys.map((key) => (
                        <FileThumb
                            key={key}
                            url={backend.fileUrl(key)}
                            fileKey={key}
                            dataType={field.dataType}
                            onRemove={() =>
                                onChange({
                                    fileKeys: keys.filter((k) => k !== key),
                                })
                            }
                        />
                    ))}
                    {keys.length < MAX_FILES && tile(false)}
                </div>
            )}
            {field.dataType === "audio" &&
                keys.map((key) => (
                    <audio
                        key={key}
                        src={backend.fileUrl(key)}
                        controls
                        className="w-full"
                    />
                ))}
            {error && <p className="text-xs text-[#ef4444]">{error}</p>}
        </div>
    );
}

/** One field of the form, as a card. */
export function AppH5FieldCard({
    field,
    value,
    onChange,
    backend,
}: {
    field: AppField;
    value: AppFieldValue | undefined;
    onChange: (v: AppFieldValue) => void;
    backend: AppH5Backend;
}) {
    const label = useFieldLabel();
    return (
        <AppH5Card>
            <FieldLabel
                label={label(field)}
                required={field.required}
                help={field.comment}
            />
            {field.dataType === "text" ? (
                <TextInput value={value} onChange={onChange} />
            ) : (
                <FileInput
                    field={field}
                    value={value}
                    onChange={onChange}
                    backend={backend}
                />
            )}
        </AppH5Card>
    );
}

/* ------------------------------------------------------------------ */
/* Exposed parameters                                                  */
/* ------------------------------------------------------------------ */

export function useParamLabel() {
    const t = useTranslations("Workspace.nodes");
    return (param: Pick<AppParam, "field">) => {
        for (const ns of ["common", "params"]) {
            const key = `${ns}.${param.field}`;
            if (t.has(key)) return t(key);
        }
        return param.field;
    };
}

export function useNodeTitle() {
    const t = useTranslations("Workspace.nodes.titles");
    return (nodeType: string, label?: string) => {
        if (label?.trim()) return label.trim();
        const key = nodeType.replace(/Node$/, "");
        return t.has(key) ? t(key) : nodeType;
    };
}

function ParamControl({
    param,
    value,
    onChange,
}: {
    param: AppParam;
    value: unknown;
    onChange: (v: unknown) => void;
}) {
    if (param.type === "boolean") {
        const on = value === true;
        return (
            <button
                type="button"
                role="switch"
                aria-checked={on}
                onClick={() => onChange(!on)}
                className={`relative h-7 w-12 rounded-full transition-colors ${on ? "bg-[#14171f]" : "bg-[#d1d5db]"}`}
            >
                <span
                    className={`absolute top-0.5 size-6 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`}
                />
            </button>
        );
    }
    if (param.type === "integer") {
        const n = typeof value === "number" ? value : 0;
        return (
            <div className="flex w-max items-center overflow-hidden rounded-xl border-[1.5px] border-[#eceef1]">
                <button
                    type="button"
                    onClick={() => onChange(n - 1)}
                    className="flex h-10 w-11 items-center justify-center bg-[#f6f7f9]"
                    aria-label="-"
                >
                    <Minus className="size-4" />
                </button>
                <input
                    inputMode="numeric"
                    value={String(n)}
                    onChange={(e) => {
                        const v = Number.parseInt(e.target.value, 10);
                        onChange(Number.isNaN(v) ? 0 : v);
                    }}
                    className="h-10 w-14 bg-white text-center text-[16px] font-bold outline-none"
                />
                <button
                    type="button"
                    onClick={() => onChange(n + 1)}
                    className="flex h-10 w-11 items-center justify-center bg-[#f6f7f9]"
                    aria-label="+"
                >
                    <Plus className="size-4" />
                </button>
            </div>
        );
    }
    if (param.type === "number") {
        return (
            <input
                type="number"
                inputMode="decimal"
                step="any"
                value={typeof value === "number" ? value : ""}
                onChange={(e) =>
                    onChange(
                        e.target.value === ""
                            ? undefined
                            : Number(e.target.value),
                    )
                }
                className="h-11 w-36 rounded-xl border-[1.5px] border-[#eceef1] bg-white px-3 text-[16px] outline-none focus:border-[#14171f]"
            />
        );
    }
    return (
        <input
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value)}
            className="h-11 w-full rounded-xl border-[1.5px] border-[#eceef1] bg-white px-3 text-[16px] outline-none focus:border-[#14171f]"
        />
    );
}

/** The exposed node parameters, together in one card. */
export function AppH5ParamsCard({
    params,
    values,
    onChange,
}: {
    params: AppParam[];
    values: Record<string, unknown>;
    onChange: (key: string, v: unknown) => void;
}) {
    const label = useParamLabel();
    const nodeTitle = useNodeTitle();
    if (params.length === 0) return null;
    return (
        <AppH5Card>
            {params.map((p, i) => (
                <div
                    key={p.key}
                    className={`flex flex-col gap-2 ${i > 0 ? "mt-2 border-t border-[#f1f2f4] pt-3" : ""}`}
                >
                    <div className="flex items-baseline gap-1.5">
                        <span className="text-[15px] font-semibold">
                            {label(p)}
                        </span>
                        <span className="truncate text-xs text-[#9ca3af]">
                            {nodeTitle(p.nodeType, p.nodeLabel)}
                        </span>
                    </div>
                    <ParamControl
                        param={p}
                        value={values[p.key]}
                        onChange={(v) => onChange(p.key, v)}
                    />
                </div>
            ))}
        </AppH5Card>
    );
}
