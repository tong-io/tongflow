/**
 * ABI-driven node shell. Wires `useAbiExecution` to `BaseNodeShell` and
 * auto-renders `<AbiHandles>`. Node components only declare:
 *   - `feature` (the sourceSpec comes from the static node-type registry)
 *   - the form (passed from `useAbiForm` so the same instance feeds execution)
 *   - presentation: title / icon / executeLabel / children
 */

import { type Edge, useNodeId, useStore } from "@xyflow/react";
import type { ReactNode } from "react";
import type { BaseNodeData, NodeSlot } from "../../../core";
import { useAbiExecution } from "../../hooks/use-abi-execution";
import type { UseAbiFormReturn } from "../../hooks/use-abi-form";
import type { Task } from "../../hooks/use-task";

import { AbiHandles } from "./abi-handles";
import { BaseNodeShell } from "./base-node-shell";

export interface AbiNodeShellProps<F extends NodeSlot> {
    feature: F;
    form: UseAbiFormReturn<F>;

    // ---- Chrome ----
    title?: string;
    icon?: ReactNode;
    headerActions?: ReactNode;

    // ---- Execute button ----
    executeLabel?: string;
    executeIcon?: ReactNode;
    /** Force-disable execute (e.g. required upstream not connected yet). */
    executeDisabled?: boolean;
    /** Treated as input node — execute button stays visible in execute mode. */
    isInputNode?: boolean;

    // ---- Misc ----
    selected?: boolean;
    count?: number;
    className?: string;
    children?: ReactNode;
    overlay?: ReactNode;
    /** Whether to auto-render AbiHandles. Default true. */
    autoHandles?: boolean;
    /** Whether to show plugin selector. Default true. */
    showPluginSelect?: boolean;
    /** Optional node.data passthrough for chrome (defaults to form state). */
    data?: BaseNodeData;
    /** Custom task update handler (forwarded to useAbiExecution). */
    onTaskUpdate?: (
        task: Task,
    ) => boolean | undefined | Promise<boolean | undefined>;
    /** Final-stage prompt transformer (forwarded to useAbiExecution). */
    transformPrompts?: (
        prompts: Record<string, unknown>[],
    ) => Record<string, unknown>[];
}

export function AbiNodeShell<F extends NodeSlot>({
    feature,
    form,
    title,
    icon,
    headerActions,
    executeLabel,
    executeIcon,
    executeDisabled,
    isInputNode,
    selected,
    count,
    className,
    children,
    overlay,
    autoHandles = true,
    showPluginSelect = true,
    data,
    onTaskUpdate,
    transformPrompts,
}: AbiNodeShellProps<F>) {
    // Nodes gate on the input snapshot in their data (`texts` / `fileKeys`),
    // which only "generate from here" fills. A node wired by hand or by the
    // agent has none, yet a run reads its inputs from the edges; an incoming
    // edge therefore lifts the gate, and a missing input fails the run itself.
    const nodeId = useNodeId();
    const hasIncomingEdge = useStore((state) =>
        (state.edges as Edge[]).some((e) => e.target === nodeId),
    );
    const disabled = Boolean(executeDisabled) && !hasIncomingEdge;
    const exec = useAbiExecution({
        feature,
        form,
        disabled,
        onTaskUpdate,
        transformPrompts,
    });

    return (
        <BaseNodeShell
            selected={selected}
            count={count}
            data={data ?? (form.state as BaseNodeData)}
            overlay={overlay}
            className={className}
            title={title}
            icon={icon}
            headerActions={headerActions}
            loading={exec.loading}
            elapsedSeconds={exec.elapsedSeconds}
            progressLabel={exec.progressLabel}
            thinkingText={exec.thinkingText}
            runProgress={exec.runProgress}
            isExecuteMode={exec.isExecuteMode}
            onExecute={exec.run}
            onCancel={exec.canCancel ? exec.cancel : undefined}
            executeLabel={executeLabel}
            executeIcon={executeIcon}
            executeDisabled={disabled || !exec.canRun}
            isInputNode={isInputNode}
            feature={feature}
            showPluginSelect={showPluginSelect}
            missingPluginOpen={exec.missingPluginOpen}
            setMissingPluginOpen={exec.setMissingPluginOpen}
        >
            {children}
            {autoHandles && <AbiHandles feature={feature} />}
        </BaseNodeShell>
    );
}
