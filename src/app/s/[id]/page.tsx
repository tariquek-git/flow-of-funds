import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { encodeFlowToHash } from "@/lib/share";
import { shareIdFor, withShareRef } from "@/lib/share-ref";
import { SharedFlowPage, shareLayout, sharedFlowMetadata } from "@/components/share/SharedFlowPage";
import { loadShared } from "./load";

/**
 * Short share link: /s/<id>. The diagram is stored server-side for 90 days
 * (lib/sharedFlows.ts, fof.shared_flows), so the link is ~40 characters and
 * safe to paste into LinkedIn. "Open in the studio" hands the same flow to the
 * studio as /studio#f=<hash>, the path the studio already decodes.
 * An unknown or malformed id answers 404 with the friendly page (not-found.tsx).
 */

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return sharedFlowMetadata(await loadShared(id), `/s/${id}`);
}

export default async function ShortSharePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ layout?: string | string[] }>;
}) {
  const { id } = await params;
  const layout = shareLayout((await searchParams).layout);
  const flow = await loadShared(id);
  // Unknown, malformed or expired id: a real 404 (not a soft 200) that still
  // renders the friendly "couldn't open" page (./not-found.tsx), noindex.
  if (!flow) notFound();
  const hash = flow ? await encodeFlowToHash(flow).catch(() => null) : null;
  // Content-free attribution id (lib/share-ref): never the /s/ id itself.
  const shareId = await shareIdFor("s", id);
  return (
    <SharedFlowPage
      flow={flow}
      studioHref={withShareRef(hash ? `/studio#f=${hash}` : "/studio", shareId)}
      layout={layout}
      shareId={shareId}
    />
  );
}
