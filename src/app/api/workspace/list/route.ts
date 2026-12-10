import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { logger } from "tongflow";
import { getDb } from "@/db";
import { workflows } from "@/db/schema";
import { getAppStore } from "@/lib/app/app-store.server";

/**
 * GET /api/workspace/list?page=&limit=&apps=1
 * Workflow list (local). Each workflow carries its App's status (`app`:
 * `{ status }` or null); `apps=1` lists only workflows published as an App.
 */
export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const page = parseInt(searchParams.get("page") || "1", 10);
        const limit = parseInt(searchParams.get("limit") || "10", 10);
        const offset = (page - 1) * limit;
        const onlyApps = searchParams.get("apps") === "1";

        // Apps may live apart from the workflows (a shared directory), so
        // they are looked up on their own rather than joined.
        const appStatus = new Map(
            (await getAppStore().listOwn()).map((a) => [
                a.workflowId,
                a.status,
            ]),
        );

        const db = await getDb();
        const where = and(
            eq(workflows.deleted, false),
            onlyApps ? inArray(workflows.id, [...appStatus.keys()]) : undefined,
        );

        const countResult = await db
            .select({ count: sql<number>`count(*)` })
            .from(workflows)
            .where(where);
        const total = Number(countResult[0]?.count || 0);

        const rows = await db
            .select()
            .from(workflows)
            .where(where)
            .orderBy(desc(workflows.updatedAt))
            .limit(limit)
            .offset(offset);

        return NextResponse.json({
            workflows: rows.map((workflow) => {
                const status = appStatus.get(workflow.id);
                return { ...workflow, app: status ? { status } : null };
            }),
            pagination: {
                page,
                limit,
                total,
                hasMore: offset + rows.length < total,
            },
        });
    } catch (error) {
        logger.error("Error listing workflows:", error);

        return NextResponse.json(
            { error: "Failed to list workflows" },
            { status: 500 },
        );
    }
}
