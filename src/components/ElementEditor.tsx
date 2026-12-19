"use client";

import { useEffect, useState } from "react";
import { Trash2, X } from "lucide-react";
import { track } from "@/lib/analytics";
import { KNOWN_RAILS, MESSAGE_STANDARDS, suggestTimings, TIMING_OPTIONS } from "@/lib/kb/rails";
import { countryName } from "@/lib/schema/countries";
import { CURRENCY_OPTIONS, CustodyKindSchema, EdgeLayerSchema, EdgeTypeSchema, JurisdictionSchema, MoneyKindSchema, type FoFEdge, type FoFNode } from "@/lib/schema/flow";
import { elementProvenance } from "@/lib/export/exhibit";
import { useStudio } from "@/lib/state/store";
import { useIsMobile } from "@/lib/state/useIsMobile";
import { MobileSheet } from "./MobileSheet";
import { ProvenanceMarker, provenanceAria } from "./ProvenanceMarker";
import { edgeLayers } from "@/lib/diagram/layout";
import { GlossaryChips } from "./GlossaryChips";
import { ELEMENT_EDITOR_ID } from "./useStepsPanel";
import { ElementExplainer } from "./ElementExplainer";

/**
 * Direct-manipulation editor: click any node or edge and change every field
 * inline. Each commit goes through the same op vocabulary the agent uses
 * (update_node / update_edge), so undo works and the schema stays the law.
 */

const NODE_TYPES = ["endpoint", "institution", "intermediary", "treasury"] as const;
const DIRECTIONS = ["unidirectional", "bidirectional"] as const;

/** Normalize then compare before committing — no-op blurs must not touch
    the undo history. */
function changed(raw: string, current: string | undefined): { next?: string; dirty: boolean } {
  const v = raw.trim();
  const next = v === "" ? undefined : v;
  return { next, dirty: (next ?? "") !== (current ?? "") };
}
const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === "Enter") e.currentTarget.blur();
};

const fieldCls =
  // text-[16px] on mobile is load-bearing for safety, not just ergonomics: a
  // sub-16px input triggers iOS Safari auto-zoom on focus, which re-fires the
  // viewport resize → canvas refit loop. Desktop keeps the compact 12px.
  "w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--ink)] focus:border-[var(--focus)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)]/20 max-md:py-1.5 max-md:text-[16px]";
const labelCls = "mb-0.5 block text-[10px] font-bold uppercase tracking-wide text-[var(--mute)]";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      {children}
    </label>
  );
}

export function ElementEditor() {
  const flow = useStudio((s) => s.flow);
  const selected = useStudio((s) => s.selected);
  const busy = useStudio((s) => s.busy);
  const select = useStudio((s) => s.select);
  const isMobile = useIsMobile();
  const mode = useStudio((s) => s.inspectMode);
  if (!flow || !selected) return null;
  const node = selected.kind === "node" ? flow.nodes.find((n) => n.id === selected.id) : null;
  const edge = selected.kind === "edge" ? flow.edges.find((e) => e.id === selected.id) : null;
  if (!node && !edge) return null;
  // First click explains; editing sits behind the explainer's "Edit" button
  // (beta 2026-09-24). Adding a party or connection opens straight into edit.
  const explaining = mode === "explain";
  const what = node ? "party" : "step";
  const regionLabel = explaining ? `About this ${what}` : `Edit ${what}`;
  const body = explaining ? (
    <ElementExplainer key={`${selected.kind}:${selected.id}`} node={node} edge={edge} asSheet={isMobile} />
  ) : (
    <>
      <fieldset disabled={busy} className="contents">
      {node && <NodeEditor key={node.id} node={node} />}
      {edge && <EdgeEditor key={edge.id} edge={edge} />}
      </fieldset>
    </>
  );
  // Mobile keeps the bottom sheet. Desktop docks the same editor on the chosen
  // side, without remounting its fields when the side changes.
  if (isMobile) {
    return (
      <MobileSheet
        open
        onClose={() => select(null)}
        label={regionLabel}
        maxVh={62}
      >
        {body}
      </MobileSheet>
    );
  }
  return (
    // a11y: a named region the Steps panel can move focus into. Escape closes
    // it even from inside a text field; blurring first commits the pending
    // edit (fields save on blur) before the editor unmounts.
    <div
      id={ELEMENT_EDITOR_ID}
      role="region"
      aria-label={regionLabel}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        select(null);
      }}
      // The inspector: a right-hand panel the full height of the canvas area.
      // It overlays the canvas (the canvas pans the selection into the visible
      // part instead of refitting), and closes on Esc or deselect.
      data-fof-chrome
      className="absolute bottom-0 right-0 top-0 z-[35] flex w-[340px] max-w-[calc(100vw-2rem)] flex-col border-l border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-md)]">
      {body}
    </div>
  );
}

