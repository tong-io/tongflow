import { isBrowserPlugin, type PluginConfig } from "tongflow";
import type { PluginEnvDecl } from "./plugin-env-manifest-schema";

/**
 * How running a plugin is billed, as far as the platform can tell:
 * - `local`: nothing is billed (browser edge plugins, keyless plugins).
 * - `modal`: deploy-first plugin; GPU time on the user's own Modal account.
 * - `api`: needs a key of the user's own; the provider bills every call.
 */
export type PluginBilling = "local" | "api" | "modal";

export interface PaidPluginKey {
    key: string;
    /** True when a value is stored, or the plugin has a default for it. */
    set: boolean;
    /** Where to get the key (provider console), when the manifest says. */
    url?: string;
}

/** A plugin a run would use that costs the user money. */
export interface PaidPlugin {
    pluginId: string;
    name?: string;
    billing: Exclude<PluginBilling, "local">;
    /** The plugin's required keys and whether each is set. */
    keys: PaidPluginKey[];
}

export function pluginBilling(
    plugin: Pick<PluginConfig, "runtime" | "needsDeploy"> | null | undefined,
    decl: Pick<PluginEnvDecl, "env"> | null | undefined,
): PluginBilling {
    // Browser plugins run on the user's device; nothing is billed, whatever
    // their manifest declares.
    if (isBrowserPlugin(plugin)) return "local";
    if (plugin?.needsDeploy) return "modal";
    if (decl?.env.some((v) => v.required)) return "api";
    return "local";
}

/**
 * The paid plugins among `pluginIds` (deduped, in first-seen order). Unknown
 * plugin ids are skipped: the run fails on them anyway, with its own error.
 */
export function paidPluginsFor(
    pluginIds: readonly string[],
    sources: {
        plugins: Record<
            string,
            Pick<PluginConfig, "runtime" | "needsDeploy"> | undefined
        >;
        decls: readonly PluginEnvDecl[];
        names?: Record<string, string | undefined>;
        hasValue: (key: string) => boolean;
    },
): PaidPlugin[] {
    const out: PaidPlugin[] = [];
    const seen = new Set<string>();
    for (const pluginId of pluginIds) {
        if (!pluginId || seen.has(pluginId)) continue;
        seen.add(pluginId);
        const plugin = sources.plugins[pluginId];
        if (!plugin) continue;
        const decl = sources.decls.find((d) => d.pluginId === pluginId);
        const billing = pluginBilling(plugin, decl);
        if (billing === "local") continue;
        const name = sources.names?.[pluginId];
        out.push({
            pluginId,
            ...(name ? { name } : {}),
            billing,
            keys: (decl?.env ?? [])
                .filter((v) => v.required)
                .map((v) => ({
                    key: v.key,
                    set: v.default !== undefined || sources.hasValue(v.key),
                    ...(v.url ? { url: v.url } : {}),
                })),
        });
    }
    return out;
}
