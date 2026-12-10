"use client";

import { Hourglass, Link2Off, PauseCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

/**
 * The App's page frame: a phone-width column on a soft background. Embedded
 * (the editor's phone preview), it fills its container and scrolls inside
 * it, so the pinned button sits at the bottom of the phone, not the window.
 */
export function AppH5Frame({
    children,
    embedded = false,
}: {
    children: ReactNode;
    embedded?: boolean;
}) {
    if (embedded) {
        return (
            <div className="h-full overflow-y-auto overscroll-contain bg-[#f6f7f9] text-[#14171f]">
                <div className="relative flex min-h-full w-full flex-col">
                    {children}
                </div>
            </div>
        );
    }
    return (
        <div className="min-h-dvh bg-[#eceef2] text-[#14171f]">
            <div className="relative mx-auto flex min-h-dvh w-full max-w-[480px] flex-col bg-[#f6f7f9]">
                {children}
            </div>
        </div>
    );
}

/** "Powered by TongFlow", small and grey, linking to the website. */
export function PoweredBy() {
    const t = useTranslations("AppPage");
    return (
        <a
            href="https://www.tongflow.com"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-1.5 py-5 text-[11px] text-[#9ca3af]"
        >
            {t.rich("poweredBy", {
                brand: () => (
                    <img
                        src="/brand/tongflow-wordmark.svg"
                        alt="TongFlow"
                        className="h-3 opacity-60"
                    />
                ),
            })}
        </a>
    );
}

export type AppH5NoticeKind = "offline" | "limit" | "notFound";

const NOTICE_ICON: Record<AppH5NoticeKind, typeof PauseCircle> = {
    offline: PauseCircle,
    limit: Hourglass,
    notFound: Link2Off,
};

/** A whole-page notice: the App is offline, used up, or the link is dead. */
export function AppH5Notice({ kind }: { kind: AppH5NoticeKind }) {
    const t = useTranslations("AppPage");
    const Icon = NOTICE_ICON[kind];
    return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
            <div className="flex size-16 items-center justify-center rounded-full bg-white shadow-sm">
                <Icon className="size-8 text-[#6b7280]" strokeWidth={1.6} />
            </div>
            <h1 className="mt-2 text-lg font-bold">{t(`${kind}Title`)}</h1>
            <p className="max-w-[300px] text-sm leading-relaxed text-[#6b7280]">
                {t(`${kind}Hint`)}
            </p>
            <div className="mt-6">
                <PoweredBy />
            </div>
        </div>
    );
}
