# Flow of Funds voice guide

**Promise.** Describe any payment in plain English and see who is involved, where the money goes and when it settles: typical flows, simplified, never wrong on the basics.

## Decisions (owner, 2026-09-24)

1. **Canadian spelling** everywhere in user-facing copy: colour, centre, labelled, cancelled, cheque, catalogue, licence (noun), modelled, organization (-ize). Code identifiers, API fields and CSS keep their existing names.
2. **The product speaks as "we".** "I" is only for Tarique's own posts.
3. **"Examples", never "templates"**, in user-facing copy (provenance labels such as "Curated example"). There is no example library any more (2026-10-02): the tool draws every flow, so recovery hints point at describing a payment, never at "open an example". Code and API names (`curated-template`, `seed`) stay as they are.
4. **No easter eggs.** The "42" / Hitchhiker's Guide flow was removed. Polaris the raccoon is retired from the product; it is not a guide, mascot or persona. (The Polaris North Star in the Fintech North mark is a separate brand asset and stays.)

## Voice traits

| Trait | Is | Is not |
|---|---|---|
| Plain | Short sentences, everyday words, contractions | Jargon stacks, internal system names |
| Calm and confident | States the basics flatly, admits limits once | Hype, urgency, exclamation marks, em dashes |
| Insider point of view | "Most people think the money moves with the message. It doesn't." | Lecturing, "actually" aimed at the reader |
| User-led | Small hints, then gets out of the way | Wizards, pre-made flows pushed first, mascots |

## Words

- **Use:** money, pay, send, the sender's bank, settle, typical, simplified, example, your diagram.
- **Avoid:** revolutionary, unlock, seamless, supercharge, powerful, magic, AI-powered, board-ready, verified/audited (unless a dated human review exists), "free tool".
- **Avoid in replies (2026-10-01):** covered, standard level, standard detail, service-dependent, represented, "the flow is complete", "we'll" on a change already made, any progress narration ("We're completing the notes"). `src/lib/agent/reply.ts` drops or rewrites the obvious offenders after the model writes them.
- **Money vs funds:** say "money". Keep "funds" only in fixed terms: flow of funds, funds availability, pre-funding.
- **Jargon** is fine when it is the word the reader will meet elsewhere (issuer, acquirer, interchange, settlement, Lynx). Define it inline on first use, in brackets: "the acquirer (the store's bank)". Never define the same term twice on one screen.
- **Spelling:** Canadian (see Decisions).

## Hedging

Hedge the nuance once, in a fixed phrase. Never hedge the mechanics.

- Good: "Typical flows, simplified. Drawn by AI, so check details before you rely on them." (landing page)
- Good: "Your bank may show it right away. The banks settle with each other later."
- Bad: "This might roughly show how the payment could possibly work."
- Bad: "Authorization and settlement may or may not be separate steps."

## In the chat (design partner, 2026-10-01)

The reader is a practitioner checking our work. The eleven principles live in the system prompt (`src/lib/agent/prompt.ts`); PRODUCT.md "Design partner behaviour" has the order.

- **Questions:** one per reply, specific, with its two options as chips (an ask-first question, before anything is drawn, may offer three). Never "let us know".
- **Pushback:** agree in a few words when they are right ("Right, one bank. Merged."); hold the basics when they are not, and name the rule and its source. "Are you sure?" gets yes or no, then the one fact.
- **Hand edits:** their names and changes are facts. Use them, acknowledge the edit once, never overwrite it.
- **Length:** a generate is one or two sentences on what we drew and what it is based on, a numbered walkthrough of up to four lines, then one closing question that checks our reading ("Does that match how your provider works: X or Y?"). An edit is one past-tense sentence plus the question, no list.
- **Timing:** a time or blank, never "depends" without saying on what.
- **Fixed hedge for a guess:** "Our best guess: X. Tell us if your bank does Y."

## Humour

Only in the waiting aside while a diagram generates (`src/content/thinking-lines.ts`, which also holds the live narration copy). Wry, never about the user, never a fake status, always true. Written for practitioners (owner, 2026-10-01): insider wit about cut-offs, netting, correspondents, recon breaks and rulebooks, never a beginner explanation. Everywhere else: plain.

- "Settling. Not emotionally, just net."
- "Clearing is not settlement. We say it so you don't have to."
- "Available balance and ledger balance are not on speaking terms."

## Before and after (applied 2026-09-24)

1. Kill-switch notice (`src/app/api/agent/route.ts`)
   - Before: "Live generation is paused while it is being hardened. Curated templates, saved flows, Story/System, exports, and sharing still work."
   - After: "New diagrams are paused while we tighten a few things. Saved flows, editing, export and sharing still work."
2. Shared-store outage (`route.ts`)
   - Before: "Live generation is temporarily unavailable (server is missing a shared spend store). Templates and saved flows still work."
   - After: "New diagrams are unavailable for a moment, on our side. Saved flows, editing and sharing still work."
3. Bot check failure (`route.ts`)
   - Before: "Verification failed. Refresh the page and try again."
   - After: "The browser check didn't go through. Refresh the page and try again." ("Verification" belongs to claim evidence.)
4. Unreadable flow (`route.ts`)
   - Before: "Flow not serializable"
   - After: "We couldn't read this diagram. Reopen it from My Flows or start a new one."
5. Paused banner (`src/components/ChatDock.tsx`)
   - Before: "Templates and editing still work, no AI needed. Load a board-ready flow, then click any element to edit it."
   - After: "Editing, saved flows and sharing still work. Click any party or arrow to change it."

## Checklist for new copy (yes/no)

1. Could a beginner follow it, and would an expert find nothing wrong on the basics?
2. Is every hedge a single fixed phrase, with money, messages and settlement stated plainly?
3. Is it free of hype words, exclamation marks, em dashes and internal names (Story/System, spend store, serializable)?
4. Is humour absent, unless this is the generation wait?
5. Does it tell the user what they can do next, in their words, without pushing a pre-made flow?
6. Is it in Canadian spelling, in the product's "we", and does it say "example" rather than "template"?
