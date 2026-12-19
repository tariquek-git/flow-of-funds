"use client";

import { memo, useRef, type ReactNode } from "react";
import { Handle, Position, useReactFlow, useStore, type NodeProps } from "@xyflow/react";
import { countryTag, partyRole, roleCaption } from "@/lib/diagram/roles";
import { RoleTile } from "./RoleTile";
import type { CustodyKind, FoFNode, MoneyKind } from "@/lib/schema/flow";
import type { ElementProvenance } from "@/lib/export/exhibit";
import { brandBadge } from "@/lib/diagram/brands";
import { CUSTODY_KIND_LABEL, custodyOf, holdsLine, holdsText, type TreasuryDwell } from "@/lib/diagram/custody";
import { CUSTODY_PLATE_ALLOWANCE, DIMS } from "@/lib/diagram/layout";
import { useStudio, type DetailLevel } from "@/lib/state/store";
import { useIsMobile } from "@/lib/state/useIsMobile";
import { NotePin } from "./NotePin";
import { SelectionToolbar } from "./SelectionToolbar";
import { ProvenanceMarker, provenanceAria } from "./ProvenanceMarker";

const TYPE_STYLES: Record<FoFNode["type"], { selected: string }> = {
  // Look v2: every party card is neutral and the role shows in the icon tile
  // (RoleTile). The node type only sets the selection ring, which is the same
  // for all four.
  endpoint: { selected: "ring-[var(--focus)]" },
  institution: { selected: "ring-[var(--focus)]" },
  intermediary: { selected: "ring-[var(--focus)]" },
  treasury: { selected: "ring-[var(--focus)]" },
};

/**
 * "Where it sits" decorations stamped by the FlowCanvas decoration memo —
 * DOWNSTREAM of the stable positions memo, so none of these can ever re-run
 * layout (the positions-memo invariant). All optional: absent outside the
 * custody lens / a walkthrough.
 */
type CustodyDecor = {
  /** Custody lens active: this card grows the plate below it (treasury nodes
      and any node with authored custody; showsCustodyPlate). */
  _custodyLens?: boolean;
  /** Faint-context opacity for non-treasury parties under the custody lens
      (endpoints floored at 0.75 — never ghost the humans the story is about). */
  _custodyDim?: number;
  /** This treasury node's money-leg dwell window (treasuryLegSchedule) — only
      present when every touching money leg carries an ordinal (hide, never guess). */
  _dwell?: TreasuryDwell;
  /** Walkthrough only: value currently RESTS here (the walk has reached the
      first money leg in and not yet the last one out). Drives the cobalt
      custody-held ring (custody is not an exception, so never crimson); absent outside a walk or without dwell coverage. */
  _custodyHeld?: boolean;
  /** Map view (layout v2): the compact "holds" line inside the card (holdsLine:
      authored custody on a party that holds money for someone). Set on every
      lens, so the card height and the layout never change with the lens. */
  _holdsInline?: boolean;
};


/** 9px mono badge for WHAT KIND of money rests here (authored moneyKind only —
    the heuristic has no moneyKind counterpart by construction). */
const MONEY_KIND_BADGE: Record<MoneyKind, { badge: string; title: string }> = {
  commercial: { badge: "COM", title: "Commercial bank money: a claim on a commercial bank" },
  "central-bank": { badge: "CB", title: "Central bank money" },
  "e-money": { badge: "EM", title: "E-money balance" },
  "on-chain": { badge: "OC", title: "On-chain asset" },
};

function CustodyKindChip({ kind, guess }: { kind: CustodyKind; guess: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-0.5 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[var(--settle-text)]"
      title={
        guess
          ? "A guess from this party's label, not authored custody. Ask in the chat to confirm how custody is actually set up."
          : "How this account holds value, as authored in the flow"
      }
    >
      {CUSTODY_KIND_LABEL[kind]}
      {guess && (
        <>
          <span aria-hidden>?</span>
          <span className="sr-only">(a guess from the label, not authored)</span>
        </>
      )}
    </span>
  );
}

function PlateKey({ k }: { k: string }) {
  return (
    <span className="shrink-0 text-[8px] font-bold uppercase tracking-[0.1em] text-[var(--settle-text)]">
      {k}
    </span>
  );
}

