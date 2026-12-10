/**
 * The App H5 page's model, free of React and I/O: what the page shows, the
 * backend it talks to (an App link, or the editor's preview), the form's
 * values, and how run progress frames fold into the run state.
 */

import type {
    AppField,
    AppFieldValue,
    AppRunRequest,
    AppSnapshotView,
} from "@/lib/app/app-snapshot";

/** Everything the page renders about one App. */
export interface AppH5View extends AppSnapshotView {
    name: string;
    description?: string | null;
    cover?: string | null;
}

/** A refusal the page explains to the user (`code` from the App API). */
export class AppH5Error extends Error {
    constructor(
        readonly code: string,
        message?: string,
        /** What the refusal names (e.g. the missing key: `{ key, url }`). */
        readonly params?: Record<string, string | number>,
    ) {
        super(message ?? code);
        this.name = "AppH5Error";
    }
}

/**
 * The code a backend's `run` throws when it asked the user first (e.g. to
 * confirm a paid run) and they declined: the page returns to the form.
 */
export const CANCELLED = "CANCELLED";

/**
 * The code for a call refused because the user is not signed in (where
 * each person runs an App on their own account). The host's sign-in flow
 * takes over; the page keeps the form as it was.
 */
export const SIGN_IN_REQUIRED = "SIGN_IN_REQUIRED";

/** One SSE frame of a run (`/api/task/wait` shape). */
export interface AppRunFrame {
    status: string;
    nodeId?: string;
    data?: Record<string, unknown>;
}

