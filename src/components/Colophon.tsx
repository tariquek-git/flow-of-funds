import type { ReactNode } from "react";
import { NorthMark } from "./FintechNorthMark";
import type { Colophon as ColophonData } from "@/lib/colophon";

/**
 * The diagram colophon for HTML surfaces: the share page (/s/ and /share/)
 * and the studio's printout. A compact band under the content, never over
 * the diagram. Colours are theme tokens and the mark reads --mark-node, so
 * the band works in light and dark (and prints on white). Strings come from
 * lib/colophon, the same source as the PNG, PDF and email draft.
 *
 * Server-safe (no hooks). `contact` lets the share page swap in its tracked
 * clean-copy link (ShareAnalytics' CleanCopyLink); the default is a plain
 * mailto.
 */
export function Colophon({
  data,
  contact,
  className = "",
}: {
  data: ColophonData;
  contact?: ReactNode;
  className?: string;
}) {
  const link = "underline underline-offset-2 hover:text-[var(--ink)]";
  return (
    <footer
      aria-label="About this diagram"
      data-colophon=""
      className={`break-inside-avoid border-t border-[var(--line)] pt-4 text-[12px] leading-relaxed text-[var(--mute)] ${className}`}
    >
      <div className="flex items-start gap-3">
        <NorthMark size={28} title={`${data.community} mark`} className="mt-0.5 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          <p className="text-[var(--ink)]">
            {data.stamp ? (
              <span data-colophon-stamp="" className="font-semibold">
                {data.stamp}.{" "}
              </span>
            ) : null}
            <span>
              {data.product} by{" "}
              <a href={data.communityUrl} className={link}>
                {data.community}
              </a>{" "}
              ·{" "}
              <a href={data.siteUrl} className={link}>
                {data.siteHost}
              </a>
            </span>
          </p>
          <p>
            <a href={data.authorUrl} rel="me" className={link}>
              {data.builtBy}
            </a>{" "}
            · <span className="italic">{data.why}</span>
          </p>
          <p>
            Questions or a clean copy:{" "}
            {contact ?? (
              <a href={data.cleanCopyHref} className={link}>
                {data.contactEmail}
              </a>
            )}
          </p>
        </div>
      </div>
    </footer>
  );
}
