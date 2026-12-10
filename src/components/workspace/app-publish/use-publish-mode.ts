"use client";

import { useEffect, useRef } from "react";
import { useFlow } from "tongflow/canvas";
import { usePublishStore } from "./publish-store";

/**
 * Keeps the publish mode pointed at the open workflow: every time the mode
 * is entered (fresh run count, "workflow changed") and whenever another
 * workflow is opened while in it. A workflow that just got its id from the
 * mode's own save keeps its draft.
 */
export function usePublishMode(active: boolean) {
    const workflowId = useFlow((s) => s.workflowId);
    const wasActive = useRef(false);

    useEffect(() => {
        const entering = active && !wasActive.current;
        wasActive.current = active;
        if (!active) return;
        const store = usePublishStore.getState();
        if (!entering && store.savingOwnWorkflow) {
            usePublishStore.setState({ workflowId });
            return;
        }
        if (!entering && store.workflowId === workflowId) return;
        const flow = useFlow.getState();
        void usePublishStore.getState().load(workflowId, {
            name: flow.workflowName,
            description: flow.workflowDescription,
        });
    }, [active, workflowId]);
}