/** Where the page uploads, runs and reads files. */
export interface AppH5Backend {
    fileUrl(fileKey: string): string;
    upload(
        file: File,
        onProgress?: (percent: number) => void,
    ): Promise<{ fileKey: string }>;
    /** Starts a run; throws `AppH5Error` on a refusal. */
    run(request: AppRunRequest): Promise<{ taskId: string }>;
    /**
     * Follows a run. `onEnd` fires once: with `null` when the stream closed,
     * with an error when it could not be followed (`notFound`: the run is
     * gone, e.g. the server restarted). Returns an unsubscribe.
     */
    watch(
        taskId: string,
        onFrame: (frame: AppRunFrame) => void,
        onEnd: (error: null | "notFound" | "network" | AppH5Error) => void,
    ): () => void;
    stop(taskId: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Form                                                                */
/* ------------------------------------------------------------------ */

export type FormValues = {
    fields: Record<string, AppFieldValue>;
    params: Record<string, unknown>;
};

export function initialFormValues(view: AppH5View): FormValues {
    const fields: Record<string, AppFieldValue> = {};
    for (const f of view.fields) {
        if (f.defaultValue) fields[f.key] = { ...f.defaultValue };
    }
    const params: Record<string, unknown> = {};
    for (const p of view.params) {
        if (p.defaultValue !== undefined) params[p.key] = p.defaultValue;
    }
    return { fields, params };
}

/**
 * The form as it was left (e.g. before signing in sent the page away),
 * over the App's defaults. Values for fields or parameters the App no
 * longer has are dropped; anything malformed is ignored.
 */
export function restoreFormValues(
    view: AppH5View,
    stored: unknown,
): FormValues {
    const values = initialFormValues(view);
    if (!stored || typeof stored !== "object") return values;
    const { fields, params } = stored as Partial<
        Record<keyof FormValues, unknown>
    >;
    const isStrings = (v: unknown): v is string[] =>
        Array.isArray(v) && v.every((x) => typeof x === "string");
    if (fields && typeof fields === "object") {
        for (const f of view.fields) {
            const v = (fields as Record<string, unknown>)[f.key] as
                | AppFieldValue
                | undefined;
            if (!v || typeof v !== "object") continue;
            const next: AppFieldValue = {};
            if (isStrings(v.texts)) next.texts = v.texts;
            if (isStrings(v.fileKeys)) next.fileKeys = v.fileKeys;
            if (next.texts || next.fileKeys) values.fields[f.key] = next;
        }
    }
    if (params && typeof params === "object") {
        for (const p of view.params) {
            const v = (params as Record<string, unknown>)[p.key];
            if (v === undefined) continue;
            if (
                v === null ||
                ["string", "number", "boolean"].includes(typeof v)
            ) {
                values.params[p.key] = v;
            }
        }
    }
    return values;
}

export function fieldHasValue(field: AppField, values: FormValues): boolean {
    const v = values.fields[field.key];
    if (!v) return false;
    return field.dataType === "text"
        ? (v.texts ?? []).some((t) => t.trim() !== "")
        : (v.fileKeys ?? []).length > 0;
}

/** Required fields still empty, in form order. */
export function missingFields(view: AppH5View, values: FormValues): AppField[] {
    return view.fields.filter((f) => f.required && !fieldHasValue(f, values));
}

/** The run request for the current form: only fields and params that hold a value. */
export function buildRunRequest(
    view: AppH5View,
    values: FormValues,
): AppRunRequest {
    const inputs: Record<string, AppFieldValue> = {};
    for (const f of view.fields) {
        if (!fieldHasValue(f, values)) continue;
        const v = values.fields[f.key];
        inputs[f.key] =
            f.dataType === "text"
                ? { texts: (v.texts ?? []).filter((t) => t.trim() !== "") }
                : { fileKeys: v.fileKeys ?? [] };
    }
    const params: Record<string, unknown> = {};
    for (const p of view.params) {
        const v = values.params[p.key];
        if (v !== undefined && v !== null && v !== "") params[p.key] = v;
    }
    return { inputs, params };
}

/* ------------------------------------------------------------------ */
/* Run state                                                           */
/* ------------------------------------------------------------------ */

export type RunState =
    | { phase: "idle" }
    | { phase: "starting" }
    | {
          phase: "running";
          taskId: string;
          /** Steps finished so far (node ids). */
          done: string[];
          /** The step running now. */
          current?: string;
          /** Progress the plugin reports for the current step, 0–100. */
          percent?: number;
      }
    | { phase: "done"; taskId: string; outputs: Record<string, string[]> }
    | {
          phase: "failed";
          code?: string;
          detail?: string;
          /** What the failure names, e.g. a missing key (`errorParams`). */
          params?: Record<string, string | number>;
      }
    | { phase: "stopped" };

export function runningState(taskId: string): RunState {
    return { phase: "running", taskId, done: [] };
}

function outputsOf(data: Record<string, unknown> | undefined) {
    const out: Record<string, string[]> = {};
    for (const [name, values] of Object.entries(data ?? {})) {
        if (Array.isArray(values)) {
            out[name] = values.filter(
                (v): v is string => typeof v === "string",
            );
        }
    }
    return out;
}

function failureDetail(data: Record<string, unknown> | undefined) {
    if (!data) return undefined;
    const errors = Array.isArray(data.errors)
        ? data.errors.filter((e): e is string => typeof e === "string")
        : [];
    const pick = [data.error, errors[0], data.message].find(
        (v): v is string => typeof v === "string" && v.trim() !== "",
    );
    return pick;
}

/** Fold one progress frame into the run state. */
export function reduceRunFrame(state: RunState, frame: AppRunFrame): RunState {
    if (state.phase !== "running") return state;
    switch (frame.status) {
        case "NODE_STARTED":
            return frame.nodeId
                ? { ...state, current: frame.nodeId, percent: undefined }
                : state;
        case "NODE_COMPLETED":
            if (!frame.nodeId || state.done.includes(frame.nodeId)) {
                return state;
            }
            return {
                ...state,
                done: [...state.done, frame.nodeId],
                current:
                    state.current === frame.nodeId ? undefined : state.current,
                percent: undefined,
            };
        case "RUNNING": {
            const p = frame.data?.percent;
            return typeof p === "number" && Number.isFinite(p)
                ? { ...state, percent: Math.max(0, Math.min(100, p)) }
                : state;
        }
        case "WORKFLOW_COMPLETED":
            return {
                phase: "done",
                taskId: state.taskId,
                outputs: outputsOf(
                    frame.data?.outputs as Record<string, unknown>,
                ),
            };
        // A finished run replays as one terminal frame whose data is the
        // stored result: the outputs map, or the error envelope.
        case "COMPLETED":
            return {
                phase: "done",
                taskId: state.taskId,
                outputs: outputsOf(frame.data),
            };
        case "WORKFLOW_FAILED":
        case "FAILED": {
            const code = frame.data?.errorCode;
            const params = frame.data?.errorParams;
            return {
                phase: "failed",
                ...(typeof code === "string" ? { code } : {}),
                detail: failureDetail(frame.data),
                ...(params && typeof params === "object"
                    ? { params: params as Record<string, string | number> }
                    : {}),
            };
        }
        case "CANCELLED":
        case "WORKFLOW_CANCELLED":
            return { phase: "stopped" };
        default:
            return state;
    }
}

/** 0–100 for the progress bar. */
export function runProgress(state: RunState, totalSteps: number): number {
    if (state.phase === "done") return 100;
    if (state.phase !== "running" || totalSteps === 0) return 0;
    const partial = state.current ? (state.percent ?? 0) / 100 : 0;
    return Math.min(
        99,
        Math.round(((state.done.length + partial) / totalSteps) * 100),
    );
}