/** Keep the editable payment details in reach, with supporting evidence nearby. */
function EditorShell({
  heading,
  kind,
  intro,
  children,
}: {
  heading: string;
  kind: "node" | "edge";
  intro?: React.ReactNode;
  children: React.ReactNode;
}) {
  const select = useStudio((s) => s.select);
  const removeSelected = useStudio((s) => s.removeSelected);
  const send = useStudio((s) => s.send);
  const busy = useStudio((s) => s.busy);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showEvidence, setShowEvidence] = useState(false);

  return (
    <>
      <header className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2">
        <div className="min-w-0">
          <span className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wide text-[var(--mute)]">
            Edit {kind === "node" ? "party" : "step"}
            <button
              type="button"
              onClick={() => useStudio.getState().setInspectMode("explain")}
              className="rounded px-1 text-[10px] font-semibold normal-case tracking-normal text-[var(--red-text)] underline-offset-2 hover:underline"
            >
              Back to explanation
            </button>
          </span>
          <span className="block truncate text-[12.5px] font-semibold leading-tight text-[var(--ink)]">
            {heading}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => select(null)}
            aria-label="Close editor"
            title="Close editor (Esc)"
            className="-mr-1 mt-0.5 shrink-0 rounded-md p-1 text-faint transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
          >
            <X size={13} />
          </button>
        </div>
      </header>
      <div className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3">
        <p className="text-[10px] text-[var(--mute)]">Changes save when you choose a value or leave a text field.</p>
        <div className="space-y-2.5">{children}</div>
        <div className="rounded-md border border-[var(--line)]">
          <button
            type="button"
            aria-expanded={showEvidence}
            onClick={() => setShowEvidence((v) => !v)}
            className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] font-semibold text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
          >
            Evidence and terms
            <span aria-hidden>{showEvidence ? "▴" : "▾"}</span>
          </button>
          {showEvidence && (
            <div className="space-y-2.5 border-t border-[var(--line)] px-2.5 py-2.5">
              {intro}
            </div>
          )}
        </div>
        <button
          onClick={() => send(`Explain the ${kind} "${heading}" in this flow.`, "explain")}
          disabled={busy}
          className="w-full rounded-md bg-[var(--go-bg)] px-2 py-1.5 text-[11px] font-semibold text-[var(--go-text)] hover:opacity-90 disabled:opacity-40"
        >
          Explain with AI
        </button>
        <div className="flex justify-end border-t border-[var(--line)] pt-2">
          <button
            disabled={busy}
            onClick={() => {
              if (confirmDelete) removeSelected();
              else {
                setConfirmDelete(true);
                setTimeout(() => setConfirmDelete(false), 2500);
              }
            }}
            className={`flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-semibold disabled:opacity-40 ${
              confirmDelete ? "border-[var(--red)] bg-[var(--red)] text-white" : "border-[var(--line)] text-[var(--red-text)] hover:bg-[var(--red)]/10"
            }`}
          >
            <Trash2 size={12} />
            {confirmDelete ? "Confirm" : "Delete"}
          </button>
        </div>
      </div>
    </>
  );
}

/** URL inside a source string, if any — so a cited footnote that mentions a link
    can be linkified the way the Sources tab does. (Most footnotes name a domain
    in parentheses rather than a full URL; this catches the explicit ones.) */
