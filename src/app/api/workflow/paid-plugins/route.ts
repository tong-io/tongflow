import { type NextRequest, NextResponse } from "next/server";
import { paidPluginsFor } from "@/lib/plugins/plugin-billing";
import {
    loadPluginEnvDecls,
    loadPluginMetaMap,
} from "@/lib/plugins/plugin-env-manifests.server";
import { loadPluginsRegistry } from "@/lib/plugins/plugins-registry.server";
import { loadEnvStore } from "@/lib/settings/env-store.server";

export const runtime = "nodejs";

/**
 * POST /api/workflow/paid-plugins
 * Body: `{ pluginIds: string[] }` — the plugins a run is about to use.
 * Returns `{ plugins: PaidPlugin[] }`: the ones that cost the user money
 * (their own API keys or Modal GPU time), with whether each required key is
 * set. Never returns key values. Empty means the run may start without a
 * paid-run confirmation.
 */
export async function POST(request: NextRequest) {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json(
            { error: "Invalid JSON body" },
            { status: 400 },
        );
    }
    const raw = (body as { pluginIds?: unknown })?.pluginIds;
    if (!Array.isArray(raw)) {
        return NextResponse.json(
            { error: "Body must be { pluginIds: string[] }" },
            { status: 400 },
        );
    }
    const pluginIds = raw.filter((v): v is string => typeof v === "string");

    const env = await loadEnvStore();
    // Same rule as /api/settings/env-status: outside the managed cloud a key
    // may come from the shell environment; in managed mode the host's own env
    // must not count as the user's key.
    const managed = process.env.NEXT_PUBLIC_MANAGED_PLUGINS === "1";
    const hasValue = (key: string) =>
        Boolean(env[key]?.trim() || (!managed && process.env[key]?.trim()));

    const names: Record<string, string | undefined> = {};
    for (const [id, meta] of Object.entries(loadPluginMetaMap())) {
        names[id] = meta.name;
    }

    return NextResponse.json(
        {
            plugins: paidPluginsFor(pluginIds, {
                plugins: loadPluginsRegistry().plugins,
                decls: loadPluginEnvDecls(),
                names,
                hasValue,
            }),
        },
        { headers: { "Cache-Control": "no-store" } },
    );
}
