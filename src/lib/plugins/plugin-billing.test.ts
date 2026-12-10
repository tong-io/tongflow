import { describe, expect, it } from "vitest";
import { paidPluginsFor, pluginBilling } from "./plugin-billing";
import type { PluginEnvDecl } from "./plugin-env-manifest-schema";

const decls: PluginEnvDecl[] = [
    {
        pluginId: "tongflow-api-openai",
        env: [
            {
                key: "OPENAI_API_KEY",
                required: true,
                url: "https://example.com/keys",
            },
            { key: "OPENAI_BASE_URL" },
        ],
    },
    {
        pluginId: "tongflow-modal-ace-step",
        env: [
            { key: "MODAL_TOKEN_ID", required: true },
            { key: "MODAL_TOKEN_SECRET", required: true },
        ],
    },
    {
        pluginId: "tongflow-edge-ffmpeg",
        env: [{ key: "SOME_KEY", required: true }],
    },
    {
        pluginId: "tongflow-api-defaulted",
        env: [{ key: "DEFAULTED_KEY", required: true, default: "x" }],
    },
];

const plugins = {
    "tongflow-api-openai": {},
    "tongflow-modal-ace-step": { needsDeploy: true },
    "tongflow-edge-ffmpeg": { runtime: "browser" as const },
    "tongflow-local-free": {},
    "tongflow-api-defaulted": {},
};

describe("pluginBilling", () => {
    it("browser plugins are local even with required keys", () => {
        expect(pluginBilling({ runtime: "browser" }, decls[2])).toBe("local");
    });
    it("deploy-first plugins bill Modal", () => {
        expect(pluginBilling({ needsDeploy: true }, decls[1])).toBe("modal");
    });
    it("a required key means a paid API", () => {
        expect(pluginBilling({}, decls[0])).toBe("api");
    });
    it("no manifest and no deploy is local", () => {
        expect(pluginBilling({}, undefined)).toBe("local");
    });
});

describe("paidPluginsFor", () => {
    const stored = new Set(["MODAL_TOKEN_ID"]);
    const run = (ids: string[]) =>
        paidPluginsFor(ids, {
            plugins,
            decls,
            names: { "tongflow-api-openai": "OpenAI" },
            hasValue: (k) => stored.has(k),
        });

    it("lists only paid plugins, deduped, with key status", () => {
        expect(
            run([
                "tongflow-api-openai",
                "tongflow-local-free",
                "tongflow-edge-ffmpeg",
                "tongflow-modal-ace-step",
                "tongflow-api-openai",
                "tongflow-missing",
            ]),
        ).toEqual([
            {
                pluginId: "tongflow-api-openai",
                name: "OpenAI",
                billing: "api",
                keys: [
                    {
                        key: "OPENAI_API_KEY",
                        set: false,
                        url: "https://example.com/keys",
                    },
                ],
            },
            {
                pluginId: "tongflow-modal-ace-step",
                billing: "modal",
                keys: [
                    { key: "MODAL_TOKEN_ID", set: true },
                    { key: "MODAL_TOKEN_SECRET", set: false },
                ],
            },
        ]);
    });

    it("a key with a default counts as set", () => {
        expect(run(["tongflow-api-defaulted"])[0]?.keys).toEqual([
            { key: "DEFAULTED_KEY", set: true },
        ]);
    });

    it("an all-free run has nothing to confirm", () => {
        expect(run(["tongflow-local-free", "tongflow-edge-ffmpeg"])).toEqual(
            [],
        );
    });
});
