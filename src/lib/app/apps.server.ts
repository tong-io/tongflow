import "server-only";

import { createHash, randomBytes } from "node:crypto";
import type { Edge, Node } from "@xyflow/react";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { isBrowserPlugin } from "tongflow";
import { getDb, tasks } from "@/db";
import { findMissingRequiredKey } from "@/lib/plugins/missing-env-key";
import { loadPluginEnvDecls } from "@/lib/plugins/plugin-env-manifests.server";
import {
    getPluginConfig,
    loadPluginsRegistry,
} from "@/lib/plugins/plugins-registry.server";
import { loadEnvStore } from "@/lib/settings/env-store.server";
import { fillDefaultPluginIds } from "@/lib/workflow/fill-default-plugins";
import {
    type AppParamRef,
    type AppSnapshot,
    appSnapshotFileKeys,
    appSnapshotView,
    buildAppSnapshot,
} from "./app-snapshot";
import { type AppRow, getAppStore } from "./app-store.server";

export type { AppRow };

/** Error codes the App endpoints answer with (`{ error, code }`). */
export type AppErrorCode =
    | "APP_NOT_FOUND"
    | "APP_OFFLINE"
    | "APP_RUN_LIMIT_REACHED"
    | "APP_NOT_READY"
    | "APP_INVALID_INPUT"
    | "APP_UPLOAD_TOO_LARGE"
    | "APP_TASK_NOT_FOUND"
    | "CONCURRENT_TASK_LIMIT_EXCEEDED";

export function appError(
    status: number,
    code: AppErrorCode,
    message: string,
    extra?: Record<string, unknown>,
) {
    return NextResponse.json(
        { error: message, code, ...extra },
        { status, headers: { "Cache-Control": "no-store" } },
    );
}

/** A fresh share-link token: 192 random bits, URL-safe. */
export function newAppToken(): string {
    return randomBytes(24).toString("base64url");
}

/** Fingerprint of a workflow's saved `flow`, to tell when it has changed. */
export function hashFlow(flow: string): string {
    return createHash("sha256").update(flow).digest("hex");
}

export function parseSnapshot(app: AppRow): AppSnapshot {
    return JSON.parse(app.snapshot) as AppSnapshot;
}

/** Uploads made through an App's link live under this prefix. */
export function appUploadDir(appId: number): string {
    return `apps/${appId}`;
}

/** Task outputs live under `tasks/<taskId>/`. */
function taskIdOfFileKey(fileKey: string): string | null {
    const m = /^tasks\/([^/]+)\//.exec(fileKey);
    return m ? m[1] : null;
}

function normalizeKey(fileKey: string): string {
    return fileKey.replace(/\\/g, "/").replace(/^\/+/, "");
}

/** Uploaded through this App's link (and nothing that escapes the prefix). */
export function isAppUploadKey(app: Pick<AppRow, "id">, fileKey: string) {
    const key = normalizeKey(fileKey);
    return (
        key.startsWith(`${appUploadDir(app.id)}/`) &&
        !key.split("/").includes("..")
    );
}

/**
 * Whether a link holder may read `fileKey`: the App's cover and prefilled
 * field files, files uploaded through the link, and outputs of runs made
 * through the link.
 */
export async function canReadAppFile(
    app: AppRow,
    fileKey: string,
): Promise<boolean> {
    const key = normalizeKey(fileKey);
    if (key.split("/").includes("..")) return false;
    if (app.cover && key === app.cover) return true;
    if (isAppUploadKey(app, key)) return true;
    if (appSnapshotFileKeys(parseSnapshot(app)).has(key)) return true;
    const taskId = taskIdOfFileKey(key);
    if (!taskId) return false;
    const task = await findAppTask(app, taskId);
    return task !== null;
}

/** The App behind a share-link token, if the link is current. */
export async function findAppByToken(token: string): Promise<AppRow | null> {
    if (!token || token.length > 128) return null;
    return getAppStore().findByToken(token);
}

/**
 * Resolve a link for a link-holder endpoint: the App, or the response to
 * answer with (unknown/rotated link, App taken offline).
 */
export async function resolveAppLink(
    token: string,
): Promise<{ app: AppRow } | { response: NextResponse }> {
    const app = await findAppByToken(token);
    if (!app) {
        return {
            response: appError(
                404,
                "APP_NOT_FOUND",
                "This link is no longer valid.",
            ),
        };
    }
    if (app.status !== "live") {
        return {
            response: appError(410, "APP_OFFLINE", "This App is offline."),
        };
    }
    return { app };
}

