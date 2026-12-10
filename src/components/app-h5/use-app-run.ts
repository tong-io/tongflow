"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppRunRequest } from "@/lib/app/app-snapshot";
import {
    type AppH5Backend,
    AppH5Error,
    CANCELLED,
    type RunState,
    reduceRunFrame,
    runningState,
    SIGN_IN_REQUIRED,
} from "./app-h5-model";

const RETRY_MS = 2000;
const MAX_RETRIES = 30;

function readStored(key: string | undefined): string | null {
    if (!key) return null;
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function writeStored(key: string | undefined, taskId: string | null) {
    if (!key) return;
    try {
        if (taskId) localStorage.setItem(key, taskId);
        else localStorage.removeItem(key);
    } catch {
        /* private mode: no resume, still runs */
    }
}

/**
 * One App run at a time: start it, follow its progress, and pick it back up
 * after a reload (the task id is kept under `storageKey`), a dropped
 * connection or a locked screen.
 */
export function useAppRun(backend: AppH5Backend, storageKey?: string) {
    const [state, setState] = useState<RunState>({ phase: "idle" });
    // The latest state, ahead of renders: stream callbacks read it.
    const stateRef = useRef(state);
    const commit = useCallback((next: RunState) => {
        stateRef.current = next;
        setState(next);
    }, []);
    const unwatch = useRef<(() => void) | null>(null);
    const retries = useRef(0);
    const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearRetry = () => {
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = null;
    };

    const follow = useCallback(
        (taskId: string) => {
            unwatch.current?.();
            clearRetry();
            unwatch.current = backend.watch(
                taskId,
                (frame) => {
                    retries.current = 0;
                    const next = reduceRunFrame(stateRef.current, frame);
                    if (next === stateRef.current) return;
                    // A finished run stays resumable so a reload still shows
                    // its results; a failed or stopped one does not.
                    if (next.phase !== "running" && next.phase !== "done") {
                        writeStored(storageKey, null);
                    }
                    commit(next);
                },
                (error) => {
                    unwatch.current = null;
                    const s = stateRef.current;
                    if (s.phase !== "running" || s.taskId !== taskId) return;
                    if (error === "notFound") {
                        writeStored(storageKey, null);
                        commit({ phase: "failed", code: "RUN_LOST" });
                        return;
                    }
                    // Signed out meanwhile: keep the run to resume once
                    // signed in again; the host's sign-in takes over.
                    if (
                        error instanceof AppH5Error &&
                        error.code === SIGN_IN_REQUIRED
                    ) {
                        commit({ phase: "idle" });
                        return;
                    }
                    if (error instanceof AppH5Error) {
                        writeStored(storageKey, null);
                        commit({ phase: "failed", code: error.code });
                        return;
                    }
                    // Closed without an end frame, or the network dropped:
                    // try again (the server never starts a run twice).
                    if (retries.current >= MAX_RETRIES) {
                        commit({ phase: "failed", code: "NETWORK" });
                        return;
                    }
                    retries.current += 1;
                    if (document.visibilityState === "visible") {
                        retryTimer.current = setTimeout(
                            () => follow(taskId),
                            RETRY_MS,
                        );
                    }
                },
            );
        },
        [backend, commit, storageKey],
    );

    // Resume the run this page started before a reload.
    useEffect(() => {
        const taskId = readStored(storageKey);
        if (taskId) {
            commit(runningState(taskId));
            follow(taskId);
        }
        return () => {
            unwatch.current?.();
            clearRetry();
        };
    }, [commit, follow, storageKey]);

    // Back from a locked screen or another tab: reconnect if we lost it.
    useEffect(() => {
        const onVisible = () => {
            const s = stateRef.current;
            if (
                document.visibilityState === "visible" &&
                s.phase === "running" &&
                !unwatch.current
            ) {
                retries.current = 0;
                follow(s.taskId);
            }
        };
        document.addEventListener("visibilitychange", onVisible);
        return () =>
            document.removeEventListener("visibilitychange", onVisible);
    }, [follow]);

    const start = useCallback(
        async (request: AppRunRequest) => {
            commit({ phase: "starting" });
            try {
                const { taskId } = await backend.run(request);
                writeStored(storageKey, taskId);
                retries.current = 0;
                commit(runningState(taskId));
                follow(taskId);
            } catch (error) {
                // The backend asked first and the user said no, or the user
                // has to sign in first: back to the form, as filled.
                if (
                    error instanceof AppH5Error &&
                    (error.code === CANCELLED ||
                        error.code === SIGN_IN_REQUIRED)
                ) {
                    commit({ phase: "idle" });
                    return;
                }
                commit(
                    error instanceof AppH5Error
                        ? {
                              phase: "failed",
                              code: error.code,
                              ...(error.message !== error.code
                                  ? { detail: error.message }
                                  : {}),
                              ...(error.params ? { params: error.params } : {}),
                          }
                        : { phase: "failed", code: "NETWORK" },
                );
            }
        },
        [backend, commit, follow, storageKey],
    );

    const stop = useCallback(async () => {
        const s = stateRef.current;
        if (s.phase !== "running") return;
        await backend.stop(s.taskId);
        unwatch.current?.();
        unwatch.current = null;
        writeStored(storageKey, null);
        commit({ phase: "stopped" });
    }, [backend, commit, storageKey]);

    /** Back to the form ("run again"). */
    const reset = useCallback(() => {
        unwatch.current?.();
        unwatch.current = null;
        clearRetry();
        writeStored(storageKey, null);
        commit({ phase: "idle" });
    }, [storageKey]);

    return { state, start, stop, reset };
}
