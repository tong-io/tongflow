"use client";

import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";
import {
    Button,
    cn,
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "tongflow/canvas";
import { useAgentChat } from "@/hooks/use-agent-chat";

const btnClass =
    "h-10 rounded-xl border px-3 gap-1.5 transition-all duration-200 bg-white border-gray-100 text-gray-600 hover:bg-gray-50 hover:text-gray-900 dark:bg-zinc-800 dark:border-zinc-700 dark:text-gray-300 dark:hover:text-white dark:hover:bg-zinc-700";

/** Opens and closes the side-panel agent (top-right of the canvas). */
export function AgentToggleButton() {
    const t = useTranslations("Agent");
    const open = useAgentChat((s) => s.open);
    const toggle = useAgentChat((s) => s.toggle);
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    onClick={toggle}
                    aria-pressed={open}
                    className={cn(
                        btnClass,
                        open &&
                            "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300",
                    )}
                >
                    <Bot className="h-5 w-5" />
                    <span className="text-sm font-medium">{t("title")}</span>
                </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
                {open ? t("close") : t("open")}
            </TooltipContent>
        </Tooltip>
    );
}