/** A task, only if it was started through this App. */
export async function findAppTask(app: Pick<AppRow, "id">, taskId: string) {
    const db = await getDb();
    const task = await db.query.tasks.findFirst({
        where: eq(tasks.id, taskId),
    });
    return task && task.appId === app.id ? task : null;
}

/** What a link holder sees: no tokens, no frozen workflow, no counts. */
export function publicAppView(app: AppRow) {
    return {
        name: app.name,
        description: app.description,
        cover: app.cover,
        ...appSnapshotView(parseSnapshot(app)),
    };
}

/** What the author sees in the publish panel. */
export function authorAppView(app: AppRow, currentFlow: string | null) {
    const snapshot = parseSnapshot(app);
    return {
        id: app.id,
        runsAs: getAppStore().runsAs,
        workflowId: app.workflowId,
        token: app.token,
        path: `/app/${app.token}`,
        name: app.name,
        description: app.description,
        cover: app.cover,
        status: app.status,
        maxRuns: app.maxRuns,
        runCount: app.runCount,
        publishedAt: app.publishedAt,
        exposedParams: snapshot.params.map((p) => ({
            nodeId: p.nodeId,
            field: p.field,
        })),
        workflowChanged:
            currentFlow !== null && hashFlow(currentFlow) !== app.sourceHash,
    };
}

export type PublishError =
    | { code: "empty" | "invalid" | "nothingToRun" }
    | { code: "invalidParam"; nodeId: string; field: string }
    | { code: "pluginNotInstalled"; nodeIds: string[] }
    | { code: "browserPlugin"; nodeIds: string[] };

/**
 * Freeze a saved workflow `flow` into a snapshot: fill default plugins the
 * way a run would, then refuse graphs an App cannot run (plugins not
 * installed, browser-only plugins: an App runs on the server).
 */
export function snapshotFromFlow(args: {
    flow: string;
    name: string;
    description?: string;
    exposedParams: AppParamRef[];
}): { ok: true; snapshot: AppSnapshot } | { ok: false; error: PublishError } {
    const parsed = JSON.parse(args.flow) as { nodes?: Node[]; edges?: Edge[] };
    const nodes = fillDefaultPluginIds(
        parsed.nodes ?? [],
        loadPluginsRegistry().nodePluginMap,
    );
    const built = buildAppSnapshot({
        nodes,
        edges: parsed.edges ?? [],
        name: args.name,
        description: args.description,
        exposedParams: args.exposedParams,
    });
    if (!built.ok) return built;

    const missing: string[] = [];
    const browser: string[] = [];
    for (const node of built.snapshot.workflow.executableNodes) {
        const config = node.pluginId ? getPluginConfig(node.pluginId) : null;
        if (!config) missing.push(node.id);
        else if (isBrowserPlugin(config)) browser.push(node.id);
    }
    if (missing.length > 0) {
        return {
            ok: false,
            error: { code: "pluginNotInstalled", nodeIds: missing },
        };
    }
    if (browser.length > 0) {
        return {
            ok: false,
            error: { code: "browserPlugin", nodeIds: browser },
        };
    }
    return built;
}

/** Why a snapshot cannot run right now. */
export type AppNotReady =
    | { code: "pluginNotInstalled"; pluginId: string; message: string }
    | { code: "missingKey"; key: string; url?: string; message: string };

/**
 * Why this snapshot cannot run right now for the current user (a plugin
 * was removed, or a required key is unset in their settings). Checked
 * before a run is accepted, so it never spends one of the link's runs.
 */
export async function appNotReady(
    snapshot: AppSnapshot,
): Promise<AppNotReady | null> {
    const stored = await loadEnvStore();
    const decls = loadPluginEnvDecls();
    for (const node of snapshot.workflow.executableNodes) {
        if (!node.pluginId || !getPluginConfig(node.pluginId)) {
            const pluginId = node.pluginId || node.feature;
            return {
                code: "pluginNotInstalled",
                pluginId,
                message: `plugin ${pluginId} is not installed`,
            };
        }
        const missing = findMissingRequiredKey(decls, node.pluginId, (key) =>
            Boolean(stored[key]?.trim() || process.env[key]?.trim()),
        );
        if (missing) {
            return {
                code: "missingKey",
                key: missing.key,
                ...(missing.url ? { url: missing.url } : {}),
                message: `${missing.key} is not set`,
            };
        }
    }
    return null;
}
