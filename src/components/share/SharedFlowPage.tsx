import type { Metadata } from "next";
import Link from "next/link";
import { CleanCopyLink, DescribeYourOwn, OpenSharedFlowLink, WalkSharedFlowLink, SharedFlowView } from "@/components/ShareAnalytics";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { COLOPHON_CLEAN_COPY_HREF, COLOPHON_CONTACT_EMAIL, COMMUNITY_NAME } from "@/lib/site";
import { colophon } from "@/lib/colophon";
import { Colophon } from "@/components/Colophon";
import { buildTrustReceipt } from "@/lib/trust/receipt";
import { ILLUSTRATIVE_EXPORT_NOTE, ILLUSTRATIVE_NOTE_SHORT } from "@/lib/flows/framing";
import { stripTypeLabel } from "@/lib/schema/annotationText";
import { legendForEdges } from "@/lib/export/legend";
import { dotFill, edgeStyle, onEdgeColor } from "@/lib/diagram/edgeStyle";
import type { PartyRole } from "@/lib/diagram/roles";
import { ArrowLeftRight, Cpu, Globe, Landmark, Network, Shield, Store, User, Wallet, type LucideIcon } from "lucide-react";
import { staticDiagram, staticDiagramV2, V2_HOLDS_EXTRA, type StaticDiagram } from "@/lib/export/staticDiagram";
import { STEP_CUE_ICON } from "@/components/edgeGlyph";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { LAYOUT_V2_DEFAULT, PILL, stepCapsuleWidth, stepCircleWidth } from "@/lib/diagram/layoutV2";
import { truncateAtWordBoundary } from "@/lib/text/truncate";

/**
 * The landing for a shared diagram, used by both link formats:
 *   /s/<id>        short link, diagram stored server-side (lib/sharedFlows.ts)
 *   /share/<hash>  older self-contained link (lib/share.ts), still supported
 *
 * Shows the diagram itself (a static SVG that fits a 390px phone as well as a
 * desktop), its legend and numbered steps, the trust receipt, and a clear
 * "Open in the studio" action. The studio hand-off always uses /studio#f=<hash>
 * so the studio needs no change for either link format.
 */

const SITE_NAME = "Flow of Funds, by Fintech North";

/** og:description / meta description target length. Kept well under the
    ~160-char point where Google and most unfurlers start truncating, so our
    own word-boundary cut (see truncateAtWordBoundary) is the one that shows,
    not theirs. */
const SHARE_DESCRIPTION_MAX = 155;

