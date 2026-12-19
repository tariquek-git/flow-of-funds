"use client";

import { TrustReceipt } from "./TrustReceipt";

import { useRef, useState } from "react";
import { EDGE_LEGEND } from "@/lib/diagram/layout";
import { EDGE_GLYPH } from "./edgeGlyph";
import { exportExhibitPdf, exportExhibitPng } from "@/lib/export/exhibit";
import { toMermaid } from "@/lib/export/mermaid";
import { CopyLinkMenuItem, EmailLinkMenuItem } from "./ShareMenu";
import { ALL_SOURCES } from "@/lib/kb/knowledge";
import { validateFlow } from "@/lib/schema/validate";
import { track } from "@/lib/analytics";
import { useStudio } from "@/lib/state/store";
import { CONTACT_EMAIL } from "@/lib/site";

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/**
 * The popover surfaces opened from WorkspaceToolbar: Save & share, the template
 * library, and Help (guide / methodology / sources / legend). The toolbar owns
 * every button; this component only renders whichever popover is open.
 */
export function ControlCluster() {
  const flow = useStudio((s) => s.flow);
  const busy = useStudio((s) => s.busy);
  const debug = useStudio((s) => s.debug);
  const detail = useStudio((s) => s.detail);
  const popover = useStudio((s) => s.popover);
  const setPopover = useStudio((s) => s.setPopover);
  const loadFlow = useStudio((s) => s.loadFlow);
  const saveMyFlow = useStudio((s) => s.saveMyFlow);
  const savedFlash = useStudio((s) => s.savedFlash);
  const flashExportToast = useStudio((s) => s.flashExportToast);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [exporting, setExporting] = useState(false);
  const [infoTab, setInfoTab] = useState<"guide" | "methodology" | "sources" | "legend">("guide");
  const fileRef = useRef<HTMLInputElement>(null);

  const downloadJson = () => {
    if (!flow) return;
    track("export_json");
    let json: string;
    try {
      json = JSON.stringify(flow, null, 2);
    } catch {
      // Pathologically deep metadata can pass validation yet blow the
      // serializer's stack — fail loudly instead of dying silently.
      alert("This flow couldn't be serialized: its structure is too deep to export as JSON.");
      return;
    }
    const blob = new Blob([json], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug(flow.metadata.title) || flow.id}.fof.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const openJson = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text());
      // Reject structures too deep to ever re-serialize (or to survive the
      // structuredClone in send) before they pass validation and lock the UI.
      try {
        JSON.stringify(parsed);
      } catch {
        alert("File structure too deep");
        return;
      }
      const result = validateFlow(parsed);
      if (result.ok) {
        // Imported JSON can carry any source ("seed", "ai-generated") from
        // wherever it was authored — but once it's hand-loaded here we can't
        // vouch for operator-source grounding, so it must read as user-edited.
        // This keeps the exhibit footer / provenance honest (see store.ts
        // withEditedSource and export/exhibit.ts).
        const imported = {
          ...result.flow,
          metadata: { ...result.flow.metadata, source: "user-edited" as const },
        };
        loadFlow(imported, `Opened **${imported.metadata.title}** from ${file.name}.`);
        setPopover(null);
      } else {
        alert(`Not a valid flow file:\n${result.errors.slice(0, 3).join("\n")}`);
      }
    } catch {
      alert("That file isn't valid JSON.");
    }
  };

  return (
    <div className="fs-surface absolute right-3 top-[64px] z-[45] flex flex-col items-end max-[480px]:left-3">
      {popover === "export" && flow && (
        <div role="dialog" aria-label="Save and share" className="mt-2 max-h-[calc(100dvh-5rem)] w-60 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1 shadow-md">
          <p className="px-3 pb-1 pt-1.5 text-[11px] font-medium leading-snug text-[var(--mute)]">
            Send the exact flow as a link, drop it in a deck, or keep it in My flows.
          </p>
          <CopyLinkMenuItem />
          <EmailLinkMenuItem />
          <button
            disabled={busy || exporting}
            onClick={async () => {
              setExporting(true);
              try {
                const created = await exportExhibitPdf(flow);
                if (created) track("export_pdf");
                flashExportToast(created ? "PDF prepared. Check your browser downloads." : "The diagram is not ready to export. Try again after it appears.");
              } catch {
                flashExportToast("The PDF could not be prepared. Please try again.");
              } finally {
                setExporting(false);
                setPopover(null);
              }
            }}
            className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-40"
            title="Download a branded, watermarked PDF of this diagram"
          >
            {exporting ? "Preparing export…" : "Download PDF"}
          </button>
          <button
            disabled={busy || exporting}
            onClick={async () => {
              setExporting(true);
              try {
                const created = await exportExhibitPng(flow);
                if (created) track("export_png", { detail });
                flashExportToast(created ? "Image prepared. Check your browser downloads." : "The diagram is not ready to export. Try again after it appears.");
              } catch {
                flashExportToast("The image could not be prepared. Please try again.");
              } finally {
                setExporting(false);
                setPopover(null);
              }
            }}
            className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)]"
            title="16:9 PNG with the title, legend and steps"
          >
            {exporting ? "Preparing export…" : "Export image (PNG)"}
          </button>
          <a
            href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Flow of Funds: clean copy request")}`}
            onClick={() => track("clean_copy_requested", { surface: "studio" })}
            className="block rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)]"
          >
            Request a clean copy
          </a>
          <button
            onClick={saveMyFlow}
            disabled={busy}
            className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-40"
            title="Save to My flows (⌘S), find it in the library"
          >
            {savedFlash ? <span className="text-[var(--ok-text)]">Saved to My flows ✓</span> : "Save to My flows"}
          </button>
        </div>
      )}

      {/* Developer: the flow as Mermaid or JSON. Kept out of the Share menu
          (QA round 4: a consumer menu showed "For engineers" to everyone);
          reached from the ⋯ menu's Developer item. */}
      {popover === "developer" && (
        <div role="dialog" aria-label="Developer" className="mt-2 max-h-[calc(100dvh-5rem)] w-60 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1 shadow-md">
          <p className="px-3 pb-1 pt-1.5 text-[11px] font-medium leading-snug text-[var(--mute)]">
            The flow as text or a file, for docs and tools.
          </p>
          <button
            disabled={!flow}
            onClick={async () => {
              if (!flow) return;
              track("export_mermaid");
              const text = toMermaid(flow);
              try {
                await navigator.clipboard.writeText(text);
                setCopyState("copied");
              } catch {
                // Clipboard blocked (insecure context, permission, focus).
                // Surface the text so the user can still copy it by hand, then
                // show the failed state — same fallback as ShareMenu.tsx.
                try {
                  window.prompt("Copy this Mermaid definition:", text);
                } catch {
                  // prompt() can be suppressed too — last resort is the error label.
                }
                setCopyState("error");
              }
              setTimeout(() => setCopyState("idle"), 1800);
            }}
            className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-40"
          >
            {copyState === "copied"
              ? "Copied ✓"
              : copyState === "error"
                ? "Copy failed"
                : "Copy Mermaid"}
          </button>
          <button
            disabled={!flow}
            onClick={downloadJson}
            className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-40"
            title="Editable flow file, reopen it here or share with a colleague"
          >
            Download flow (JSON)
          </button>
          <button
            onClick={() => fileRef.current?.click()}
            className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)]"
          >
            Open flow (JSON)…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void openJson(f);
              e.target.value = "";
            }}
          />
        </div>
      )}

      {popover === "info" && (
        <div role="dialog" aria-label="Help and methodology" className="mt-2 flex max-h-[calc(100dvh-5rem)] w-[min(340px,calc(100vw-2rem))] flex-col rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-md">
          <div className="flex shrink-0 gap-0.5 border-b border-[var(--line)] p-1.5">
            {(["guide", "methodology", "sources", "legend"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => {
                  setInfoTab(tab);
                  // The funnel's trust moment, popover flavor: someone went
                  // looking for the source list itself.
                  if (tab === "sources") track("provenance_opened", { surface: "sources_tab" });
                }}
                className={`rounded-md px-2 py-1 text-[10.5px] font-semibold capitalize ${
                  infoTab === tab ? "bg-[var(--go-bg)] text-[var(--go-text)]" : "text-[var(--mute)] hover:bg-[var(--surface-2)]"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
            {infoTab === "guide" && (
              <>
              {/* Three short tips (2026-11-09, owner: replaces the seven-step
                  quick start). */}
              <p className="mb-2 text-[12px] font-semibold tracking-tight text-[var(--ink)]">How to read this</p>
              <ol className="space-y-2 text-[11.5px] leading-snug text-[var(--ink)]">
                <li>
                  <b className="text-[var(--ink)]">1. Follow the numbers.</b> Each arrow&rsquo;s number is
                  its step, the same number as in the reply and the Steps list.
                </li>
                <li>
                  <b className="text-[var(--ink)]">2. Solid lines move money, dashed lines are messages.</b>{" "}
                  All, Money, Messages and Settlement show one kind at a time.
                </li>
                <li>
                  <b className="text-[var(--ink)]">3. Click any box to see why it&rsquo;s there,</b> or type a
                  change in plain words: &ldquo;rename the issuer to RBC&rdquo;.
                </li>
                <li className="text-[10.5px] text-[var(--mute)]">
                  Tell us what is wrong or unclear through the{" "}
                  <b className="text-[var(--ink)]">Feedback</b> button (bottom-right) or{" "}
                  <a
                    href={`mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds%20feedback`}
                    className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
                  >
                    {CONTACT_EMAIL}
                  </a>
                  .
                </li>
              </ol>
              </>
            )}
            {infoTab === "methodology" && (
              <div className="space-y-2.5 text-[11.5px] leading-snug text-[var(--ink)]">
                <p>
                  <b className="text-[var(--ink)]">How diagrams are made.</b> You describe a scenario
                  in plain English and an AI model drafts the flow of funds, every party, rail,
                  and settlement leg, working from a curated, source-cited payments knowledge
                  base (see the <b>Sources</b> tab).
                </p>
                <p className="text-[10.5px] text-[var(--mute)]">
                  Runs on a live model when a key is configured; otherwise offline demo patterns.
                </p>
                <p>
                  <b className="text-[var(--ink)]">What&rsquo;s labelled.</b> AI-generated flows carry
                  a provenance badge, and where a mechanic is uncertain the diagram adds an
                  on-canvas caveat.
                </p>
                <p className="rounded-lg border border-[var(--warn-line)] bg-[var(--warn-bg)]/80 px-2.5 py-2 text-[11px] text-[var(--warn-text)]">
                  This is an aid, not legal, compliance, or financial advice. AI output can be
                  incomplete or wrong. Verify rails, timing, and parties against primary sources
                  before relying on a diagram. See the{" "}
                  <a href="/terms" className="font-medium underline-offset-2 hover:underline">
                    Terms
                  </a>
                  .
                </p>
                <p className="border-t border-[var(--line)] pt-2 text-[10.5px] text-[var(--mute)]">
                  An independent project from Fintech North, shared as a public preview.
                  Feedback is welcome through the <b className="text-[var(--ink)]">Feedback</b> button or{" "}
                  <a
                    href={`mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds%20feedback`}
                    className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
                  >
                    {CONTACT_EMAIL}
                  </a>
                  .
                </p>
              </div>
            )}
            {infoTab === "sources" && (
              <>
                {/* The full trust receipt (source match counts, "claim
                    verification" caveats) is owner QA detail: admin debug view
                    only. Visitors get one plain line (beta 2026-09-24). */}
                {flow && debug && <TrustReceipt flow={flow} className="mb-4" />}
                {flow && !debug && (
                  <p className="mb-3 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2 text-[11px] leading-snug text-[var(--ink)]">
                    {flow.metadata.source === "seed"
                      ? "This diagram comes from one of our curated examples. Real programs vary, so check the details before you rely on it."
                      : "This diagram was drawn by AI. Typical flow, simplified. Check the details before you rely on it."}
                  </p>
                )}
                <p className="mb-2 text-[11px] leading-snug text-[var(--mute)]">
                  We draw on these operator and regulator
                  references.
                </p>
                <ul className="space-y-1">
                  {ALL_SOURCES.map((s) => (
                    <li key={s.url}>
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                        className="block rounded px-1.5 py-1 text-[11.5px] font-medium text-[var(--red-text)] hover:bg-[var(--surface-2)]"
                      >
                        {s.label} ↗
                      </a>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 border-t border-[var(--line)] pt-2 text-[10.5px] leading-snug text-[var(--mute)]">
                  Spot an error, or know a source we should add?{" "}
                  <a
                    href={`mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds%20sources`}
                    className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
                  >
                    {CONTACT_EMAIL}
                  </a>
                  .
                </p>
              </>
            )}
            {infoTab === "legend" && (
              <div className="space-y-2">
                {EDGE_LEGEND.map((item) => {
                  const Glyph = EDGE_GLYPH[item.key];
                  return (
                    <div key={item.label} className="flex items-center gap-2.5">
                      <svg width="22" height="6" aria-hidden>
                        <line
                          x1="0"
                          y1="3"
                          x2="22"
                          y2="3"
                          stroke={item.color}
                          strokeWidth="2.5"
                          strokeDasharray={item.dash}
                        />
                      </svg>
                      {Glyph && (
                        <Glyph size={13} strokeWidth={2.2} aria-hidden className="shrink-0 text-[var(--ink)]" />
                      )}
                      <span className="text-[11.5px] font-medium text-[var(--ink)]">{item.label}</span>
                    </div>
                  );
                })}
                <p className="border-t border-[var(--line)] pt-2 text-[10.5px] leading-snug text-[var(--mute)]">
                  Numbered chips are the sequence of legs; each carries a small icon for the kind of
                  leg. Solid lines move money. Dashed grey lines are messages only: no money moves on them.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
