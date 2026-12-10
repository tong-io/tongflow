import { NextResponse } from "next/server";
import { agentChannelsFor } from "@/lib/agent/chat-adapters";
import { loadPluginsRegistry } from "@/lib/plugins/plugins-registry.server";
import { loadEnvStore } from "@/lib/settings/env-store.server";

export const runtime = "nodejs";

/**
 * GET /api/agent/channels
 * The chat channels the side-panel agent can use: installed gen-text plugins
 * whose provider exposes streaming tool-use chat, in default-pick order, each
 * with whether its key is set (never the key itself) and the settings field
 * to fill when it is not.
 */
export async function GET() {
    const env = await loadEnvStore();
    // Same rule as /api/agent/chat: outside the managed cloud a key may come
    // from the shell environment; in managed mode only stored keys count.
    const managed = process.env.NEXT_PUBLIC_MANAGED_PLUGINS === "1";
    const hasValue = (key: string) =>
        Boolean(env[key]?.trim() || (!managed && process.env[key]?.trim()));
    const registry = loadPluginsRegistry();
    return NextResponse.json(
        {
            channels: agentChannelsFor(
                registry.nodePluginMap["gen-text"] ?? [],
                hasValue,
            ),
        },
        { headers: { "Cache-Control": "no-store" } },
    );
}