/** Page metadata for a shared diagram. Analytics never sees this title (see analyticsPageTitle). */
export function sharedFlowMetadata(flow: FlowOfFunds | null, url: string): Metadata {
  // Share links are user-made: crawlable (so unfurlers can read the card) but never indexed.
  const robots = { index: false, follow: true };
  if (!flow) {
    return {
      title: "Shared diagram · Flow of Funds",
      description: "This shared diagram could not be opened. The link may be incomplete or older than 90 days.",
      robots,
    };
  }
  const receipt = buildTrustReceipt(flow);
  const rails = (flow.metadata.primaryRails ?? []).slice(0, 3).join(", ");
  const desc = [
    ILLUSTRATIVE_NOTE_SHORT,
    `${flow.nodes.length} parties, ${flow.edges.length} steps${rails ? ` (${rails})` : ""}.`,
    `${receipt.origin.label}; human review ${receipt.humanReview.label.toLowerCase()}.`,
    flow.metadata.description ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const description = truncateAtWordBoundary(desc, SHARE_DESCRIPTION_MAX);
  const title = `${flow.metadata.title} · Flow of Funds`;
  return {
    title,
    description,
    alternates: { canonical: url },
    robots,
    openGraph: { title, description, type: "article", url, siteName: SITE_NAME, locale: "en_CA" },
    twitter: { card: "summary_large_image", title, description },
  };
}

/** Role icons for the share drawing (server-side twin of the studio's
    RoleTile). The caption under each name comes from roleCaption, the same
    function the studio card uses. */
const ROLE_ICON: Record<PartyRole, LucideIcon> = {
  person: User,
  merchant: Store,
  bank: Landmark,
  "central-bank": Landmark,
  network: Network,
  processor: Cpu,
  wallet: Wallet,
  settlement: ArrowLeftRight,
  regulator: Shield,
  correspondent: Globe,
};
function roleIcon(role: PartyRole, x: number, y: number, size: number) {
  const Icon = ROLE_ICON[role];
  return <Icon x={x} y={y} width={size} height={size} strokeWidth={1.8} aria-hidden />;
}

/** `pan` (the phone drawing): drawn at no less than 80% of its design width,
    inside a sideways-scrolling frame, so the text stays readable instead of
    shrinking to fit a 320px screen. */
function DiagramSvg({ diagram, title, idPrefix, pan = false }: { diagram: StaticDiagram; title: string; idPrefix: string; pan?: boolean }) {
  const colors = [...new Set(diagram.edges.map((e) => e.color))];
  const markerId = (c: string) => `${idPrefix}-arrow-${c.replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <svg
      viewBox={`0 0 ${diagram.width} ${diagram.height}`}
      width={pan ? undefined : "100%"}
      role="img"
      aria-label={`Diagram of ${title}: ${diagram.nodes.length} parties and ${diagram.edges.length} steps. The steps are listed below.`}
      className="mx-auto block h-auto"
      style={
        pan
          ? { width: `max(${Math.round(diagram.width * 0.8)}px, 100%)`, maxWidth: "none" }
          : { maxWidth: Math.round(diagram.width * 1.15) }
      }
    >
      <defs>
        {colors.map((c) => (
          <marker key={c} id={markerId(c)} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill={c} />
          </marker>
        ))}
      </defs>
      {diagram.edges.map((e) => (
        <path
          key={e.id}
          d={e.d}
          fill="none"
          stroke={e.color}
          strokeWidth={e.width ?? 2}
          strokeDasharray={e.dash}
          strokeLinecap={e.cap}
          markerEnd={`url(#${markerId(e.color)})`}
          markerStart={e.bidirectional ? `url(#${markerId(e.color)})` : undefined}
        />
      ))}
      {diagram.nodes.map((n) => {
        // Look v2 card: white, 10px radius, hairline, a 3px top edge and a
        // tinted icon tile in the role colour (tokens keyed off data-role).
        const r = 10;
        const tile = 26;
        const tx = n.x + 10;
        // A card with a HOLDS line is taller: the name block centres in the
        // top 60px and the line sits under a hairline divider.
        const head = n.holds ? n.h - V2_HOLDS_EXTRA : n.h;
        const ty = n.y + (head - tile) / 2;
        const textX = tx + tile + 9;
        const nameTop = n.y + head / 2 - (n.lines.length - 1) * 7.5 - 3;
        return (
          <g key={n.id} data-role={n.role}>
            <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={r} fill="var(--surface)" stroke="var(--line)" />
            <path
              d={`M${n.x + 0.5} ${n.y + r} a${r - 0.5} ${r - 0.5} 0 0 1 ${r - 0.5} ${-(r - 0.5)} h${n.w - 2 * r} a${r - 0.5} ${r - 0.5} 0 0 1 ${r - 0.5} ${r - 0.5}`}
              fill="none"
              stroke="var(--rc)"
              strokeWidth={3}
            />
            <rect x={tx} y={ty} width={tile} height={tile} rx={7} fill="var(--rt)" />
            <g style={{ color: "var(--ri)" }}>{roleIcon(n.role, tx + 5, ty + 5, 16)}</g>
            {n.lines.map((line, i) => (
              <text key={i} x={textX} y={nameTop + i * 15} fontSize={13} fontWeight={600} fill="var(--ink)">
                {line}
              </text>
            ))}
            <text x={textX} y={nameTop + (n.lines.length - 1) * 15 + 15} fontSize={8.5} fontWeight={600} letterSpacing="0.12em" fill="var(--rc)">
              {n.caption.toUpperCase()}
            </text>
            {n.holds && (
              <>
                <line x1={tx} x2={n.x + n.w - 10} y1={n.y + head - 2} y2={n.y + head - 2} stroke="var(--line)" />
                <text x={tx} y={n.y + head + 11.5} fontSize={8} fontWeight={700} letterSpacing="0.1em" fill="var(--settle-text)">
                  HOLDS
                </text>
                <text x={tx + 40} y={n.y + head + 11.5} fontSize={10} fontWeight={500} fill="var(--ink-2)">
                  {n.holds}
                </text>
              </>
            )}
          </g>
        );
      })}
      {diagram.edges.map((e) =>
        e.pill ? (
          // Layout v2: the leg's label pill, drawn where ELK reserved room for
          // it (same step dot + short text as the studio canvas).
          <g key={`pill-${e.id}`}>
            <rect x={e.pill.x} y={e.pill.y} width={e.pill.w} height={e.pill.h} rx={e.pill.lines.length > 1 ? 14 : e.pill.h / 2} fill="var(--label-bg)" stroke="var(--label-line)" />
            {e.ordinal != null && (
              <>
                {/* The step capsule, as on the canvas: the number alone in its
                    circle, then a small muted type cue ($ money, arrows
                    settlement or funding, envelope message, % fee) after it,
                    so a "%" never touches a digit. */}
                <rect
                  x={e.pill.x + 1 + PILL.padL}
                  y={e.pill.y + e.pill.h / 2 - 9.5}
                  width={stepCircleWidth(e.ordinal)}
                  height={19}
                  rx={9.5}
                  fill={e.message ? "var(--label-bg)" : dotFill(e.color)}
                  stroke={e.message ? e.color : dotFill(e.color)}
                  strokeWidth={1.25}
                />
                <text
                  x={e.pill.x + 1 + PILL.padL + stepCircleWidth(e.ordinal) / 2}
                  y={e.pill.y + e.pill.h / 2 + 3.6}
                  fontSize={10.5}
                  fontWeight={600}
                  textAnchor="middle"
                  fill={e.message ? "var(--mute)" : onEdgeColor(e.color)}
                >
                  {e.ordinal}
                </text>
                <g style={{ color: "var(--mute)" }}>
                  {(() => {
                    const Cue = STEP_CUE_ICON[e.kind];
                    return <Cue x={e.pill.x + 1 + PILL.padL + stepCircleWidth(e.ordinal) + PILL.cueGap} y={e.pill.y + e.pill.h / 2 - PILL.cue / 2} width={PILL.cue} height={PILL.cue} strokeWidth={2.6} aria-hidden />;
                  })()}
                </g>
              </>
            )}
            {e.pill.lines.map((line, i) => (
              <text
                key={i}
                x={e.pill!.x + 1 + PILL.padL + (e.ordinal != null ? stepCapsuleWidth(e.ordinal) + PILL.gap : 0)}
                y={e.pill!.y + e.pill!.h / 2 + 4.3 + (i - (e.pill!.lines.length - 1) / 2) * 15}
                fontSize={12.5}
                fontWeight={500}
                fill="var(--ink-2)"
              >
                {line}
              </text>
            ))}
          </g>
        ) : e.ordinal != null ? (
          <g key={`chip-${e.id}`}>
            <circle
              cx={e.chip.x}
              cy={e.chip.y}
              r={9}
              fill={e.message ? "var(--label-bg)" : dotFill(e.color)}
              stroke={e.message ? e.color : dotFill(e.color)}
              strokeWidth={1.5}
              strokeDasharray={e.dashed ? "3 2" : undefined}
            />
            <text x={e.chip.x} y={e.chip.y + 3.5} fontSize={10} fontWeight={700} textAnchor="middle" fill={e.message ? "var(--ink-2)" : onEdgeColor(e.color)}>
              {e.ordinal}
            </text>
          </g>
        ) : null,
      )}
      <text
        x={diagram.width / 2}
        y={diagram.height / 2}
        textAnchor="middle"
        fontSize={Math.max(22, Math.min(diagram.width / 12, 42))}
        fontWeight={700}
        fill="var(--ink)"
        opacity={0.055}
        transform={`rotate(-15 ${diagram.width / 2} ${diagram.height / 2})`}
        pointerEvents="none"
        aria-hidden="true"
      >
        {COMMUNITY_NAME}
      </text>
    </svg>
  );
}

