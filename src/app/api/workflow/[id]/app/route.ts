/**
 * The author's side of a workflow's App (behind the self-host gate):
 *
 * - GET    → `{ app }`: the App (link, status, counts, exposed params,
 *            whether the workflow changed since publishing), or null.
 * - POST   → publish, or republish: freeze the saved workflow again. The
 *            link stays the same. Body: `{ name?, description?, cover?,
 *            exposedParams?: { nodeId, field }[] }`.
 * - PATCH  → `{ status?: "live" | "offline", maxRuns?: number | null,
 *            rotateToken?: true, name?, description?, cover? }`. Rotating
 *            the token revokes the old link at once.
 *
 * Publishing reads the workflow as last saved; save before publishing.
 */

import { and, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { logger } from "tongflow";
import { apps, getDb, workflows } from "@/db";
import type { AppParamRef } from "@/lib/app/app-snapshot";
import {
    authorAppView,
    hashFlow,
    newAppToken,
    snapshotFromFlow,
} from "@/lib/app/apps.server";

export const runtime = "nodejs";

type Params = Promise<{ id: string }>;

const NO_STORE = { "Cache-Control": "no-store" };

function badRequest(message: string, extra?: Record<string, unknown>) {
    return NextResponse.json(
        { error: message, ...extra },
        { status: 400, headers: NO_STORE },
    );
}

async function loadWorkflow(id: string) {
    const workflowId = Number.parseInt(id, 10);
    if (Number.isNaN(workflowId)) return null;
    const db = await getDb();
    const workflow = await db.query.workflows.findFirst({
        where: and(eq(workflows.id, workflowId), eq(workflows.deleted, false)),
    });
    return workflow ?? null;
}

async function loadApp(workflowId: number) {
    const db = await getDb();
    return (
        (await db.query.apps.findFirst({
            where: eq(apps.workflowId, workflowId),
        })) ?? null
    );
}

function notFound() {
    return NextResponse.json(
        { error: "Workflow not found" },
        { status: 404, headers: NO_STORE },
    );
}

function optionalText(
    body: Record<string, unknown>,
    key: string,
    max: number,
): string | null | undefined | "invalid" {
    const v = body[key];
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== "string" || v.length > max) return "invalid";
    return v.trim() || null;
}

function readExposedParams(raw: unknown): AppParamRef[] | "invalid" {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return "invalid";
    const refs: AppParamRef[] = [];
    for (const r of raw) {
        const ref = r as Partial<AppParamRef> | null;
        if (typeof ref?.nodeId !== "string" || typeof ref.field !== "string") {
            return "invalid";
        }
        refs.push({ nodeId: ref.nodeId, field: ref.field });
    }
    return refs;
}

async function readBody(
    request: NextRequest,
): Promise<Record<string, unknown> | null> {
    try {
        const body = (await request.json()) as unknown;
        return body && typeof body === "object" && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

export async function GET(_request: NextRequest, context: { params: Params }) {
    const workflow = await loadWorkflow((await context.params).id);
    if (!workflow) return notFound();
    const app = await loadApp(workflow.id);
    return NextResponse.json(
        { app: app ? authorAppView(app, workflow.flow) : null },
        { headers: NO_STORE },
    );
}

export async function POST(request: NextRequest, context: { params: Params }) {
    try {
        const workflow = await loadWorkflow((await context.params).id);
        if (!workflow) return notFound();
        const body = (await readBody(request)) ?? {};

        const name = optionalText(body, "name", 200);
        const description = optionalText(body, "description", 2000);
        const cover = optionalText(body, "cover", 500);
        const exposedParams = readExposedParams(body.exposedParams);
        if (
            name === "invalid" ||
            description === "invalid" ||
            cover === "invalid" ||
            exposedParams === "invalid"
        ) {
            return badRequest("Invalid publish request");
        }

        const existing = await loadApp(workflow.id);
        const appName = name ?? existing?.name ?? workflow.name;
        const appDescription =
            description !== undefined
                ? description
                : (existing?.description ?? workflow.description);

        const built = snapshotFromFlow({
            flow: workflow.flow,
            name: appName,
            description: appDescription ?? undefined,
            exposedParams,
        });
        if (!built.ok) {
            return badRequest("This workflow cannot be published as an App", {
                code: "APP_PUBLISH_FAILED",
                reason: built.error,
            });
        }

        const db = await getDb();
        const now = new Date();
        const values = {
            name: appName,
            description: appDescription,
            snapshot: JSON.stringify(built.snapshot),
            sourceHash: hashFlow(workflow.flow),
            publishedAt: now,
        };
        const [app] = existing
            ? await db
                  .update(apps)
                  .set({
                      ...values,
                      ...(cover !== undefined ? { cover } : {}),
                  })
                  .where(eq(apps.id, existing.id))
                  .returning()
            : await db
                  .insert(apps)
                  .values({
                      ...values,
                      workflowId: workflow.id,
                      token: newAppToken(),
                      cover: cover !== undefined ? cover : workflow.cover,
                  })
                  .returning();

        return NextResponse.json(
            { app: authorAppView(app, workflow.flow) },
            { headers: NO_STORE },
        );
    } catch (error) {
        logger.error("[API /api/workflow/[id]/app] publish failed:", error);
        return NextResponse.json(
            { error: "Failed to publish App" },
            { status: 500, headers: NO_STORE },
        );
    }
}

export async function PATCH(request: NextRequest, context: { params: Params }) {
    try {
        const workflow = await loadWorkflow((await context.params).id);
        if (!workflow) return notFound();
        const existing = await loadApp(workflow.id);
        if (!existing) {
            return NextResponse.json(
                { error: "This workflow has no App" },
                { status: 404, headers: NO_STORE },
            );
        }
        const body = await readBody(request);
        if (!body) return badRequest("Invalid request body");

        const update: Partial<typeof apps.$inferInsert> = {};

        if (body.status !== undefined) {
            if (body.status !== "live" && body.status !== "offline") {
                return badRequest("status must be live or offline");
            }
            update.status = body.status;
        }
        if (body.maxRuns !== undefined) {
            const max = body.maxRuns;
            if (max !== null && !(Number.isInteger(max) && Number(max) > 0)) {
                return badRequest("maxRuns must be a positive integer or null");
            }
            update.maxRuns = max as number | null;
        }
        if (body.rotateToken === true) update.token = newAppToken();

        for (const [key, max] of [
            ["name", 200],
            ["description", 2000],
            ["cover", 500],
        ] as const) {
            const v = optionalText(body, key, max);
            if (v === "invalid") return badRequest(`Invalid ${key}`);
            if (v === undefined) continue;
            if (key === "name") {
                if (v === null) return badRequest("name cannot be empty");
                update.name = v;
            } else update[key] = v;
        }

        if (Object.keys(update).length === 0) {
            return badRequest("Nothing to change");
        }

        const db = await getDb();
        const [app] = await db
            .update(apps)
            .set(update)
            .where(eq(apps.id, existing.id))
            .returning();
        return NextResponse.json(
            { app: authorAppView(app, workflow.flow) },
            { headers: NO_STORE },
        );
    } catch (error) {
        logger.error("[API /api/workflow/[id]/app] update failed:", error);
        return NextResponse.json(
            { error: "Failed to update App" },
            { status: 500, headers: NO_STORE },
        );
    }
}
