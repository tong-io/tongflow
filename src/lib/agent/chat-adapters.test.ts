import { describe, expect, it } from "vitest";
import {
    CHAT_ADAPTERS,
    CHAT_PLUGIN_PREFERENCE,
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

    it("refuses plugins without a chat adapter", () => {
        expect(
            resolveChatProvider("tongflow-modal-qwen38", lookup({})),
        ).toEqual({ ok: false, error: "unsupported_plugin" });
        expect(isChatCapablePlugin("toString")).toBe(false);
    });
});

describe("CHAT_ADAPTERS", () => {
    it("lists the seven official and three experimental channels", () => {
        const ids = Object.keys(CHAT_ADAPTERS);
        expect(ids).toHaveLength(10);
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
