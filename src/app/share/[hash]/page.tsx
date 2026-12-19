import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { decodeHashToFlow } from "@/lib/share";
import { shareIdFor, withShareRef } from "@/lib/share-ref";
import { SharedFlowPage, shareLayout, sharedFlowMetadata } from "@/components/share/SharedFlowPage";

/**
 * Older, self-contained share link (/share/<hash>): the whole diagram rides in
 * the path. New links are short (/s/<id>, see app/s/[id]); this route stays so
 * every link already posted keeps working. The page itself is SharedFlowPage.
 *
 * A share link is UNTRUSTED: decodeHashToFlow never throws and returns null on
 * anything malformed, which answers 404 with the friendly "couldn't open"
 * page (./not-found.tsx).
 */

export async function generateMetadata({ params }: { params: Promise<{ hash: string }> }): Promise<Metadata> {
  const { hash } = await params;
  const flow = await decodeHashToFlow(hash).catch(() => null);
  if (!flow) notFound();
  return sharedFlowMetadata(flow, `/share/${hash}`);
}

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<{ hash: string }>;
  searchParams: Promise<{ layout?: string | string[] }>;
}) {
  const { hash } = await params;
  const layout = shareLayout((await searchParams).layout);
  const flow = await decodeHashToFlow(hash).catch(() => null);
  if (!flow) notFound();
  // Content-free attribution id (lib/share-ref): a digest, never the hash.
  const shareId = await shareIdFor("h", hash);
  return <SharedFlowPage flow={flow} studioHref={withShareRef(`/studio#f=${hash}`, shareId)} layout={layout} shareId={shareId} />;
}
