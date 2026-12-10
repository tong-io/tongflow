/**
 * App page backends over HTTP: the share link's (`/api/app/<token>/…`, which
 * checks the link itself) and the editor preview's (the author's own API).
 * Both speak the same protocol: multipart upload answering `{ fileKey }`,
 * a run answering `{ taskId }` or `{ code }`, and an SSE wait stream.
 */

import type { AppRunRequest } from "@/lib/app/app-snapshot";
import {
    type AppH5Backend,
    AppH5Error,
    type AppRunFrame,
    SIGN_IN_REQUIRED,
} from "./app-h5-model";

/**
 * Not signed in, where each person runs an App on their own account: hand
 * over to the host's sign-in (the same cancelable event the canvas API
 * client raises on a 401).
 */
function signInRequired(): AppH5Error {
    window.dispatchEvent(
        new CustomEvent("tf:unauthorized", { cancelable: true }),
    );
    return new AppH5Error(SIGN_IN_REQUIRED);
}

async function refusal(res: Response): Promise<AppH5Error> {
    if (res.status === 401) return signInRequired();
    try {
        const body = (await res.json()) as {
            code?: unknown;
            error?: unknown;
            reason?: { code?: unknown; key?: unknown; url?: unknown };
        };
        // A key missing from the user's own settings: the same failure a
        // run reports once started, so the page offers the same fix.
        const reason = body.reason;
        if (reason?.code === "missingKey" && typeof reason.key === "string") {
            return new AppH5Error(
                "missing_api_key",
                typeof body.error === "string" ? body.error : undefined,
                {
                    key: reason.key,
                    ...(typeof reason.url === "string"
                        ? { url: reason.url }
                        : {}),
                },
            );
        }
        if (typeof body.code === "string") {
            // A machine-readable reason, when given, says more than the text.
            const detail =
                typeof body.reason?.code === "string"
                    ? body.reason.code
                    : typeof body.error === "string"
                      ? body.error
                      : undefined;
            return new AppH5Error(body.code, detail);
        }
    } catch {
        /* not JSON */
    }
    return new AppH5Error(
        res.status >= 500 ? "SERVER_ERROR" : "REQUEST_FAILED",
    );
}

/** Read `data: …` frames off an SSE response body. */
async function readFrames(
    body: ReadableStream<Uint8Array>,
    onFrame: (frame: AppRunFrame) => void,
): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut = buffer.indexOf("\n\n");
        while (cut !== -1) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = block
                .split("\n")
                .filter((l) => l.startsWith("data: "))
                .map((l) => l.slice(6))
                .join("\n");
            if (data) {
                try {
                    onFrame(JSON.parse(data) as AppRunFrame);
                } catch {
                    /* skip malformed frame */
                }
            }
            cut = buffer.indexOf("\n\n");
        }
    }
}

export interface HttpBackendRoutes {
    fileUrl(fileKey: string): string;
    uploadUrl: string;
    /** Read at each run: the preview only knows its workflow once saved. */
    runUrl(): string;
    waitUrl(taskId: string): string;
    stopUrl: string;
    /**
     * Runs first, before every run: may ask the user (throw an `AppH5Error`
     * with code `CANCELLED` when they decline) and returns extra body fields.
     */
    beforeRun?: () => Promise<Record<string, unknown> | undefined>;
}

function encodeKey(fileKey: string): string {
    return fileKey.split("/").map(encodeURIComponent).join("/");
}

export function createHttpBackend(routes: HttpBackendRoutes): AppH5Backend {
    return {
        fileUrl: routes.fileUrl,

        upload(file, onProgress) {
            return new Promise((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open("POST", routes.uploadUrl);
                xhr.upload.onprogress = (e) => {
                    if (e.lengthComputable) {
                        onProgress?.(Math.round((e.loaded / e.total) * 100));
                    }
                };
                xhr.onload = () => {
                    if (xhr.status === 401) {
                        reject(signInRequired());
                        return;
                    }
                    let body: Record<string, unknown> = {};
                    try {
                        body = JSON.parse(xhr.responseText);
                    } catch {
                        /* handled below */
                    }
                    if (
                        xhr.status === 200 &&
                        typeof body.fileKey === "string"
                    ) {
                        resolve({ fileKey: body.fileKey });
                    } else {
                        reject(
                            new AppH5Error(
                                typeof body.code === "string"
                                    ? body.code
                                    : "UPLOAD_FAILED",
                            ),
                        );
                    }
                };
                xhr.onerror = () => reject(new AppH5Error("NETWORK"));
                const form = new FormData();
                form.append("file", file);
                xhr.send(form);
            });
        },

        async run(request: AppRunRequest) {
            const extra = await routes.beforeRun?.();
            let res: Response;
            try {
                res = await fetch(routes.runUrl(), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ...extra, ...request }),
                });
            } catch {
                throw new AppH5Error("NETWORK");
            }
            if (!res.ok) throw await refusal(res);
            return (await res.json()) as { taskId: string };
        },

        watch(taskId, onFrame, onEnd) {
            const controller = new AbortController();
            let ended = false;
            const end = (e: Parameters<typeof onEnd>[0]) => {
                if (ended) return;
                ended = true;
                onEnd(e);
            };
            // The server only dispatches a run that has not started, so the
            // same call both starts and resumes.
            fetch(routes.waitUrl(taskId), {
                signal: controller.signal,
                headers: { Accept: "text/event-stream" },
            })
                .then(async (res) => {
                    if (res.status === 404) {
                        const err = await refusal(res);
                        end(
                            err.code === "APP_TASK_NOT_FOUND" ||
                                err.code === "REQUEST_FAILED"
                                ? "notFound"
                                : err,
                        );
                        return;
                    }
                    if (!res.ok || !res.body) {
                        end(await refusal(res));
                        return;
                    }
                    await readFrames(res.body, onFrame);
                    end(null);
                })
                .catch(() => {
                    if (!controller.signal.aborted) end("network");
                });
            return () => {
                ended = true;
                controller.abort();
            };
        },

        async stop(taskId) {
            await fetch(routes.stopUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ taskId }),
            }).catch(() => {});
        },
    };
}

/** A share link: every call goes through `/api/app/<token>/…`. */
export function createLinkBackend(token: string): AppH5Backend {
    const base = `/api/app/${encodeURIComponent(token)}`;
    return createHttpBackend({
        fileUrl: (fileKey) => `${base}/files/${encodeKey(fileKey)}`,
        uploadUrl: `${base}/upload`,
        runUrl: () => `${base}/run`,
        waitUrl: (taskId) =>
            `${base}/wait?taskId=${encodeURIComponent(taskId)}`,
        stopUrl: `${base}/stop`,
    });
}
