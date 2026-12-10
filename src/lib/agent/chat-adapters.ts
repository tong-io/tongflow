/**
 * Which plugins the side-panel agent can chat through, and how.
 *
 * The agent talks to an OpenAI-compatible Chat Completions endpoint with the
 * user's own key for that plugin; Anthropic is the exception, reached through
 * its own Messages API (`protocol: "anthropic"`, see `anthropic-chat.ts`). A plugin is pickable when it declares the
 * gen-text slot (installed) AND has an entry here (its provider exposes
 * streaming tool-use chat). Modal-hosted LLM plugins run as tasks and have no
 * such endpoint, so they are deliberately absent.
 *
 * Isomorphic on purpose: the panel reads the ids and `experimental` flags, the
 * server route resolves keys. Nothing here is secret — URLs and env-var NAMES
 * only; key values stay in the server's env store.
 */

export interface ChatAdapter {
    /** Env keys holding the API key, first match wins. */
    keyEnv: readonly string[];
    /** The plugin's own base-URL override key, honoured here too. */
    baseUrlEnv?: string;
    /** Base URL when no override is set (same default as the plugin's). */
    defaultBaseUrl: string;
    /** Appended to the base URL. */
    chatPath: string;
    /** Tool calling isn't documented by the provider; not verified yet. */
    experimental?: boolean;
    /** Wire protocol; absent = OpenAI-compatible Chat Completions. */
    protocol?: "anthropic";
}

export const CHAT_ADAPTERS: Readonly<Record<string, ChatAdapter>> = {
    "tongflow-api-anthropic": {
        keyEnv: ["ANTHROPIC_API_KEY"],
        baseUrlEnv: "ANTHROPIC_BASE_URL",
        defaultBaseUrl: "https://api.anthropic.com",
        // The SDK appends its own paths to the base URL.
        chatPath: "",
        protocol: "anthropic",
    },
    "tongflow-router-openrouter": {
        keyEnv: ["OPENROUTER_API_KEY"],
        defaultBaseUrl: "https://openrouter.ai/api/v1",
        chatPath: "/chat/completions",
    },
    "tongflow-api-openai": {
        keyEnv: ["OPENAI_API_KEY"],
        baseUrlEnv: "OPENAI_BASE_URL",
        defaultBaseUrl: "https://api.openai.com/v1",
        chatPath: "/chat/completions",
    },
    "tongflow-api-gemini": {
        keyEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
        // Gemini's OpenAI-compatibility layer (the plugin itself uses the
        // native generateContent API on the same host).
        defaultBaseUrl:
            "https://generativelanguage.googleapis.com/v1beta/openai",
        chatPath: "/chat/completions",
    },
    "tongflow-api-deepseek": {
        keyEnv: ["DEEPSEEK_API_KEY"],
        baseUrlEnv: "DEEPSEEK_BASE_URL",
        defaultBaseUrl: "https://api.deepseek.com",
        chatPath: "/chat/completions",
    },
    "tongflow-api-xai": {
        keyEnv: ["XAI_API_KEY", "GROK_API_KEY"],
        baseUrlEnv: "XAI_BASE_URL",
        defaultBaseUrl: "https://api.x.ai/v1",
        chatPath: "/chat/completions",
    },
    "tongflow-api-bytedance": {
        keyEnv: ["ARK_API_KEY"],
        baseUrlEnv: "SEEDANCE_BASE_URL",
        defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        chatPath: "/chat/completions",
    },
    "tongflow-router-cometapi": {
        keyEnv: ["COMETAPI_KEY"],
        baseUrlEnv: "COMETAPI_BASE_URL",
        defaultBaseUrl: "https://api.cometapi.com/v1",
        chatPath: "/chat/completions",
    },
    "tongflow-router-toapis": {
        keyEnv: ["TOAPIS_API_KEY"],
        baseUrlEnv: "TOAPIS_BASE_URL",
        defaultBaseUrl: "https://toapis.com/v1",
        chatPath: "/chat/completions",
        experimental: true,
    },
    "tongflow-router-infistar": {
        keyEnv: ["INFISTAR_API_KEY"],
        baseUrlEnv: "INFISTAR_BASE_URL",
        defaultBaseUrl: "https://infistar.cc/v1",
        chatPath: "/chat/completions",
        experimental: true,
    },
    "tongflow-router-apimart": {
        keyEnv: ["APIMART_API_KEY"],
        baseUrlEnv: "APIMART_BASE_URL",
        defaultBaseUrl: "https://api.apimart.ai",
        chatPath: "/v1/chat/completions",
        experimental: true,
    },
};

