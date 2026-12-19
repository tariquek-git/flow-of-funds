"use client";

import { useEffect, useMemo, useRef } from "react";
import { useStudio } from "@/lib/state/store";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { hasCustodyStory } from "@/lib/diagram/custody";
import { chipActive, MORE_CHIPS, PRIMARY_CHIPS, type ChipKey } from "@/lib/state/layerChips";
import { PARTY_ROLES, partyRole, type PartyRole } from "@/lib/diagram/roles";
import { LayerSwatch } from "./WorkspaceToolbar";
import { RoleTile } from "./RoleTile";

/** Plain words for how each layer is drawn, beside its swatch. */
const LINE_WORDS: Partial<Record<ChipKey, string>> = {
  money: "solid",
  message: "grey dashed",
  settlement: "cobalt",
  exception: "red dashed",
};

/**
 * The Key. Desktop (the Key popover, opened from the ⋯ menu, KeyPopover):
 * the Layers key only, each row mirroring a layer segment (click shows one,
 * shift-click adds). The parties are keyed by the small PARTIES strip at the
 * canvas's bottom-left (PartiesKey, shown while the Key is open), so the
 * popover does not repeat them.
 * Phones have no room for that strip, so the bottom sheet (`sheet`) keeps
 * both tabs: Layers and the Party key.
 */
export function Legend({ sheet = false }: { sheet?: boolean }) {
  const flow = useStudio((s) => s.flow);
  const layers = useStudio((s) => s.layers);
  const timing = useStudio((s) => s.timing);
  const legend = useCanvasPrefs((s) => s.legend);
  const setLegend = useCanvasPrefs((s) => s.setLegend);
  const custody = hasCustodyStory(flow);
  const inFlow = useMemo(() => new Set<PartyRole>(flow?.nodes.map((n) => partyRole(n)) ?? []), [flow]);
  if (!flow) return null;

  const rows = [
    ...PRIMARY_CHIPS.filter((c) => c.key !== "all"),
    ...MORE_CHIPS.filter((c) => c.key !== "custody" || custody),
  ];
  const state = { layers, timing };
  const tab = (key: "layers" | "parties", text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={legend.tab === key}
      aria-controls={`fof-key-${key}`}
      onClick={() => setLegend({ tab: key })}
    >
      {text}
    </button>
  );
  const activeTab = sheet ? legend.tab : "layers";
  const roles = [...PARTY_ROLES].sort((a, b) => Number(inFlow.has(b.role)) - Number(inFlow.has(a.role)));
  const firstOther = roles.findIndex((r) => !inFlow.has(r.role));

  return (
    <div className={sheet ? "fs-pop-sheet w-full text-[var(--ink)]" : ""}>
      {sheet ? (
        <div className="fs-pop-h">
          <div role="tablist" aria-label="Key" className="fs-seg">
            {tab("layers", "Layers")}
            {tab("parties", "Party key")}
          </div>
        </div>
      ) : (
        <p className="fs-pop-title">Lines</p>
      )}
      {activeTab === "layers" ? (
        <div role="tabpanel" id="fof-key-layers" aria-label="Layers">
          <ul>
            {rows.map((row) => {
              const pressed = chipActive(state, row.key as ChipKey);
              const on = pressed || (layers.includes("all") && row.key !== "timing");
              const words = LINE_WORDS[row.key as ChipKey];
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    aria-pressed={pressed}
                    title={row.description}
                    onClick={(e) => useStudio.getState().chipClick(row.key as ChipKey, e.shiftKey)}
                    className={on ? "" : "off"}
                  >
                    <span className={`lk ${on ? "" : "opacity-50"}`}>
                      <LayerSwatch layer={row.key as ChipKey} />
                    </span>
                    {row.label}
                    {words && <span className="aside">{words}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="foot">
            Click to show one. Shift-click to add.
          </p>
        </div>
      ) : (
        <div role="tabpanel" id="fof-key-parties" aria-label="Party key">
          <ul>
            {roles.map((r, i) => (
              <li key={r.role}>
                {(i === 0 || i === firstOther) && (
                  <p className="sub">{i === 0 && inFlow.has(r.role) ? "In this diagram" : "Other roles"}</p>
                )}
                <div className="row py-1" data-role-key={r.role}>
                  <span className="lk">
                    <RoleTile role={r.role} size={24} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] leading-tight text-[var(--ink)]">{r.label}</span>
                    <span className="block truncate text-[11px] leading-tight text-[var(--mute)]">{r.examples}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="foot">A dashed border means the party routes messages, not money.</p>
        </div>
      )}
    </div>
  );
}

/** Desktop Key popover, anchored under the canvas toolbar. Closes on an
    outside press or Escape (focus back to the Key button). */
export function KeyPopover() {
  const open = useCanvasPrefs((s) => s.legend.open);
  const flow = useStudio((s) => s.flow);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => useCanvasPrefs.getState().setLegend({ open: false });
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || document.getElementById("fof-key-button")?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      document.getElementById("fof-key-button")?.focus();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  if (!open || !flow) return null;
  return (
    <div ref={ref} id="fof-key" role="dialog" aria-label="Key" className="fs-pop" data-fof-chrome>
      <Legend />
    </div>
  );
}

/** Short role names for the PARTIES strip (mockup wording). */
const ROLE_SHORT: Record<PartyRole, string> = {
  person: "Person",
  merchant: "Merchant",
  bank: "Bank",
  "central-bank": "Central bank",
  network: "Network",
  processor: "Processor",
  wallet: "Wallet / fintech",
  settlement: "Settlement",
  regulator: "Regulator",
  correspondent: "Correspondent",
};

/**
 * The PARTIES colour key (look v2): a small floating strip at the canvas's
 * bottom-left naming the roles in this diagram, each with its colour swatch.
 * Shown with the Key (CanvasToolbar). It is the only party key on desktop; phones use the Key sheet instead.
 * Never captured in the PNG export (the exhibit carries its own legend).
 */
export function PartiesKey() {
  const flow = useStudio((s) => s.flow);
  const roles = useMemo(() => {
    if (!flow) return [];
    const seen = new Set<PartyRole>(flow.nodes.map((n) => partyRole(n)));
    return PARTY_ROLES.filter((r) => seen.has(r.role)).map((r) => r.role);
  }, [flow]);
  if (!roles.length) return null;
  return (
    <div className="fs-float fs-parties" data-fof-chrome aria-label="Parties" role="group">
      <span className="lh" aria-hidden>
        PARTIES
      </span>
      {roles.map((r) => (
        <span key={r} className="li" data-role={r}>
          <span aria-hidden className="dt" />
          {ROLE_SHORT[r]}
        </span>
      ))}
    </div>
  );
}
