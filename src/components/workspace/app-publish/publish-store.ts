"use client";

/**
 * State shared by the publish mode's two halves (the phone preview over the
 * canvas, the panel on the right): the workflow's App as the server knows
 * it, the author's draft, and the server calls that change the App.
 */

import { create } from "zustand";
import type { AppParamRef } from "@/lib/app/app-snapshot";
import type { PaidPlugin } from "@/lib/plugins/plugin-billing";
import {
    type AuthorApp,
    initialDraft,
    type PublishDraft,
} from "./publish-draft";

/** Where the live preview run is remembered across reloads. */
export const PREVIEW_RUN_KEY = "tongflow-app-preview-run";
/** The workflow that run belongs to. */
const PREVIEW_OWNER_KEY = "tongflow-app-preview-workflow";

/** Forget a remembered preview run that belongs to another workflow. */
export function claimPreviewRun(workflowId: number | null) {
    try {
        const owner = localStorage.getItem(PREVIEW_OWNER_KEY);
        if (owner !== String(workflowId)) {
            localStorage.removeItem(PREVIEW_RUN_KEY);
            localStorage.setItem(PREVIEW_OWNER_KEY, String(workflowId));
        }
    } catch {
        /* private mode: the preview just doesn't resume */
    }
}

/** Why the server refused to publish (`reason.code` of the 400). */
export type PublishRefusal =
    | "empty"
    | "invalid"
    | "nothingToRun"
    | "invalidParam"
    | "pluginNotInstalled"
    | "browserPlugin"
    | "unknown";

export class PublishError extends Error {
    constructor(readonly refusal: PublishRefusal) {
        super(refusal);
        this.name = "PublishError";
    }
}

/** A preview run waiting for the author to confirm (paid, or unnamed). */
export interface PendingRunQuestion {
    isNew: boolean;
    paidPlugins: PaidPlugin[] | null;
    answer: (name: { name: string; description: string } | null) => void;
}

interface PublishState {
    /** The workflow `app` and `draft` belong to; null when unsaved. */
    workflowId: number | null;
    /** Bumped by every `load`: the preview starts over. */
    loadSeq: number;
    /**
     * The mode itself is saving the workflow: a first save hands the canvas
     * a new id, which must not reload the App and wipe the draft.
     */
    savingOwnWorkflow: boolean;
    app: AuthorApp | null;
    loading: boolean;
    draft: PublishDraft;
    question: PendingRunQuestion | null;

    /** Point the mode at a workflow and fetch its App. */
    load: (
        workflowId: number | null,
        workflow: { name: string; description: string },
    ) => Promise<void>;
    setDraft: (patch: Partial<PublishDraft>) => void;
    toggleParam: (ref: AppParamRef) => void;
    /** Publish or republish the saved workflow `workflowId`. */
    publish: (workflowId: number) => Promise<AuthorApp>;
    /** Change the live App (status, run limit, link, name, …). */
    update: (patch: Record<string, unknown>) => Promise<AuthorApp>;
    ask: (question: PendingRunQuestion | null) => void;
    /** Save the workflow from this mode, keeping the draft. */
    saveOwnWorkflow: (save: () => Promise<number>) => Promise<number>;
}

async function readApp(res: Response): Promise<AuthorApp> {
    const body = (await res.json().catch(() => ({}))) as {
        app?: AuthorApp;
        reason?: { code?: string };
    };
    if (!res.ok || !body.app) {
        const code = body.reason?.code;
        throw new PublishError(
            code &&
                [
                    "empty",
                    "invalid",
                    "nothingToRun",
                    "invalidParam",
                    "pluginNotInstalled",
                    "browserPlugin",
                ].includes(code)
                ? (code as PublishRefusal)
                : "unknown",
        );
    }
    return body.app;
}

export const usePublishStore = create<PublishState>((set, get) => ({
    workflowId: null,
    loadSeq: 0,
    savingOwnWorkflow: false,
    app: null,
    loading: false,
    draft: { name: "", description: "", cover: null, exposedParams: [] },
    question: null,

    async load(workflowId, workflow) {
        // Before the preview mounts and reads it.
        claimPreviewRun(workflowId);
        set({
            workflowId,
            loadSeq: get().loadSeq + 1,
            app: null,
            loading: workflowId !== null,
            draft: initialDraft(null, workflow),
        });
        if (workflowId === null) return;
        try {
            const res = await fetch(`/api/workflow/${workflowId}/app`, {
                cache: "no-store",
            });
            const body = (await res.json()) as { app?: AuthorApp | null };
            // A newer load (another workflow opened) wins.
            if (get().workflowId !== workflowId) return;
            const app = body.app ?? null;
            set({
                app,
                loading: false,
                draft: initialDraft(app, workflow),
            });
        } catch {
            if (get().workflowId === workflowId) set({ loading: false });
        }
    },

    setDraft(patch) {
        set({ draft: { ...get().draft, ...patch } });
    },

    toggleParam(ref) {
        const { draft } = get();
        const on = draft.exposedParams.some(
            (p) => p.nodeId === ref.nodeId && p.field === ref.field,
        );
        set({
            draft: {
                ...draft,
                exposedParams: on
                    ? draft.exposedParams.filter(
                          (p) =>
                              !(
                                  p.nodeId === ref.nodeId &&
                                  p.field === ref.field
                              ),
                      )
                    : [...draft.exposedParams, ref],
            },
        });
    },

    async publish(workflowId) {
        const { draft, app: existing } = get();
        const res = await fetch(`/api/workflow/${workflowId}/app`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                name: draft.name.trim() || undefined,
                description: draft.description,
                // A first publish without a cover takes the workflow's.
                ...(draft.cover || existing ? { cover: draft.cover } : {}),
                exposedParams: draft.exposedParams,
            }),
        });
        const app = await readApp(res);
        set({ workflowId, app });
        return app;
    },

    async update(patch) {
        const { workflowId } = get();
        const res = await fetch(`/api/workflow/${workflowId}/app`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
        });
        const app = await readApp(res);
        set({ app });
        return app;
    },

    ask(question) {
        set({ question });
    },

    async saveOwnWorkflow(save) {
        set({ savingOwnWorkflow: true });
        try {
            const workflowId = await save();
            set({ workflowId });
            claimPreviewRun(workflowId);
            return workflowId;
        } finally {
            set({ savingOwnWorkflow: false });
        }
    },
}));