/** Which drawing the share page uses: the link's ?layout=v1 / v2 when it has
    one (the studio adds it when its author is off the default), else the
    default layout. */
export function shareLayout(param: string | string[] | undefined): "v1" | "v2" {
  const v = Array.isArray(param) ? param[0] : param;
  if (v === "v1" || v === "v2") return v;
  return LAYOUT_V2_DEFAULT ? "v2" : "v1";
}

export async function SharedFlowPage({
  flow,
  studioHref,
  layout = LAYOUT_V2_DEFAULT ? "v2" : "v1",
  shareId = null,
}: {
  flow: FlowOfFunds | null;
  studioHref: string;
  layout?: "v1" | "v2";
  /** Content-free share id for analytics (lib/share-ref). */
  shareId?: string | null;
}) {
  const receipt = flow ? buildTrustReceipt(flow) : null;
  const v2 = layout === "v2";
  // v2 matches the studio canvas: the role grid on desktop, the stacked chain
  // on a phone. A layout failure falls back to the v1 drawing, never to no
  // diagram.
  const [wide, tall] = flow
    ? v2
      ? await Promise.all([staticDiagramV2(flow, "grid"), staticDiagramV2(flow, "stack")]).catch(() => [
          staticDiagram(flow, "LR"),
          staticDiagram(flow, "TB"),
        ])
      : [staticDiagram(flow, "LR"), staticDiagram(flow, "TB")]
    : [null, null];
  // v1: desktop reads left to right when that stays legible (the card is
  // ~1,100px wide); a long chain would shrink to unreadable text, so it goes
  // top to bottom instead, at close to full size. v2's grid is already
  // compact, so desktop always uses it.
  const desktop = wide && tall ? (v2 || wide.width <= 1150 ? wide : tall) : null;
  const legend = flow ? legendForEdges(flow.edges) : [];
  const labelOf = new Map((flow?.nodes ?? []).map((n) => [n.id, n.label]));
  const steps = flow
    ? [...flow.edges].sort((a, b) => (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER))
    : [];

  return (
    <>
      <SiteHeader />
      <main className="mx-auto flex min-h-screen max-w-5xl flex-col px-4 pb-12 pt-4 sm:px-6">
        <SharedFlowView valid={Boolean(flow)} shareId={shareId} />

        {flow && wide && tall ? (
          <article className="mt-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-sm sm:p-8">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--mute)]">Shared diagram</p>
            <h1 className="mt-2 text-[26px] font-bold leading-tight tracking-tight text-[var(--ink)] sm:text-[32px]">
              {flow.metadata.title}
            </h1>
            <p className="mt-3 text-[14px] text-[var(--mute)] sm:text-[15px]">
              {flow.nodes.length} parties · {flow.edges.length} steps
              {flow.metadata.primaryRails?.length ? ` · ${flow.metadata.primaryRails.slice(0, 4).join(", ")}` : ""}
              {flow.metadata.jurisdiction?.length ? ` · ${flow.metadata.jurisdiction.join(" · ")}` : ""}
            </p>

            <WalkSharedFlowLink href={studioHref} />

            <figure className="mt-5 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2 sm:p-4">
              <div className="sm:hidden">
                <p data-share-pan-hint className="mb-2 px-1 text-[12px] text-[var(--mute)]">
                  Swipe to pan, or open in the studio to zoom.
                </p>
                <div
                  data-share-pan
                  role="region"
                  aria-label="Diagram, scrolls sideways"
                  tabIndex={0}
                  className="overflow-x-auto overscroll-x-contain rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/40"
                >
                  <DiagramSvg diagram={tall} title={flow.metadata.title} idPrefix="tb" pan />
                </div>
              </div>
              <div className="hidden sm:block">
                <DiagramSvg diagram={desktop ?? wide} title={flow.metadata.title} idPrefix="lr" />
              </div>
              <figcaption className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-[var(--line)] px-1 pt-3 text-[12px] text-[var(--mute)]">
                {legend.map((row) => (
                  <span key={row.key} className="inline-flex items-center gap-1.5">
                    <svg width="26" height="6" aria-hidden>
                      <line x1="2" y1="3" x2="24" y2="3" stroke={row.color} strokeWidth="2.5" strokeDasharray={row.dash} strokeLinecap={row.cap} />
                    </svg>
                    {row.label}
                  </span>
                ))}
              </figcaption>
            </figure>
            <p className="mt-2 text-[12.5px] text-[var(--mute)]">{ILLUSTRATIVE_EXPORT_NOTE}</p>

            <OpenSharedFlowLink href={studioHref} />

            {flow.metadata.description ? (
              <p className="mt-6 max-w-3xl text-[15px] leading-relaxed text-[var(--ink)] sm:text-[16px]">{flow.metadata.description}</p>
            ) : null}

            <section aria-labelledby="shared-steps" className="mt-6 max-w-3xl">
              <h2 id="shared-steps" className="text-[14px] font-bold text-[var(--ink)]">Steps</h2>
              <ol className="mt-2 space-y-2">
                {steps.map((e, i) => (
                  <li key={e.id} className="flex gap-2.5 text-[13px] leading-snug">
                    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden className="mt-px shrink-0">
                      <circle
                        cx="10"
                        cy="10"
                        r="8.5"
                        fill={edgeStyle(e).message ? "var(--label-bg)" : dotFill(edgeStyle(e).color)}
                        stroke={edgeStyle(e).message ? edgeStyle(e).color : dotFill(edgeStyle(e).color)}
                        strokeWidth="1.5"
                        strokeDasharray={edgeStyle(e).dashed ? "3 2" : undefined}
                      />
                      <text x="10" y="13.5" fontSize="10" fontWeight="700" textAnchor="middle" fill={edgeStyle(e).message ? "var(--ink-2)" : onEdgeColor(edgeStyle(e).color)}>
                        {e.ordinal ?? i + 1}
                      </text>
                    </svg>
                    <span>
                      <span className="font-semibold text-[var(--ink)]">{e.label || e.type}</span>
                      <span className="text-[var(--mute)]">
                        {" "}
                        {labelOf.get(e.source) ?? e.source} → {labelOf.get(e.target) ?? e.target}
                        {e.rail ? ` · ${e.rail}` : ""}
                        {e.timing ? ` · ${e.timing}` : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </section>

            {receipt ? (
              <section aria-label="Sources and assumptions" className="mt-6 max-w-3xl rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[12px] font-bold text-[var(--ink)]">Sources and assumptions</h2>
                  <span className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-[10px] font-semibold text-[var(--ink)]">
                    {receipt.origin.label}
                  </span>
                </div>
                <p className="mt-2 text-[12px] leading-relaxed text-[var(--ink)]">
                  Document/rail support: {receipt.evidence.coveredLegs}/{receipt.evidence.relevantLegs} non-fee legs
                  matched. This is not claim verification.
                </p>
                <p className="mt-1 text-[12px] text-[var(--mute)]">
                  Human review: {receipt.humanReview.label}
                  {receipt.humanReview.recorded ? ` · ${receipt.humanReview.detail}` : ""}
                </p>
                {receipt.assumptions.length || receipt.warnings.length ? (
                  <div className="mt-3 border-t border-[var(--line)] pt-3">
                    <h3 className="text-[11px] font-bold text-[var(--ink)]">Attached assumptions and warnings</h3>
                    <ul className="mt-1.5 space-y-1 text-[11.5px] leading-relaxed text-[var(--mute)]">
                      {receipt.assumptions.map((item) => (
                        <li key={`assumption-${item}`}>
                          <b>Assumption:</b> {stripTypeLabel(item, "assumption")}
                        </li>
                      ))}
                      {receipt.warnings.map((item) => (
                        <li key={`warning-${item}`}>
                          <b>Warning:</b> {stripTypeLabel(item, "warning")}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="mt-2 text-[11px] text-[var(--mute)]">No assumptions or warnings are attached to this diagram.</p>
                )}
                {receipt.evidence.sources.length > 0 ? (
                  <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1" aria-label="Matched sources">
                    {receipt.evidence.sources.map((source) => (
                      <li key={source.url}>
                        <a
                          href={source.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] font-semibold text-[var(--red-text)] underline-offset-2 hover:underline"
                        >
                          {source.label}
                          <span className="sr-only"> (opens in a new tab)</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}

            {/* Reading order on every viewport: title, diagram, note, Open in
                the studio, summary, steps, trust receipt, then the invitation
                to draw your own, then the colophon. */}
            <DescribeYourOwn shareId={shareId} />

            <p className="mt-6 text-[13px] text-[var(--mute)]">
              An independent Fintech North community project, shared as a public preview.
            </p>
          </article>
        ) : (
          <div className="mt-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-6 shadow-sm sm:p-8">
            <h1 className="text-[24px] font-bold tracking-tight text-[var(--ink)]">We couldn’t open this shared diagram</h1>
            <p className="mt-3 text-[15px] text-[var(--mute)]">
              The link may be incomplete, or older than 90 days (shared links expire then). You can start a fresh
              diagram in the studio.
            </p>
            <Link
              href="/studio"
              className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[var(--go-bg)] px-5 py-2.5 text-[14px] font-semibold text-[var(--go-text)] transition-colors hover:opacity-90"
            >
              Open the studio →
            </Link>
          </div>
        )}
        {/* A shared link is many readers' first page: the colophon names the
            tool, its author and the way back (lib/colophon; prints too). */}
        <Colophon
          className="mt-10"
          data={colophon(flow?.metadata.source, { hasFlow: Boolean(flow) })}
          contact={
            <CleanCopyLink href={COLOPHON_CLEAN_COPY_HREF} shareId={shareId}>
              {COLOPHON_CONTACT_EMAIL}
            </CleanCopyLink>
          }
        />
      </main>
      <SiteFooter />
    </>
  );
}
