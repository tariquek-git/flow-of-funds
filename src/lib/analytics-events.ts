// Single source of truth for the named analytics events. Imported by BOTH the
// client analytics bridge (analytics.ts → Google Analytics) and the server-side
// /api/event allow-list, so the two can never drift (they had: landing_submit
// and first_flow_rendered were silently 400'd by the route's hand-kept copy).
//
// Kept dependency-free on purpose: the server route must not pull in the
// browser-only analytics bridge.
export const ANALYTICS_EVENTS = [
  "agent_turn",
  "seed_deeplink",
  "flow_saved",
  "flows_cleared",
  "feedback_sent",
  "reader_mode_changed",
  "export_exhibit",
  "export_pdf",
  "export_mermaid",
  "export_json",
  "studio_entered",
  // Top-of-funnel denominator: fired once when the landing mounts, so /admin can
  // compute activation (landing_submit / landing_view) and new-vs-returning.
  "landing_view",
  "landing_submit",
  "first_flow_rendered",
  // A usable, settled flow, distinct from the first streamed node appearing.
  // result_type is reviewed_template or ai_generated; no prompt content.
  "flow_completed",
  "first_post_flow_action",
  // Sharing is the beta growth mechanic — someone copied a permalink to a flow.
  "flow_link_copied",
  "flow_email_started",
  "shared_flow_viewed",
  "shared_flow_opened",
  // The trust moment: someone opened provenance for an element (the editor's
  // provenance row renders on selection) or the Info popover's Sources tab.
  // This was the ONE missing link in the audit's proposed funnel (landing →
  // submit → first flow → provenance opened → helpful → save/share) — every
  // other step already had a wired event.
  "provenance_opened",
  "trust_receipt_opened",
  "flow_rated",
  "flow_rated_note",
  // One-click post-generation self-check. Props stay content-free (only the
  // deterministic count of items that need review).
  "flow_qa_started",
  // ---- Launch funnel (docs/analytics.md) -----------------------------------
  // A typed prompt was sent from the studio composer (including the landing's
  // ?q= handoff, which arrives via the same send()). capability + has_flow only.
  "prompt_submitted",
  // A diagram finished drawing and is on the canvas. origin seed|ai, latency
  // bucket, node/edge counts, and the accuracy-trap violation COUNT from
  // lib/flows/traps.ts (a generation-quality signal). No labels, no text.
  "diagram_rendered",
  // First hand edit of the diagram in this tab session (editor, drag, title,
  // add/connect/remove, or a chat edit turn). surface enum only.
  "first_edit",
  // The payment-layer lens changed (money / message / ledger / settlement / ...).
  "layer_changed",
  // "What this simplifies" per-rail note expanded under the diagram title.
  "what_this_simplifies_opened",
  // Landing-owned (fired from src/components/Landing.tsx by the landing owner):
  // an example chip was clicked / a worked example was opened. Enum props only.
  "example_chip_clicked",
  "worked_example_opened",
  // Admin analytics-controls events
  "admin_viewed",
  "analytics_filter_changed",
  "analytics_export_csv",
  "analytics_export_json",
  "analytics_refreshed",
  // ---- Share attribution and one-tap feedback (docs/analytics.md) ----------
  // Every share event carries share_id: a content-free 10-hex id derived from
  // the link (lib/share-ref.ts), never the /s/ id that opens the diagram.
  // The Save & share menu opened (top of the share funnel).
  "share_opened",
  // The 16:9 PNG exhibit was downloaded (export_exhibit is the older name).
  "export_png",
  // The browser's print dialog opened on the studio or a share page.
  "print",
  // A "request a clean copy" mailto link was clicked.
  "clean_copy_requested",
  // A share page call to action: open_in_studio, walk_through or describe_your_own.
  "shared_flow_cta_clicked",
  // The studio decoded a shared diagram from #f= and put it on the canvas.
  "shared_flow_loaded",
  // The studio was opened from a share page (?ref=<share_id>).
  "studio_from_share",
  // The "Is this right?" prompt beside the diagram title: shown, answered,
  // dismissed. rating up/down, has_comment, has_email; never the text.
  "feedback_prompt_shown",
  "feedback_submitted",
  "feedback_prompt_dismissed",
  // Outbound links. Props are enums only (destination, placement). Cal.com
  // links also fire booking_click with placement.
  "outbound_click",
  "booking_click",
  // SERVER-WRITTEN ONLY (the agent route, after a gated web search returned
  // official-source results): what the search found, for owner review before
  // anything is promoted into the KB. No user text; see lib/agent/searchFindings.
  // /api/event refuses it from the browser so it cannot be forged.
  "kb_search_finding",
  // SERVER-WRITTEN ONLY (the agent route): one request refused at the daily AI
  // spend cap. reason and is_internal only; counted by the daily digest.
  "cap_hit",
] as const;

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];