function firstUrl(text: string): string | undefined {
  return text.match(/https?:\/\/[^\s)]+/)?.[0];
}

/**
 * Provenance ROW — the tap-to-trust payoff, at the top of the node/edge editor.
 * Three honest tiers, in trust order, each in the brand's warm, easy-going voice:
 *   verified    → neutral. A seed fact (optionally with a cited source).
 *   kb-grounded → neutral. An AI leg whose RAIL is documented in our knowledge
 *                 base. HONEST: the rail is sound, the AI drew this leg, so the
 *                 details still want a look. NOT an audited "Verified" stamp.
 *   inferred    → amber caution. Beyond the knowledge base, so verify.
 * The confidence marker shows when known; the source links out (verified: the
 * footnote; kb-grounded: the KB doc's source). Neutral for curated and
 * KB-grounded, amber only for AI-inferred; no em dashes.
 */
function ProvenanceRow({ kind, id }: { kind: "node" | "edge"; id: string }) {
  const flow = useStudio((s) => s.flow);
  const prov = flow ? elementProvenance(flow, { kind, id }) : null;
  // The funnel's trust moment: this row appearing IS "provenance opened" — it
  // renders whenever an element is selected. Fired per element (kind+id), with
  // the trust tier so /admin can see WHICH provenance people actually inspect.
  const tier = prov?.kind;
  useEffect(() => {
    if (tier) track("provenance_opened", { kind, tier, surface: "editor" });
  }, [kind, id, tier]);
  if (!flow || !prov) return null;
  const verified = prov.kind === "verified";
  const grounded = prov.kind === "kb-grounded";
  const sourceText = prov.source?.text;
  // Short, easygoing name for inline prose (kb-grounded); the full title still
  // rides on the link/tooltip. Falls back to the full text when no label exists.
  const shortLabel = prov.source?.label ?? sourceText;
  const url = prov.source?.url ?? (sourceText ? firstUrl(sourceText) : undefined);

  // Honest headline per tier. For kb-grounded the RAIL is the grounded thing, not
  // the AI's leg — so the headline says so without sounding like a vouch.
  const headline = prov.userEdited ? "Changed by you" : verified
    ? sourceText
      ? "From a curated example · source linked"
      : "From a curated example"
    : grounded
      ? "Drawn by AI on a payment system we have notes on"
      : "Drawn by AI, check details";

  // Warm, honest body copy. kb-grounded must make clear the AI wrote THIS leg;
  // inferred owns up that it went beyond what we have on file. (When grounded
  // has a doc, the body is rendered inline below so the short label can link.)
  const body = prov.userEdited ? "Your edit. We keep it." : grounded
    ? shortLabel
      ? undefined
      : "We have notes on this payment system. Check this connection against your own setup."
    : !verified
      ? "We don't have a source for this part. Check it against your own setup."
      : "This part comes from one of our curated examples. Real programs vary.";

  return (
    <div
      className={`rounded-md border px-2 py-1.5 ${
        // Calm provenance: curated and KB-grounded are neutral; amber is kept
        // for the one tier that needs a second look (AI-inferred, no source).
        verified || grounded
          ? "border-[var(--line)] bg-[var(--surface-2)]"
          : "border-[var(--warn-line)] bg-[var(--warn-bg)]/80"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <ProvenanceMarker provenance={prov} size={13} className="shrink-0" />
        <span
          className={`text-[11px] font-semibold leading-tight ${
            verified || grounded ? "text-[var(--ink-2)]" : "text-[var(--warn-text)]"
          }`}
        >
          {headline}
        </span>
        {prov.confidence && (
          <span
            className={`ml-auto rounded-sm px-1 py-px text-[9px] font-bold uppercase tracking-wide ${
              verified || grounded
                ? "bg-[var(--line)] text-[var(--ink-2)]"
                : "bg-[var(--warn-bg)] text-[var(--warn-text)]"
            }`}
          >
            {prov.confidence}
          </span>
        )}
      </div>
      {/* Verified-with-citation keeps the footnote as plain text and links only a
          short "source" anchor; kb-grounded weaves the short rail label into the
          body sentence and links it (full title on the tooltip); inferred is a
          plain caution. */}
      {verified && sourceText ? (
        <p className="mt-1 text-[10.5px] leading-snug text-[var(--mute)]">
          {sourceText}
          {url ? (
            <>
              {" "}
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
              >
                source
              </a>
            </>
          ) : null}
        </p>
      ) : grounded && shortLabel && !prov.userEdited ? (
        <p className="mt-1 text-[10.5px] leading-snug text-[var(--mute)]">
          Built on our{" "}
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              title={sourceText}
              className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
            >
              {shortLabel}
            </a>
          ) : (
            <span title={sourceText !== shortLabel ? sourceText : undefined}>{shortLabel}</span>
          )}{" "}
          notes. Check this connection against your own setup.
        </p>
      ) : body ? (
        <p className="mt-1 text-[10.5px] leading-snug text-[var(--mute)]">{body}</p>
      ) : null}
      <span className="sr-only">{provenanceAria(prov)}</span>
    </div>
  );
}

function NodeEditor({ node }: { node: FoFNode }) {
  const editNode = useStudio((s) => s.editNode);
  const connectParties = useStudio((s) => s.connectParties);
  const flow = useStudio((s) => s.flow);
  const destinations = flow?.nodes.filter((n) => n.id !== node.id) ?? [];
  const [destination, setDestination] = useState("");
  const annotations =
    flow?.annotations?.filter((a) => a.targetType === "node" && a.targetId === node.id) ?? [];
  const commit = (patch: Record<string, unknown>) => editNode(node.id, patch);
  const editCustody = (key: keyof NonNullable<FoFNode["custody"]>, value: string | undefined) => {
    const next = { ...node.custody, [key]: value };
    commit({ custody: Object.values(next).some((v) => v !== undefined) ? next : undefined });
  };

  return (
    <EditorShell
      heading={node.label}
      kind="node"
      intro={
        <>
          <ProvenanceRow kind="node" id={node.id} />
          <GlossaryChips element={node} />
          {annotations.map((a) => (
            <p
              key={a.id}
              className={`rounded-md px-2 py-1.5 text-[11px] leading-snug ${
                a.type === "warning" ? "bg-[var(--warn-bg)] text-[var(--warn-text)]" : "bg-[var(--surface-2)] text-[var(--ink)]"
              }`}
            >
              {a.text}
            </p>
          ))}
        </>
      }
    >
      <Field label="Party name">
        <input
          className={fieldCls}
          defaultValue={node.label}
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const c = changed(e.target.value, node.label);
            if (c.dirty && c.next) commit({ label: c.next });
          }}
        />
      </Field>
      {destinations.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-[var(--line)] p-2">
          <span className={labelCls}>Add a connection from this party</span>
          <div className="flex gap-2">
            <select aria-label="Destination party" className={fieldCls} value={destination} onChange={(e) => setDestination(e.target.value)}>
              <option value="">Choose destination</option>
              {destinations.map((party) => <option key={party.id} value={party.id}>{party.label}</option>)}
            </select>
            <button type="button" disabled={!destination} onClick={() => connectParties(node.id, destination)} className="shrink-0 rounded-md bg-[var(--go-bg)] px-2 text-[11px] font-semibold text-[var(--go-text)] disabled:opacity-40">Add connection</button>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Party type">
          <select
            className={fieldCls}
            defaultValue={node.type}
            onChange={(e) => commit({ type: e.target.value })}
          >
            {NODE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Jurisdiction">
          <select
            className={fieldCls}
            defaultValue={node.jurisdiction ?? ""}
            onChange={(e) => commit({ jurisdiction: e.target.value || undefined })}
          >
            <option value="">Not specified</option>
            {JurisdictionSchema.options.map((code) => <option key={code} value={code}>{countryName(code) === code ? code : `${code} · ${countryName(code)}`}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Subtype (e.g. network, operator)">
        <input
          className={fieldCls}
          defaultValue={node.subtype ?? ""}
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const c = changed(e.target.value, node.subtype);
            if (c.dirty) commit({ subtype: c.next });
          }}
        />
      </Field>
      <Field label="Description">
        <textarea
          className={`${fieldCls} resize-none`}
          rows={3}
          defaultValue={node.description ?? ""}
          onBlur={(e) => {
            const c = changed(e.target.value, node.description);
            if (c.dirty) commit({ description: c.next });
          }}
        />
      </Field>
      <Field label="Regulators (comma-separated)">
        <input
          className={fieldCls}
          defaultValue={node.regulators?.join(", ") ?? ""}
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const list = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
            if (list.join("|") === (node.regulators ?? []).join("|")) return;
            commit({ regulators: list.length ? list : undefined });
          }}
        />
      </Field>
      <Field label="License / role of record">
        <input
          className={fieldCls}
          defaultValue={node.license ?? ""}
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const c = changed(e.target.value, node.license);
            if (c.dirty) commit({ license: c.next });
          }}
        />
      </Field>
      {flow?.swimlanes?.length ? (
        <Field label="Group on canvas">
          <select className={fieldCls} value={node.swimlaneId ?? ""} onChange={(e) => commit({ swimlaneId: e.target.value || undefined })}>
            <option value="">No group</option>
            {flow.swimlanes.map((lane) => <option key={lane.id} value={lane.id}>{lane.label}</option>)}
            {node.swimlaneId && !flow.swimlanes.some((lane) => lane.id === node.swimlaneId) && <option value={node.swimlaneId}>{node.swimlaneId}</option>}
          </select>
        </Field>
      ) : null}
      <details className="rounded-lg border border-[var(--line)]">
        <summary className="cursor-pointer px-2 py-1.5 text-[11px] font-semibold text-[var(--mute)]">Where value rests, if applicable</summary>
        <fieldset className="space-y-2 border-t border-[var(--line)] p-2">
        <p className="text-[10px] text-[var(--mute)]">Enter only what is known for this payment arrangement.</p>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Custody arrangement">
            <select className={fieldCls} value={node.custody?.kind ?? ""} onChange={(e) => editCustody("kind", e.target.value || undefined)}>
              <option value="">Not specified</option>
              {CustodyKindSchema.options.map((kind) => <option key={kind} value={kind}>{kind.replaceAll("-", " ")}</option>)}
            </select>
          </Field>
          <Field label="Type of value">
            <select className={fieldCls} value={node.custody?.moneyKind ?? ""} onChange={(e) => editCustody("moneyKind", e.target.value || undefined)}>
              <option value="">Not specified</option>
              {MoneyKindSchema.options.map((kind) => <option key={kind} value={kind}>{kind.replaceAll("-", " ")}</option>)}
            </select>
          </Field>
        </div>
        {([
          ["holder", "Legal holder"],
          ["beneficiary", "Beneficial owner"],
          ["atRisk", "Who bears loss before finality"],
          ["finality", "When value is final"],
          ["protection", "Applicable protection, if verified"],
        ] as const).map(([key, label]) => (
          <Field key={key} label={label}>
            <input className={fieldCls} defaultValue={node.custody?.[key] ?? ""} onKeyDown={blurOnEnter} onBlur={(e) => {
              const c = changed(e.target.value, node.custody?.[key]);
              if (c.dirty) editCustody(key, c.next);
            }} />
          </Field>
        ))}
        </fieldset>
      </details>
    </EditorShell>
  );
}

/**
 * Settlement timing as a dropdown that knows payments logic: typical options
 * for this leg first (an authorization is a real-time message; ACH settles
 * T+1/T+2; wires are same-day RTGS — see kb/rails.ts), the full taxonomy
 * below, and a Custom… escape hatch since the schema keeps timing free-form.
 */
function TimingField({
  edge,
  commit,
}: {
  edge: FoFEdge;
  commit: (patch: Record<string, unknown>) => void;
}) {
  const [custom, setCustom] = useState(false);
  const suggested = suggestTimings(edge.rail, edge.type);
  const rest = TIMING_OPTIONS.filter((t) => !suggested.includes(t));
  const isCustomValue = !!edge.timing && !TIMING_OPTIONS.includes(edge.timing);

  if (custom) {
    return (
      <Field label="Settlement timing">
        <input
          className={fieldCls}
          autoFocus
          defaultValue={edge.timing ?? ""}
          placeholder="e.g. T+1 net of interchange"
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const c = changed(e.target.value, edge.timing);
            if (c.dirty) commit({ timing: c.next });
            setCustom(false);
          }}
        />
      </Field>
    );
  }
  return (
    <Field label="Settlement timing">
      <select
        className={fieldCls}
        value={edge.timing ?? ""}
        onChange={(e) => {
          if (e.target.value === "__custom") {
            setCustom(true);
            return;
          }
          commit({ timing: e.target.value || undefined });
        }}
      >
        <option value="">·</option>
        {isCustomValue && <option value={edge.timing}>{edge.timing}</option>}
        {suggested.length > 0 && (
          <optgroup label={`Typical · ${edge.type} on ${edge.rail}`}>
            {suggested.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label={suggested.length ? "All timings" : "Timings"}>
          {rest.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </optgroup>
        <option value="__custom">Custom…</option>
      </select>
    </Field>
  );
}

function EdgeEditor({ edge }: { edge: FoFEdge }) {
  const editEdge = useStudio((s) => s.editEdge);
  const detail = useStudio((s) => s.detail);
  const flow = useStudio((s) => s.flow);
  const annotations =
    flow?.annotations?.filter((a) => a.targetType === "edge" && a.targetId === edge.id) ?? [];
  const commit = (patch: Record<string, unknown>) => editEdge(edge.id, patch);

  return (
    <EditorShell
      heading={edge.label ?? edge.type}
      kind="edge"
      intro={
        <>
          <ProvenanceRow kind="edge" id={edge.id} />
          <GlossaryChips element={edge} />
          {annotations.map((a) => (
            <p
              key={a.id}
              className={`rounded-md px-2 py-1.5 text-[11px] leading-snug ${
                a.type === "warning" ? "bg-[var(--warn-bg)] text-[var(--warn-text)]" : "bg-[var(--surface-2)] text-[var(--ink)]"
              }`}
            >
              {a.text}
            </p>
          ))}
        </>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="From party"><select className={fieldCls} value={edge.source} onChange={(e) => commit({ source: e.target.value })}>{flow?.nodes.filter((n) => n.id !== edge.target).map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select></Field>
        <Field label="To party"><select className={fieldCls} value={edge.target} onChange={(e) => commit({ target: e.target.value })}>{flow?.nodes.filter((n) => n.id !== edge.source).map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select></Field>
      </div>
      <fieldset className="rounded-lg border border-[var(--line)] p-2">
        <legend className={labelCls}>Payment layers</legend>
        {EdgeLayerSchema.options.map((layer) => <label key={layer} className="flex items-center gap-2 py-1 text-xs"><input type="checkbox" disabled={layer === "settlement" && edge.type === "settlement"} checked={edgeLayers(edge).includes(layer)} onChange={(e) => { const current = edgeLayers(edge); const next = e.target.checked ? [...current, layer] : current.filter((l) => l !== layer); if (next.length) commit({ layers: next }); }} />{layer === "money" ? "Money movement" : layer === "message" ? "Messages & instructions" : layer === "ledger" ? "Ledger entries" : layer === "settlement" ? "Settlement" : "Exceptions & returns"}</label>)}
        <p className="mt-1 text-[10px] text-[var(--mute)]">Choose at least one. A connection can belong to several layers.</p>
      </fieldset>
      <Field label="Connection name">
        <input
          className={fieldCls}
          defaultValue={edge.label ?? ""}
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const c = changed(e.target.value, edge.label);
            if (c.dirty) commit({ label: c.next });
          }}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Payment step">
          <select
            className={fieldCls}
            defaultValue={edge.type}
            onChange={(e) => commit({ type: e.target.value })}
          >
            {EdgeTypeSchema.options.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Currency">
          <select
            className={fieldCls}
            defaultValue={edge.currency}
            onChange={(e) => commit({ currency: e.target.value })}
          >
            {[...(CURRENCY_OPTIONS as readonly string[]), ...(edge.currency && !(CURRENCY_OPTIONS as readonly string[]).includes(edge.currency) ? [edge.currency] : [])].map((currency) => <option key={currency} value={currency}>{currency}</option>)}
          </select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Rail">
          <input
            className={fieldCls}
            list="fof-rails"
            defaultValue={edge.rail}
            onKeyDown={blurOnEnter}
            onBlur={(e) => {
              const c = changed(e.target.value, edge.rail);
              if (c.dirty && c.next) commit({ rail: c.next });
            }}
          />
          <datalist id="fof-rails">
            {KNOWN_RAILS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </Field>
        {/* Reordering is a Detailed/Expert operation: Simple's strip numbers
            steps by money-path position, which need not match the temporal
            ordinal this field edits — showing both side by side just contradicts
            the card the user clicked. */}
        {detail !== "overview" && (
          <Field label="Sequence #">
            <input
              className={fieldCls}
              type="number"
              min={0}
              defaultValue={edge.ordinal ?? ""}
              onKeyDown={blurOnEnter}
              onBlur={(e) => {
                const v = e.target.value === "" ? undefined : Number(e.target.value);
                if (v !== edge.ordinal) commit({ ordinal: v });
              }}
            />
          </Field>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount (optional)"><input className={fieldCls} type="number" step="any" min="0" defaultValue={edge.amount?.value ?? ""} onBlur={(e) => { const value = e.target.value === "" ? undefined : Number(e.target.value); if (value !== undefined && (!Number.isFinite(value) || value < 0)) return; if (value !== edge.amount?.value) commit({ amount: value === undefined ? undefined : { value, unit: edge.amount?.unit ?? "fixed" } }); }} /></Field>
        <Field label="Amount unit"><select className={fieldCls} value={edge.amount?.unit ?? "fixed"} disabled={!edge.amount} onChange={(e) => { if (edge.amount) commit({ amount: { ...edge.amount, unit: e.target.value } }); }}><option value="fixed">Fixed</option><option value="percent">Percent</option><option value="variable">Variable</option></select></Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Fee amount, if known">
          <input className={fieldCls} type="number" step="any" min="0" defaultValue={edge.fee?.value ?? ""} onBlur={(e) => {
            const raw = e.target.value.trim();
            const value = raw === "" ? undefined : Number(raw);
            if (value !== undefined && (!Number.isFinite(value) || value < 0)) return;
            if (value !== edge.fee?.value) commit({ fee: value === undefined ? undefined : { value, type: edge.fee?.type ?? "Not specified" } });
          }} />
        </Field>
        <Field label="Fee type or basis">
          <input className={fieldCls} disabled={!edge.fee} defaultValue={edge.fee?.type ?? ""} onKeyDown={blurOnEnter} onBlur={(e) => {
            const c = changed(e.target.value, edge.fee?.type);
            if (c.dirty && edge.fee) commit({ fee: { ...edge.fee, type: c.next ?? "Not specified" } });
          }} />
        </Field>
      </div>
      <TimingField edge={edge} commit={commit} />
      <Field label="Message standard">
        <input
          className={fieldCls}
          list="fof-standards"
          defaultValue={edge.messageStandard ?? ""}
          placeholder="ISO 20022 pacs.008, Nacha WEB…"
          onKeyDown={blurOnEnter}
          onBlur={(e) => {
            const c = changed(e.target.value, edge.messageStandard);
            if (c.dirty) commit({ messageStandard: c.next });
          }}
        />
        <datalist id="fof-standards">
          {MESSAGE_STANDARDS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </Field>
      <Field label="Direction">
        <select
          className={fieldCls}
          defaultValue={edge.direction}
          onChange={(e) => commit({ direction: e.target.value })}
        >
          {DIRECTIONS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Description">
        <textarea
          className={`${fieldCls} resize-none`}
          rows={2}
          defaultValue={edge.description ?? ""}
          onBlur={(e) => {
            const c = changed(e.target.value, edge.description);
            if (c.dirty) commit({ description: c.next });
          }}
        />
      </Field>
    </EditorShell>
  );
}
