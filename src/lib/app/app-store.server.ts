import "server-only";

import { appStore } from "@ext/app-store";
import type { apps } from "@/db";

/**
 * App directory seam.
 *
 * Where Apps (share links and their frozen snapshots) are kept, resolved
 * statically via `@ext/app-store`: the default
 * (src/ext-default/app-store.ts) is the `apps` table next to the workflows,
 * and link holders run on the author's server. A multi-user shell links a
 * directory shared by all users, where each person who opens a link signs
 * in and runs it on their own account; it also moves the files a snapshot
 * shows or runs on to where every such person can read them.
 */

export type AppRow = typeof apps.$inferSelect;

export type NewApp = Pick<
    AppRow,
    | "workflowId"
    | "token"
    | "name"
    | "description"
    | "cover"
    | "snapshot"
    | "sourceHash"
    | "publishedAt"
>;

export type AppPatch = Partial<
    Pick<
        AppRow,
        | "token"
        | "name"
        | "description"
        | "cover"
        | "snapshot"
        | "sourceHash"
        | "publishedAt"
        | "status"
        | "maxRuns"
    >
>;

export interface AppStore {
    /**
     * Whose run a link run is. `author`: link holders need no account and
     * run on the author's server, keys and allowance (run limits and link
     * revoking apply). `viewer`: each person who opens the link signs in
     * and runs it with their own keys; results stay in their own space.
     */
    readonly runsAs: "author" | "viewer";
    /** The current user's App for one of their workflows. */
    findByWorkflow(workflowId: number): Promise<AppRow | null>;
    /** The current user's Apps, for the workflow list. */
    listOwn(): Promise<Pick<AppRow, "workflowId" | "status">[]>;
    /** The App behind a share-link token, whoever asks. */
    findByToken(token: string): Promise<AppRow | null>;
    /**
     * Publish a new App for one of the current user's workflows. The store
     * may rewrite the file keys of `snapshot` and `cover` (see `update`).
     */
    insert(values: NewApp): Promise<AppRow>;
    /**
     * Change one of the current user's Apps. A store that keeps App files
     * apart copies the files a new `snapshot` or `cover` points at and
     * returns the row with their keys rewritten.
     */
    update(id: number, patch: AppPatch): Promise<AppRow>;
    /**
     * Take one run from a link's allowance atomically: `offline` when the
     * App is no longer live, `limit` when its run limit is reached.
     */
    takeRun(id: number): Promise<"ok" | "offline" | "limit">;
    /** Delete the current user's App for a workflow (and its files). */
    removeByWorkflow(workflowId: number): Promise<void>;
}

export function getAppStore(): AppStore {
    return appStore;
}