function PlateRow({ k, v }: { k: string; v: string }) {
  // Long authored claims clamp to two lines (ellipsis, full text on hover via
  // title) instead of growing the plate past its height budget - a visibly
  // shortened claim with the full text one hover away, never a mid-claim cut.
  return (
    <div className="flex items-baseline gap-1.5">
      <PlateKey k={k} />
      <span
        className="min-w-0 text-[9.5px] font-medium leading-snug text-[var(--ink-2)] line-clamp-2"
        title={v}
      >
        {v}
      </span>
    </div>
  );
}

/**
 * The compact "holds" line inside a card (map view, every lens): who holds the
 * money here and whose it is, from AUTHORED custody only (holdsLine). One
 * truncated line with the full claim on hover, so the default view shows where
 * the money sits without the lens and without growing past one row. Inside the
 * card, so layout v2 measures it and no leg or label can cross it.
 */
function HoldsLine({ node, small }: { node: FoFNode; small: boolean }) {
  const h = holdsText(node);
  if (!h) return null;
  const { shown, full } = h;
  return (
    <div
      data-holds
      className={`flex min-w-0 items-baseline gap-1.5 border-t border-[var(--line)] ${small ? "mt-1 pt-1" : "mt-2 pt-1.5"}`}
      title={`Holds money: ${full}`}
    >
      <PlateKey k="HOLDS" />
      <span className="min-w-0 truncate text-[10px] font-medium leading-snug text-[var(--ink-2)]">{shown}</span>
    </div>
  );
}

/**
 * The custody plate under a card that holds value (a treasury node, or any
 * node with authored custody, such as a sponsor bank's FBO) while the "Where
 * it sits" lens is active. Cobalt keys on a neutral border: red stays
 * reserved for the North Star, Share and exceptions. Absolutely positioned BELOW the card so the DIMS boxes and lane
 * geometry hold (the lens never moves anything); FlowCanvas adds a matching
 * allowance to its chip-collision boxes only while the lens is on.
 *
 * Honesty rules, enforced here as well as upstream (custodyOf):
 *  - every text claim (HOLDS / UNTIL / PROTECTION) renders ONLY from the
 *    explicitly authored custody object; there is no inferred counterpart.
 *  - the kind chip may fall back to the keyword guess, presented AS a guess.
 *  - a treasury node with no authored custody degrades to the nudge line
 *    "custody: not specified, ask in the chat", never an invented claim.
 *  - the SITS row derives from the ordinal-covered money-leg schedule
 *    (treasuryLegSchedule): timing verbatim, hidden entirely without coverage.
 * Simple detail collapses the plate to just the kind chip (or the nudge).
 *
 * Height budget: the plate must fit BOTH the fixed inter-row gap (lanePad,
 * minus the 6px mt-1.5 offset) and the shared CUSTODY_PLATE_ALLOWANCE that the
 * chip-collision boxes and the PNG export bounds reserve - otherwise a tall
 * authored block bleeds under the next row's card or is clipped out of the
 * exported exhibit. Rows clamp to two lines (full text in title), and the
 * plate itself caps at min(lanePad - 6, allowance) with hidden overflow as a
 * hard backstop. Clamping is decoration, not layout: positions never move.
 */
const PLATE_TOP_OFFSET = 6; // the plate's mt-1.5, in px