/** Default-channel order when several have keys; the rest follow. */
export const CHAT_PLUGIN_PREFERENCE: readonly string[] = [
    "tongflow-api-anthropic",
    "tongflow-router-openrouter",
    "tongflow-api-deepseek",
    "tongflow-api-bytedance",
];

export function isChatCapablePlugin(pluginId: string): boolean {
    return Object.hasOwn(CHAT_ADAPTERS, pluginId);
}

export type ChatProviderResolution =
    | {
          ok: true;
          url: string;
          apiKey: string;
          /** Anthropic only: `url` is then the SDK's base URL. */
          protocol?: "anthropic";
          /** Anthropic only: the user overrode the base URL (a proxy). */
          customBaseUrl?: boolean;
      }
    | { ok: false; error: "unsupported_plugin" }
    | { ok: false; error: "missing_key"; envKey: string };

/** Resolve a plugin to its chat URL and key; `lookup` reads one env key. */
export function resolveChatProvider(
    pluginId: string,
    lookup: (key: string) => string | undefined,
): ChatProviderResolution {
    if (!isChatCapablePlugin(pluginId)) {
        return { ok: false, error: "unsupported_plugin" };
    }
    const adapter = CHAT_ADAPTERS[pluginId] as ChatAdapter;
    const apiKey = adapter.keyEnv
        .map((k) => lookup(k)?.trim())
        .find((v): v is string => Boolean(v));
    if (!apiKey) {
        return {
            ok: false,
            error: "missing_key",
            envKey: adapter.keyEnv[0] as string,
        };
    }
    const override =
        (adapter.baseUrlEnv && lookup(adapter.baseUrlEnv)?.trim()) || "";
    const base = (override || adapter.defaultBaseUrl).replace(/\/+$/, "");
    return {
        ok: true,
        url: `${base}${adapter.chatPath}`,
        apiKey,
        ...(adapter.protocol === "anthropic" && {
            protocol: "anthropic",
            customBaseUrl: Boolean(override),
        }),
    };
}

/** One pickable chat channel as the panel sees it — no secrets. */
export interface AgentChannel {
    pluginId: string;
    hasKey: boolean;
    /** Settings field to fill when `hasKey` is false. */
    envKey: string;
    experimental: boolean;
}

/**
 * The installed gen-text plugins the agent can chat through, ordered for the
 * default pick: preferred channels first (in `CHAT_PLUGIN_PREFERENCE` order),
 * then the rest in registry order, experimental ones last.
 */
export function agentChannelsFor(
    genTextPluginIds: readonly string[],
    hasValue: (key: string) => boolean,
): AgentChannel[] {
    const rank = (id: string) => {
        const preferred = CHAT_PLUGIN_PREFERENCE.indexOf(id);
        if (preferred >= 0) return preferred;
        return CHAT_ADAPTERS[id]?.experimental
            ? CHAT_PLUGIN_PREFERENCE.length + 1
            : CHAT_PLUGIN_PREFERENCE.length;
    };
    return [...new Set(genTextPluginIds)]
        .filter(isChatCapablePlugin)
        .map((id, order) => ({ id, order }))
        .sort((a, b) => rank(a.id) - rank(b.id) || a.order - b.order)
        .map(({ id }) => {
            const adapter = CHAT_ADAPTERS[id] as ChatAdapter;
            return {
                pluginId: id,
                hasKey: adapter.keyEnv.some(hasValue),
                envKey: adapter.keyEnv[0] as string,
                experimental: Boolean(adapter.experimental),
            };
        });
}

/** The channel to preselect: the remembered one if still usable, else the first with a key. */
export function defaultAgentChannel(
    channels: readonly AgentChannel[],
    remembered?: string | null,
): AgentChannel | undefined {
    const usable = channels.filter((c) => c.hasKey);
    return usable.find((c) => c.pluginId === remembered) ?? usable[0];
}
