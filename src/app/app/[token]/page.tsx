import type { Metadata, Viewport } from "next";
import { AppLinkPage } from "@/components/app-h5/app-link-page";
import { findAppByToken, publicAppView } from "@/lib/app/apps.server";

/**
 * /app/<link token>: a published App for whoever holds the link. Outside
 * the self-host token gate; the link itself is checked here and by every
 * `/api/app/<token>/…` call the page makes.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = Promise<{ token: string }>;

export const viewport: Viewport = {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    themeColor: "#f6f7f9",
};

export async function generateMetadata({
    params,
}: {
    params: Params;
}): Promise<Metadata> {
    const app = await findAppByToken((await params).token);
    return {
        title: app?.status === "live" ? app.name : "TongFlow",
        description: app?.status === "live" ? app.description : undefined,
        // A private link: never index it, never leak it as a referrer.
        robots: { index: false, follow: false },
        referrer: "no-referrer",
    };
}

export default async function AppPage({ params }: { params: Params }) {
    const { token } = await params;
    const app = await findAppByToken(token);
    if (!app) return <AppLinkPage token={token} view={null} />;
    if (app.status !== "live") {
        return <AppLinkPage token={token} view={null} notice="offline" />;
    }
    if (app.maxRuns !== null && app.runCount >= app.maxRuns) {
        return <AppLinkPage token={token} view={null} notice="limit" />;
    }
    return <AppLinkPage token={token} view={publicAppView(app)} />;
}