function CustodyPlate({
  node,
  dwell,
  detail,
  holdsInline = false,
}: {
  node: FoFNode;
  dwell?: TreasuryDwell;
  detail: DetailLevel;
  /** The card already shows the holder on its "holds" line: the plate skips
      the HOLDS / FOR row instead of repeating it. */
  holdsInline?: boolean;
}) {
  const compact = detail === "overview";
  const dims = DIMS[detail] ?? DIMS.standard;
  const maxHeight = Math.min(
    dims.lanePad - PLATE_TOP_OFFSET,
    CUSTODY_PLATE_ALLOWANCE[detail] ?? CUSTODY_PLATE_ALLOWANCE.standard,
  );
  const { authored, inferredKind } = custodyOf(node);
  const kind = authored?.kind ?? inferredKind;
  const kindIsGuess = !authored?.kind && !!inferredKind;
  const holder = authored?.holder?.trim();
  const beneficiary = authored?.beneficiary?.trim();
  const atRisk = authored?.atRisk?.trim();
  const finality = authored?.finality?.trim();
  const protection = authored?.protection?.trim();
  const moneyKind = authored?.moneyKind;

  const chip = kind ? <CustodyKindChip kind={kind} guess={kindIsGuess} /> : null;
  const badge = moneyKind ? (
    <span
      className="rounded border border-[var(--line-2)] px-1 py-0.5 font-[family-name:var(--num)] tabular-nums text-[9px] font-semibold leading-none text-[var(--settle-text)]"
      title={MONEY_KIND_BADGE[moneyKind].title}
    >
      {MONEY_KIND_BADGE[moneyKind].badge}
    </span>
  ) : null;
  const dwellText = dwell
    ? `in ${dwell.firstIn.ordinal}${dwell.firstIn.timing ? ` · ${dwell.firstIn.timing}` : ""} → out ${dwell.lastOut.ordinal}${dwell.lastOut.timing ? ` · ${dwell.lastOut.timing}` : ""}`
    : null;
  const notSpecified = (
    <span className="text-[9.5px] font-medium leading-snug text-[var(--mute)]">
      custody: not specified, ask in the chat
    </span>
  );

  let body: ReactNode;
  if (compact) {
    // Simple detail: just the kind chip; a data-less node keeps the honest nudge.
    if (chip) body = <div className="flex flex-wrap items-center gap-1">{chip}</div>;
    else if (!authored) body = notSpecified;
    else return null; // authored data with no kind: nothing chip-sized to show
  } else if (!authored) {
    body = (
      <div className="space-y-1">
        {(chip || badge) && (
          <div className="flex flex-wrap items-center gap-1">
            {chip}
            {badge}
          </div>
        )}
        {notSpecified}
        {dwellText && <PlateRow k="SITS" v={dwellText} />}
      </div>
    );
  } else {
    body = (
      <div className="space-y-1">
        {!holdsInline && holder && (
          <PlateRow k="HOLDS" v={beneficiary ? `${holder} · for ${beneficiary}` : holder} />
        )}
        {!holdsInline && !holder && beneficiary && <PlateRow k="FOR" v={beneficiary} />}
        {(chip || badge) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <PlateKey k="AS" />
            {chip}
            {badge}
          </div>
        )}
        {(finality || atRisk) && (
          <PlateRow
            k={finality ? "UNTIL" : "AT RISK"}
            v={
              finality
                ? atRisk
                  ? `${finality} · at risk: ${atRisk}`
                  : finality
                : (atRisk as string)
            }
          />
        )}
        {protection && <PlateRow k="PROTECTION" v={protection} />}
        {dwellText && <PlateRow k="SITS" v={dwellText} />}
      </div>
    );
  }

  return (
    <div
      className="absolute left-0 right-0 top-full z-10 mt-1.5 overflow-hidden rounded-md border border-[var(--line-2)] bg-[var(--surface)]/[0.97] px-2 py-1.5"
      style={{ maxHeight }}
    >
      {body}
    </div>
  );
}

