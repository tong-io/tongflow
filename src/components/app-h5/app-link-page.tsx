"use client";

import { useMemo } from "react";
import { AppH5 } from "./app-h5";
import type { AppH5NoticeKind } from "./app-h5-chrome";
import type { AppH5View } from "./app-h5-model";
import { createLinkBackend } from "./http-backend";

/** The share-link page's client side: the App over its link's API. */
export function AppLinkPage({
    token,
    view,
    notice,
    runsAs,
}: {
    token: string;
    view: AppH5View | null;
    notice?: AppH5NoticeKind;
    runsAs: "author" | "viewer";
}) {
    const backend = useMemo(() => createLinkBackend(token), [token]);
    const empty: AppH5View = {
        name: "",
        fields: [],
        params: [],
        outputs: [],
        steps: [],
    };
    return (
        <AppH5
            view={view ?? empty}
            backend={backend}
            storageKey={`tongflow-app-run:${token}`}
            formStorageKey={`tongflow-app-form:${token}`}
            runsAs={runsAs}
            initialNotice={notice ?? (view ? undefined : "notFound")}
        />
    );
}
