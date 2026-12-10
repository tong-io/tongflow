import { describe, expect, it } from "vitest";
import {
    agentChannelsFor,
    CHAT_ADAPTERS,
    CHAT_PLUGIN_PREFERENCE,
    defaultAgentChannel,
    isChatCapablePlugin,
    resolveChatProvider,
} from "./chat-adapters";

const lookup = (env: Record<string, string>) => (k: string) => env[k];

describe("resolveChatProvider", () => {
    it("uses the default base URL and the first key found", () => {
        expect(
            resolveChatProvider(
                "tongflow-api-gemini",
                lookup({ GOOGLE_API_KEY: "g" }),
            ),
        ).toEqual({
            ok: true,
            url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            apiKey: "g",
        });
    });

    it("honours the plugin's base-URL override", () => {
        expect(
            resolveChatProvider(
                "tongflow-api-deepseek",
                lookup({
                    DEEPSEEK_API_KEY: "d",
                    DEEPSEEK_BASE_URL: "https://proxy.example/v1/",
                }),
            ),
        ).toEqual({
            ok: true,
            url: "https://proxy.example/v1/chat/completions",
            apiKey: "d",
        });
    });

    it("keeps APIMart's /v1 path on a bare host", () => {
        const r = resolveChatProvider(
            "tongflow-router-apimart",
            lookup({ APIMART_API_KEY: "k" }),
        );
        expect(r.ok && r.url).toBe(
            "https://api.apimart.ai/v1/chat/completions",
        );
    });

    it("names the missing key", () => {
        expect(
            resolveChatProvider(
                "tongflow-api-xai",
                lookup({ XAI_API_KEY: " " }),
            ),
        ).toEqual({ ok: false, error: "missing_key", envKey: "XAI_API_KEY" });
    });

    it("resolves Anthropic to the SDK base URL, flagging an override", () => {
        expect(
            resolveChatProvider(
                "tongflow-api-anthropic",
                lookup({ ANTHROPIC_API_KEY: "a" }),
            ),
        ).toEqual({
            ok: true,
            url: "https://api.anthropic.com",
            apiKey: "a",
            protocol: "anthropic",
            customBaseUrl: false,
        });
        expect(
            resolveChatProvider(
                "tongflow-api-anthropic",
                lookup({
                    ANTHROPIC_API_KEY: "a",
                    ANTHROPIC_BASE_URL: "https://proxy.example/",
                }),
            ),
        ).toMatchObject({
            url: "https://proxy.example",
            customBaseUrl: true,
        });
    });

    it("refuses plugins without a chat adapter", () => {
        expect(
            resolveChatProvider("tongflow-modal-qwen38", lookup({})),
        ).toEqual({ ok: false, error: "unsupported_plugin" });
        expect(isChatCapablePlugin("toString")).toBe(false);
    });
});

describe("CHAT_ADAPTERS", () => {
    it("lists the eight official and three experimental channels", () => {
        const ids = Object.keys(CHAT_ADAPTERS);
        expect(ids).toHaveLength(11);
        expect(
            ids.filter((id) => CHAT_ADAPTERS[id]?.experimental).sort(),
        ).toEqual([
            "tongflow-router-apimart",
            "tongflow-router-infistar",
            "tongflow-router-toapis",
        ]);
        for (const id of CHAT_PLUGIN_PREFERENCE) {
            expect(isChatCapablePlugin(id)).toBe(true);
        }
    });
});

describe("agentChannelsFor", () => {
    const has =
        (...keys: string[]) =>
        (k: string) =>
            keys.includes(k);

    it("keeps chat-capable plugins, preferred first, experimental last", () => {
        const channels = agentChannelsFor(
            [
                "tongflow-router-toapis",
                "tongflow-api-openai",
                "tongflow-modal-qwen38",
                "tongflow-api-bytedance",
                "tongflow-router-openrouter",
                "tongflow-api-openai",
            ],
            has("ARK_API_KEY"),
        );
        expect(channels.map((c) => c.pluginId)).toEqual([
            "tongflow-router-openrouter",
            "tongflow-api-bytedance",
            "tongflow-api-openai",
            "tongflow-router-toapis",
        ]);
        expect(channels[1]).toEqual({
            pluginId: "tongflow-api-bytedance",
            hasKey: true,
            envKey: "ARK_API_KEY",
            experimental: false,
        });
        expect(channels[0]?.hasKey).toBe(false);
        expect(channels[3]?.experimental).toBe(true);
    });

    it("counts any of a plugin's alternative key names", () => {
        const [gemini] = agentChannelsFor(
            ["tongflow-api-gemini"],
            has("GOOGLE_API_KEY"),
        );
        expect(gemini).toMatchObject({
            hasKey: true,
            envKey: "GEMINI_API_KEY",
        });
    });
});

describe("defaultAgentChannel", () => {
    const channels = agentChannelsFor(
        [
            "tongflow-router-openrouter",
            "tongflow-api-deepseek",
            "tongflow-api-openai",
        ],
        (k) => k === "DEEPSEEK_API_KEY" || k === "OPENAI_API_KEY",
    );

    it("prefers the remembered channel while it still has a key", () => {
        expect(
            defaultAgentChannel(channels, "tongflow-api-openai")?.pluginId,
        ).toBe("tongflow-api-openai");
    });

    it("falls back to the first channel with a key", () => {
        expect(
            defaultAgentChannel(channels, "tongflow-router-openrouter")
                ?.pluginId,
        ).toBe("tongflow-api-deepseek");
        expect(defaultAgentChannel(channels, null)?.pluginId).toBe(
            "tongflow-api-deepseek",
        );
    });

    it("is undefined when no channel has a key", () => {
        expect(
            defaultAgentChannel(
                agentChannelsFor(["tongflow-api-openai"], () => false),
            ),
        ).toBeUndefined();
    });
});
