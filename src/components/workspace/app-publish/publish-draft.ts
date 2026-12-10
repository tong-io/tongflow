/**
 * The publish mode's model, free of React and I/O: the App as it would look
 * if published from the current canvas right now (the phone preview), the
 * node parameters an author may expose, and the author-side App record.
 */

import type { Edge, Node } from "@xyflow/react";
import {
    type AppParamRef,
    type AppSnapshotError,
    appParamKey,
    appSnapshotView,
    buildAppSnapshot,
    exposableParamFields,
} from "@/lib/app/app-snapshot";
import type { AppH5View } from "../../app-h5/app-h5-model";

/** The App as the publish panel sees it (`GET /api/workflow/<id>/app`). */
export interface AuthorApp {
    id: number;
    /** Whose run a link run is (see the App store): limits and revoking are the author's only when it is theirs. */
    runsAs: "author" | "viewer";
    workflowId: number;
    token: string;
    path: string;
    name: string;
    description: string | null;
    cover: string | null;
    status: "live" | "offline";
    maxRuns: number | null;
    runCount: number;
    publishedAt: string | null;
    exposedParams: AppParamRef[];
    /** The saved workflow differs from what was published. */
    workflowChanged: boolean;
}

/** What the author is editing before (re)publishing. */
export interface PublishDraft {
    name: string;
    description: string;
    cover: string | null;
    exposedParams: AppParamRef[];
}

/** A parameter the author may tick in the panel. */
export interface ParamOption extends AppParamRef {
    key: string;
    nodeType: string;
    nodeLabel?: string;
    type: string;
}

export type PreviewModel =
    | { ok: true; view: AppH5View; paramOptions: ParamOption[] }
    | { ok: false; error: AppSnapshotError };

/**
 * The phone preview for the current canvas (`nodes` with default plugins
 * already filled) and draft. Ticked parameters the canvas no longer offers
 * (a node deleted, a field wired up) are dropped rather than failing.
 */
export function previewModel(
    nodes: Node[],
    edges: Edge[],
    draft: PublishDraft,
): PreviewModel {
    const base = buildAppSnapshot({
        nodes,
        edges,
        name: draft.name,
        exposedParams: [],
    });
    if (!base.ok) return base;

    const workflow = base.snapshot.workflow;
    const paramOptions: ParamOption[] = workflow.executableNodes.flatMap(
        (node) =>
            exposableParamFields(workflow, node.id).map(({ field, type }) => ({
                key: appParamKey({ nodeId: node.id, field }),
                nodeId: node.id,
                field,
                nodeType: node.type,
                ...(node.label ? { nodeLabel: node.label } : {}),
                type,
            })),
    );
    const offered = new Set(paramOptions.map((o) => o.key));
    const exposedParams = draft.exposedParams.filter((p) =>
        offered.has(appParamKey(p)),
    );

    const built = exposedParams.length
        ? buildAppSnapshot({
              nodes,
              edges,
              name: draft.name,
              exposedParams,
          })
        : base;
    if (!built.ok) return built;

    return {
        ok: true,
        paramOptions,
        view: {
            name: draft.name,
            description: draft.description || null,
            cover: draft.cover,
            ...appSnapshotView(built.snapshot),
        },
    };
}

/** The draft a workflow starts from: its App's settings, or the workflow's. */
export function initialDraft(
    app: AuthorApp | null,
    workflow: { name: string; description: string },
): PublishDraft {
    if (app) {
        return {
            name: app.name,
            description: app.description ?? "",
            cover: app.cover,
            exposedParams: app.exposedParams,
        };
    }
    return {
        name: workflow.name,
        description: workflow.description,
        cover: null,
        exposedParams: [],
    };
}

/** The ticked parameters differ from the published ones. */
export function paramsChanged(app: AuthorApp, draft: PublishDraft): boolean {
    const published = new Set(app.exposedParams.map(appParamKey));
    const ticked = new Set(draft.exposedParams.map(appParamKey));
    if (published.size !== ticked.size) return true;
    for (const k of ticked) if (!published.has(k)) return true;
    return false;
}

/**
 * Re-mounts the preview's form when what it shows changes shape (a field or
 * parameter added, removed, or its default changed), so the form never
 * holds values for fields that are gone.
 */
export function previewFormKey(view: AppH5View): string {
    return JSON.stringify([
        view.fields.map((f) => [f.key, f.required, f.defaultValue ?? null]),
        view.params.map((p) => [p.key, p.defaultValue ?? null]),
    ]);
}