export const FofNodeView = memo(function FofNodeView({ id, data, selected }: NodeProps) {
  // One Tab stop per party: the canvas sets nodesFocusable={false}, so React
  // Flow's wrapper is no longer focusable and this labelled button is the only
  // stop. That also drops the wrapper's auto-pan-on-focus, so replicate it
  // here: a keyboard focus on an off-screen party pans it into view (same zoom).
  const { getInternalNode, getViewport, setCenter } = useReactFlow();
  const paneW = useStore((st) => st.width);
  const paneH = useStore((st) => st.height);
  const panIntoView = (el: HTMLElement) => {
    if (!el.matches(":focus-visible")) return;
    const n = getInternalNode(id);
    if (!n) return;
    const { x, y, zoom } = getViewport();
    const w = n.measured.width ?? 0;
    const h = n.measured.height ?? 0;
    const left = n.internals.positionAbsolute.x * zoom + x;
    const top = n.internals.positionAbsolute.y * zoom + y;
    const inside = left >= 0 && top >= 0 && left + w * zoom <= paneW && top + h * zoom <= paneH;
    if (!inside) {
      void setCenter(n.internals.positionAbsolute.x + w / 2, n.internals.positionAbsolute.y + h / 2, { zoom });
    }
  };
  const node = data as unknown as FoFNode;
  const detail = useStudio((s) => s.detail);
  const select = useStudio((s) => s.select);
  const style = TYPE_STYLES[node.type];
  // Ghosted: this party has legs in the full flow but none at the current detail
  // (e.g. the Interac switch in Simple, which shows only the money legs). Dimmed,
  // never removed — layout stays stable and the box is still tappable, but the
  // eye reads the money story. Set by applyGhosting in the layout. (Distinct from
  // emphasis "muted", an author-declared always-secondary party.)
  const ghosted = !!(data as { _ghosted?: boolean } | undefined)?._ghosted;
  // Off-lens: every leg of this party sits outside the active layers (a card
  // network's switch in the default Money view). Fades with its legs
  // (fadeOffLensNodes in the layout).
  const offLens = !ghosted && !!(data as { _offLens?: boolean } | undefined)?._offLens;
  // Per-element provenance, precomputed in FlowCanvas (no per-render DOM query).
  const provenance = (data as { _provenance?: ElementProvenance } | undefined)?._provenance;
  // "Where it sits" decorations (custody lens / walkthrough) — see CustodyDecor.
  const custody = (data ?? {}) as CustodyDecor;
  const role = partyRole(node);
  const cardRef = useRef<HTMLDivElement>(null);
  const notes = (data as { _notes?: number[] } | undefined)?._notes;
  const cutoff = (data as { _cutoff?: string } | undefined)?._cutoff;
  const cutoffInline = !!(data as { _cutoffInline?: boolean } | undefined)?._cutoffInline;
  const brand =
    node.subtype === "network" || node.subtype === "operator" ? brandBadge(node.label) : null;
  const compact = detail === "overview";
  // Phones draw the smaller card (the mockup's .sm card): the layout reads
  // the measured size, so the chain stays readable on a 390px screen.
  const small = useIsMobile() && !compact;
  const dims = DIMS[detail] ?? DIMS.standard;
  // One quiet type line: the role in reader words ("clearing house", not
  // "clearing-house"), small caps, muted.
  const typeLabel = roleCaption(node, role);
  // Secondary facts (rail brand, jurisdiction, provenance glyph) stay out of the
  // resting card and surface on hover, keyboard focus, or selection. The
  // provenance is always in the card's accessible name, so nothing is lost to
  // assistive tech; the editor shows it in full on selection.
  // Overlaid at the card's top-right (not in flow) so the hidden facts never
  // steal width from the type line or the name.
  const reveal = `pointer-events-none absolute right-2.5 top-2.5 flex items-center gap-1.5 bg-[var(--surface)] pl-1.5 transition-opacity duration-150 ${
    selected ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
  } [[data-exporting]_&]:hidden`;
  // Global networks carry no country; a foreign bank shows its own.
  const country = countryTag(node);
  const meta = (country || provenance) && (
    <span className={reveal}>
      {country && (
        <span className="text-[10px] font-semibold tracking-[0.04em] text-[var(--mute)]">{country}</span>
      )}
      {provenance && (
        <ProvenanceMarker provenance={provenance} size={11} withConfidence={detail === "full"} />
      )}
    </span>
  );
  const handle = "!h-1.5 !w-1.5 !min-h-0 !min-w-0 !border-0 !bg-[var(--line-2)] !opacity-0 group-hover:!opacity-100";

  return (
    <div
      ref={cardRef}
      role="button"
      tabIndex={0}
      aria-label={
        provenance
          ? `About ${node.label}. ${provenanceAria(provenance)}`
          : `About ${node.label}`
      }
      aria-pressed={selected}
      onFocus={(e) => panIntoView(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select({ kind: "node", id: node.id });
        }
      }}
      data-role={role}
      // Look v2 party card (.fof-card, globals.css): white card, 12px radius,
      // 1px hairline, a two-layer shadow and a 3px top edge in the role
      // colour (--rc, keyed off data-role).
      className={`fof-card group relative flex flex-col justify-center transition-colors ${
        compact || small ? "compact" : ""
      } ${
        selected ? `ring-[1.5px] ${style.selected}` : ""
      } ${node.emphasis === "muted" ? "opacity-60" : ""} ${
        ghosted || offLens ? "opacity-35" : ""
      } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50`}
      // Custody-lens dim, applied inline so it wins over the class-based
      // muted/ghosted opacities: non-treasury parties drop to faint context,
      // endpoints held at the 0.75 never-ghost floor (applyCustodyDim).
      style={{
        width: small ? DIMS.overview.w : dims.w,
        minHeight: small ? DIMS.overview.h : dims.h,
        ...(typeof custody._custodyDim === "number" ? { opacity: custody._custodyDim } : {}),
      }}
      title={
        ghosted
          ? "No money moves through here in this view. Switch Labels to Standard for the full flow."
          : offLens
            ? "No money moves through here: its legs are messages. Turn on Messages to see them."
            : typeof custody._custodyDim === "number"
            ? "Dimmed by the Where it sits lens: the highlighted accounts are where value rests between hops."
            : undefined
      }
    >
      {/* Walkthrough custody-held ring: draws in (~200ms) when a spotlit money
          leg deposits value here and hollows out when a later leg releases it.
          Driven purely by _custodyHeld (treasuryLegSchedule) — decoration only.
          The global prefers-reduced-motion rule collapses the transition, and
          the [data-exporting] variant snaps it for PNG capture. */}
      {typeof custody._custodyHeld === "boolean" && (
        <span
          aria-hidden
          className={`pointer-events-none absolute -inset-[4px] rounded-[9px] border-[1.5px] border-[var(--settle)] transition-opacity duration-200 motion-reduce:transition-none [[data-exporting]_&]:transition-none ${
            custody._custodyHeld ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
      <Handle type="target" position={Position.Left} className={handle} />

      {/* The role reads from the card itself: the top edge, the tinted
          icon tile and the spaced-caps role label all carry the role colour
          (settlement services cobalt, networks violet, the central bank a
          charcoal tile). */}
      <div className={`flex items-center ${compact || small ? "gap-2" : "gap-3"}`}>
        <RoleTile role={role} size={compact || small ? 30 : 40} />
        <div className="min-w-0 flex-1">
          <div
            className={`font-semibold tracking-[-0.005em] text-[var(--ink)] ${
              compact
                ? "text-[14px] leading-[1.2] [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden"
                : small
                  ? "text-[14.5px] leading-[1.2]"
                  : "text-[17px] leading-[1.2]"
            }`}
          >
            {node.label}
            {brand && (
              // A short wordmark in small caps, not initials: two capitals
              // read as a country code (the jurisdiction tag is plain text).
              <span
                title={`Rail brand: ${brand} (a wordmark, not the ${brand} logo)`}
                className="ml-1.5 inline-grid h-[16px] min-w-[18px] -translate-y-0.5 place-items-center rounded-[4px] border border-[var(--line-2)] px-1 align-middle font-[family-name:var(--num)] tabular-nums text-[9.5px] font-normal leading-none text-[var(--mute)]"
              >
                {brand}
              </span>
            )}
          </div>
          {!compact && (
            <div className={`fof-card-role truncate font-semibold uppercase ${small ? "mt-0.5 text-[9px] tracking-[0.12em]" : "mt-1 text-[10.5px] tracking-[0.14em]"}`}>
              {typeLabel}
            </div>
          )}
          {cutoff && cutoffInline && (
            // Layout v2: the Timing layer's cut-off flag inside the card, so no
            // leg (they enter and leave top and bottom) can run through it.
            <span
              data-cutoff
              className="pointer-events-none mt-1 inline-block whitespace-nowrap rounded-full border border-[var(--line-2)] bg-[var(--red-soft)] px-1.5 text-[9.5px] font-medium leading-[15px] text-[var(--red-text)]"
            >
              {cutoff}
            </span>
          )}
        </div>
        {meta}
      </div>
      {custody._holdsInline && !compact && <HoldsLine node={node} small={small} />}
      {!compact && detail === "full" && node.description && (
        <div className="mt-1.5 line-clamp-3 text-[11px] leading-snug text-[var(--mute)]">
          {node.description}
        </div>
      )}
      {!compact && detail === "full" && node.license && (
        <div className="mt-1 truncate text-[10px] text-[var(--mute)]">{node.license}</div>
      )}
      {!compact && detail === "full" && !!node.regulators?.length && (
        <div className="mt-0.5 truncate text-[10px] text-[var(--mute)]">
          {node.regulators.join(" · ")}
        </div>
      )}

      <Handle type="source" position={Position.Right} className={handle} />

      {selected && <SelectionToolbar target={{ kind: "node", id: node.id }} anchor={cardRef} />}

      {/* Timing layer: a small flag when a leg from this party has a cut-off. */}
      {cutoff && !cutoffInline && (
        <span
          data-cutoff
          className="pointer-events-none absolute left-2 top-full mt-1 whitespace-nowrap rounded-full border border-[var(--line-2)] bg-[var(--red-soft)] px-1.5 text-[9.5px] font-medium leading-[15px] text-[var(--red-text)]"
        >
          {cutoff}
        </span>
      )}

      {/* Numbered note pins (assumptions, simplifications) attached to this
          party. Never a banner over the canvas. */}
      {notes?.length ? (
        <span className="absolute -right-2 -top-2 flex gap-0.5 [[data-exporting]_&]:hidden">
          {notes.map((n) => (
            <NotePin key={n} n={n} className="relative" />
          ))}
        </span>
      ) : null}

      {/* "Where it sits" plate — custody lens only, stamped by FlowCanvas on
          treasury nodes and on any node with authored custody. */}
      {custody._custodyLens && (
        <CustodyPlate
          node={node}
          dwell={custody._dwell}
          detail={detail}
          holdsInline={!!custody._holdsInline && !compact && !!holdsLine(node)}
        />
      )}
    </div>
  );
});

export const LaneBandView = memo(function LaneBandView({ data }: NodeProps) {
  const band = data as unknown as { label: string; width: number; height: number; index: number };
  const hidden = { opacity: 0, pointerEvents: "none" as const, width: 1, height: 1 };
  return (
    <div
      className="pointer-events-none"
      style={{
        width: band.width,
        height: band.height,
        // Very faint alternation, no border: the bands only hint at rows
        // (columns in the timeline); the small-caps label does the naming.
        background: band.index % 2 === 0 ? "transparent" : "var(--lane)",
      }}
    >
      {/* Invisible handles: React Flow only marks a node "initialized" once
          handle bounds exist. Without these, every fitView in the app hangs
          forever (the internal nodesInitialized check never passes). */}
      <Handle type="target" position={Position.Left} style={hidden} isConnectable={false} />
      <Handle type="source" position={Position.Right} style={hidden} isConnectable={false} />
      <span className="absolute left-3 top-1/2 block w-[88px] -translate-y-1/2 text-[10.5px] font-semibold uppercase leading-tight tracking-[0.1em] text-[var(--mute)]">
        {band.label}
      </span>
    </div>
  );
});

/** A vertical TIME-BUCKET band for the timeline view: a column behind the nodes
    with its bucket heading anchored at the TOP (the axis reads left to right,
    Instant → Days). Vertical sibling of LaneBandView; same measured-node /
    hidden-handle contract so the auto-fit never hangs. Warm palette only. */
export const TimeBandView = memo(function TimeBandView({ data }: NodeProps) {
  const band = data as unknown as { label: string; width: number; height: number; index: number };
  const hidden = { opacity: 0, pointerEvents: "none" as const, width: 1, height: 1 };
  return (
    <div
      className="pointer-events-none"
      style={{
        width: band.width,
        height: band.height,
        // Very faint alternation, no border: the bands only hint at rows
        // (columns in the timeline); the small-caps label does the naming.
        background: band.index % 2 === 0 ? "transparent" : "var(--lane)",
      }}
    >
      {/* Invisible handles: React Flow only marks a node "initialized" once
          handle bounds exist. Without these every fitView in the app hangs. */}
      <Handle type="target" position={Position.Left} style={hidden} isConnectable={false} />
      <Handle type="source" position={Position.Right} style={hidden} isConnectable={false} />
      <span className="absolute left-0 top-2 block w-full text-center text-[10.5px] font-semibold uppercase leading-tight tracking-[0.1em] text-[var(--mute)]">
        {band.label}
      </span>
    </div>
  );
});
