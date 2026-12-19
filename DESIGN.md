# Design

Look v2 (2026-09-26), from the owner-approved mockup (`studio-rebrand-v2.html`): a white, banker-grade studio with colour-coded parties, in a light theme (the default for everyone) and an opt-in dark theme. Source of truth is `src/app/globals.css` (tokens), `src/components/studio-chrome.css` (studio chrome), `src/app/landing.css` (landing) and `src/lib/diagram/edgeStyle.ts` (line semantics). Build against token names, never raw hexes.

## Themes

- **Light (default, never system-driven).** White top bar with a hairline and ink text; the chat is a white floating card (border + layered shadow, inset 12px); cool grey canvas `#F4F5F7` with a dot grid; white cards.
- **Dark (opt-in, sun/moon toggle in the top bar and site header).** Canvas `#0a0a0f`, cards `#15151c`, chat card `#1c1c24`, charcoal top bar, cream ink.
- The choice lives in localStorage (`fof-theme-v1`, wrapped in try/catch) and is applied before first paint (`THEME_BOOT_SCRIPT`). The chrome follows the theme; there is no "charcoal chrome in both themes".
- **No warm beige surfaces anywhere.** Cream (`#F5F0EB`) is dark-theme ink only, never a background. Filled "go" buttons (Send, Draw flow in the studio; Draw in studio on the landing) use `--go-bg` / `--go-text`: ink in light, light grey in dark.
- The PNG export always renders the light theme.

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--canvas` | `#F4F5F7` | `#0a0a0f` | Page and canvas ground (dot grid `--grid`) |
| `--surface` | `#FFFFFF` | `#15151c` | Cards, floating toolbars |
| `--ink` / `--ink-2` / `--mute` | `#111318` / `#3A3F4A` / `#5F6574` | `#F5F0EB` / `#DDD7D0` / `#A09B95` | Text (AA on every ground, `scripts/check-a11y.ts`) |
| `--chrome-*` | white | charcoal | Top bar and chat card |
| `--red` | `#C41E3A` | `#C41E3A` | Only the North Star, Share and exceptions |

**Party roles** (`--role-*`, keyed off `data-role`): person slate, merchant teal, bank indigo, network violet, central bank a charcoal tile with a light icon (light) / light tile with a charcoal icon (dark), settlement cobalt, wallet / fintech plum. Processor reads as network, correspondent as bank, regulator as slate.

**Lines** (`edgeStyle.ts`, the single source of truth; `check-money-vs-messages` keeps it honest): money solid ink / cream 2px; messages grey dashed 1.5px; settlement cobalt 2px; a fee netted inside settlement dotted amber (the only dotted line); a fee paid on its own solid amber; refunds and chargebacks red dashed. Every step number carries a small type cue before it, in the number's own colour (no new colour): `$` money, an envelope for a message only, left-right arrows for settlement or funding, `%` for a fee, a return arrow for a refund or chargeback (`STEP_CUE_ICON` in `edgeGlyph.tsx`; words for screen readers in `STEP_CUE_NAME`, e.g. "money step 2"). The same cue sits on the map pill and in the Steps list row.

## Typography

Outfit (300 / 400 / 600) for everything a visitor reads, via `next/font/google`. Numbers, counts, badges, timing and small labels use the `--num` token: Outfit with tabular numerals (`font-variant-numeric: tabular-nums`), so digits line up without a mono face. JetBrains Mono (`--mono`) is kept only for key caps and code, never for labels, tags or captions (owner, 2026-12-06, matching the Fintech North BRAND.md). Share cards (`src/app/_og`) use Outfit from committed WOFF files in `src/app/fonts`. The wordmark is FLOW OF FUNDS in spaced caps, a small red divider, FINTECH NORTH in light spaced caps. Card names 17px semibold, role labels 10.5px spaced caps in the role colour, leg pills 12.5px.

## Studio

- **Top bar:** the full-colour constellation (28px, red North Star, charcoal nodes on light and cream on dark), the wordmark, the title (no "Drawn by AI" pill since 2026-10-02: the chat footer, notes and exports carry it), Steps, the theme toggle, a red Share and the ⋯ menu.
- **Canvas toolbars:** the layer filter is a segmented control (selected segments white), then Timing, More and Key (the line key). When a layer view leaves steps unlit, a quiet "4 of 14 steps shown · Show all" note sits beside it (under it on a phone); Show all switches to All. A PARTIES colour key floats bottom-left (the only party key on desktop; phones use the Key sheet). Zoom bottom-right; Fit to screen never goes below 60% (party names stay readable) and opens on the start of the flow when the map is bigger.
- **Cards:** white, 12px radius, 1px border, a two-layer shadow, a 3px top edge in the role colour, a 40px tinted icon tile. Card size lives in `DIMS` (`layout.ts`); layout v2 sizes ELK's boxes from it (`pnpm check:layout-v2 --strict` keeps 0 overlaps). A party that holds money for someone (authored custody, never on an endpoint) carries one "HOLDS" line under a hairline inside its card (cobalt key, one truncated line, the full claim on hover) on every lens in the map view, so the default All view shows who holds the money and switching layers never moves a card; the "Where it sits" lens adds the full plate below.
- **Chat card:** constellation avatar on the header and on replies, filled user bubbles, the "Drew N parties · M steps · View steps" card, pill suggestion chips with a hover lift, a large composer with a Send button. Docks left or right, collapses to a small rail (⌘J), and is a bottom sheet on phones. On desktop it takes turns with the Steps panel: opening Steps collapses an open chat to its rail (closing Steps brings it back), and opening the chat closes Steps, so the map keeps its width.

## Landing

The payment question stays primary. A compact constellation, "How money moves." (owner, 2026-11-12) with the subline "The message isn't the money. ..." (the one idea the product exists to show, paid off by the example below), the byline and one prompt box with rotating placeholder hints, then up to three quiet starter sentences under the box (`LANDING_STARTERS`, taken from what visitors really ask; 2026-10-06). A starter is a prompt, not an example: a tap fills the box and sends it, and the tool draws it live. There is still no example gallery or template, and no chips under the studio composer (2026-10-02). One static example sits below the fold (owner, 2026-11-12, `LandingProof.tsx`): a card purchase drawn as the message journey and the money journey, from the curated `visa-four-party` flow. It is proof, not a gallery; do not add a second. No Region or Detail setup controls.

## Reading vocabulary

- **Diagram first:** blank prompt, then one editable canvas. Selecting a party or connection opens its editor.
- **Stable positions:** switching layers hides irrelevant connections without recomputing positions.
- **Trust receipt:** origin, document/rail support, assumptions, warnings and recorded human review stay available under Sources and in shared/exported artifacts. Source matching is not claim verification.
- **Calm by default:** secondary facts appear on hover, focus or selection, never at rest; accessible names always carry them.

## Motion

One motif: a cobalt coin (`--settle`, both themes) travelling the constellation's money path, on the landing hero and the empty studio (`MoneyConstellation`), and breathing on a 16px NorthMark as the only thinking cue while a diagram is drawn (no spinner, dots or sweep). Streaming assembly is the one animated moment on the canvas. Everything else: 150ms state transitions. `prefers-reduced-motion`: no fit animation, instant appearance, the coin parked mid-path and still.
