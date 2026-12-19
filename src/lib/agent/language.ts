import type { FlowOfFunds } from "@/lib/schema/flow";

/**
 * English-only output (2026-09-25 owner decision). The product answers, labels
 * and draws in English whatever language the prompt is in. PR #116 had the
 * reply follow the prompt's language (French prompt, French diagram); that is
 * gone. What stays from #116:
 *
 * - `detectPromptLanguage` still spots a French, Portuguese or Spanish prompt,
 *   but only so the reply can carry one polite line ("We answer in English
 *   for now."). It never changes the output language.
 * - `languageDrift` is the backstop that checks the built flow's text. ANY
 *   non-English string (French, Portuguese or Spanish) now counts, since no
 *   non-English label is ever correct. It feeds the existing lint/fix-up pass.
 *
 * Background (2026-09-24 beta): GPT-6 Luna drifted into French (and earlier
 * Portuguese) on plainly English prompts when the system prompt called this "a
 * Canadian tool" and the viewer region was Canadian.
 *
 * Deliberately small word lists: this is a guard against non-English labels,
 * not a language identifier. Proper names ("Banque du Canada", "Caisse
 * Desjardins", "Banco do Brasil") must never trip it on their own.
 */

/** The language the user wrote in. The OUTPUT is always English. */
export type PromptLanguage = "en" | "fr" | "pt" | "es";

export const LANGUAGE_NAME: Record<PromptLanguage, string> = {
  en: "English",
  fr: "French",
  pt: "Portuguese",
  es: "Spanish",
};

/** The polite one-liner for a non-English prompt (voice: "we", calm, no em dashes). */
export const ENGLISH_ONLY_NOTE = "We answer in English for now.";

const tokens = (s: string) => s.toLowerCase().match(/[a-zà-ÿœç'ñ]+/g) ?? [];

// Function words: frequent in running text, rare in English.
const FR_FUNCTION = new Set(["le", "la", "les", "des", "du", "une", "et", "est", "pour", "avec", "sur", "dans", "qui", "que", "au", "aux", "à", "ou", "par", "entre", "son", "sa", "ses", "leur", "leurs", "comment", "fonctionne", "je", "mon", "ma", "mes", "vous", "nous"]);
const PT_FUNCTION = new Set(["o", "os", "do", "da", "dos", "das", "um", "uma", "para", "com", "na", "nos", "em", "que", "é", "ao", "pelo", "pela", "como", "funciona", "meu", "minha", "não"]);
const ES_FUNCTION = new Set(["el", "los", "las", "un", "una", "y", "es", "para", "con", "en", "que", "del", "al", "por", "entre", "su", "sus", "cómo", "como", "funciona", "mi", "mis", "hacia", "desde"]);
const EN_FUNCTION = new Set(["the", "and", "to", "of", "a", "an", "in", "is", "for", "with", "on", "from", "by", "at", "how", "does", "my", "their", "its", "this", "that", "into", "per", "via", "or", "be", "it", "what", "who", "when", "show"]);

// Content words that only appear in a non-English diagram. Single-word labels
// ("Payeur", "Bénéficiaire", "Ordenante") carry no function words, so these catch them.
const FR_CONTENT = new Set(["payeur", "bénéficiaire", "virement", "règlement", "réseau", "messagerie", "compte", "comptes", "avis", "envoi", "montant", "fonds", "paiement", "paiements", "acceptation", "retenue", "débit", "crédit", "expéditrice", "expéditeur", "destinataire", "amie", "ami", "amis", "commerçant", "émetteur", "acquéreur", "titulaire", "compensation", "positions", "soldes", "fournisseur", "banques", "correspondants", "instruction", "acheminée", "cliente", "client", "jour", "ouvrable", "suivant", "montre", "affiche", "seulement", "étapes", "remplace"]);
const PT_CONTENT = new Set(["pagador", "recebedor", "pagamento", "pagamentos", "transferência", "liquidação", "conta", "contas", "fornecedor", "comerciante", "cliente", "mostrar", "mostre", "somente", "etapas", "chave", "valor"]);
const ES_CONTENT = new Set(["pago", "pagos", "ordenante", "beneficiario", "transferencia", "cuenta", "cuentas", "liquidación", "proveedor", "comerciante", "tarjeta", "fondos", "monto", "dinero", "cliente", "emisor", "adquirente", "banco", "bancos", "amigos", "envío", "remitente", "destinatario", "mostrar", "pasos"]);

type Scores = { en: number; fr: number; pt: number; es: number; frContent: number; ptContent: number; esContent: number; words: number };

function score(s: string): Scores {
  const out: Scores = { en: 0, fr: 0, pt: 0, es: 0, frContent: 0, ptContent: 0, esContent: 0, words: 0 };
  for (const raw of tokens(s)) {
    let t = raw;
    // l'/d'/qu' elision is French ("l'amie", "d'Interac").
    if (/^(l|d|qu)'./.test(raw)) {
      out.fr += 1;
      t = raw.slice(raw.indexOf("'") + 1);
    }
    out.words += 1;
    if (EN_FUNCTION.has(t)) out.en += 1;
    if (FR_FUNCTION.has(t)) out.fr += 1;
    if (PT_FUNCTION.has(t)) out.pt += 1;
    if (ES_FUNCTION.has(t)) out.es += 1;
    if (FR_CONTENT.has(t)) out.frContent += 1;
    if (PT_CONTENT.has(t)) out.ptContent += 1;
    if (ES_CONTENT.has(t)) out.esContent += 1;
  }
  // Accented forms that English never uses.
  out.fr += (s.match(/[èêàùûôîç]|é[a-z]/gi) ?? []).length > 1 ? 1 : 0;
  out.pt += (s.match(/ção|ções|ão\b|õe/gi) ?? []).length;
  out.es += (s.match(/ñ|¿|¡|ción\b|ciones\b/gi) ?? []).length;
  return out;
}

/**
 * The language the user wrote in. English unless the message is clearly
 * French, Portuguese or Spanish. Only decides whether the reply carries the
 * English-only note; the reply itself is always English.
 */
export function detectPromptLanguage(prompt: string): PromptLanguage {
  const s = score(prompt);
  const fr = s.fr + s.frContent;
  const pt = s.pt + s.ptContent;
  const es = s.es + s.esContent;
  const top = Math.max(fr, pt, es);
  if (top < 2 || top <= s.en * 1.5) return "en";
  if (fr === top) return "fr";
  if (es === top && es > pt) return "es";
  return "pt";
}

/**
 * The fixed instruction appended to every user turn. Never in the cached
 * prefix. Always English; a non-English prompt adds the polite one-liner.
 */
export function languageDirective(prompt: PromptLanguage): string {
  const base =
    "OUTPUT LANGUAGE: English. Write every word of this reply in English: your chat prose, set_metadata, every swimlane, node and edge label and description, timing text, annotations, and suggest_followups. Do not switch languages at any point, even if the user, the knowledge base, a place name or the viewer's region suggests another language. Proper names (bank and system names) stay as they are.";
  if (prompt === "en") return base;
  return `${base} The user wrote in ${LANGUAGE_NAME[prompt]}. Understand their request and answer it fully, in English, and include this one line in your chat prose: "${ENGLISH_ONLY_NOTE}"`;
}

/** Every user-visible string the model authored in a flow. */
function flowStrings(flow: FlowOfFunds): string[] {
  const out: string[] = [flow.metadata.title, flow.metadata.description ?? ""];
  for (const l of flow.swimlanes ?? []) out.push(l.label ?? "", l.description ?? "");
  for (const n of flow.nodes) out.push(n.label, n.description ?? "");
  for (const e of flow.edges) out.push(e.label ?? "", e.description ?? "", e.timing ?? "");
  for (const a of flow.annotations ?? []) out.push(a.text ?? "");
  for (const f of flow.suggestedFollowups ?? []) out.push(f.prompt, f.rationale ?? "");
  return out.filter((s) => s && s.trim());
}

export type LanguageDrift = { language: Exclude<PromptLanguage, "en">; samples: string[] };

/** Is this one string written in French, Portuguese or Spanish? */
export function foreignLanguageOf(s: string): Exclude<PromptLanguage, "en"> | null {
  const sc = score(s);
  const short = sc.words <= 4;
  const frHit = (sc.fr >= 2 && sc.fr + sc.frContent > sc.en) || (short && sc.frContent >= 1 && sc.en === 0 && sc.frContent >= sc.ptContent && sc.frContent >= sc.esContent && /[éèêàç]|payeur|virement|montant|compte/i.test(s));
  const ptHit = (sc.pt >= 2 && sc.pt + sc.ptContent > sc.en && sc.pt + sc.ptContent >= sc.es + sc.esContent) || (short && sc.ptContent >= 1 && sc.en === 0 && sc.ptContent > sc.frContent && sc.ptContent >= sc.esContent && /[ãõç]|pagador|recebedor|pagamento/i.test(s));
  const esHit = (sc.es >= 2 && sc.es + sc.esContent > sc.en) || (short && sc.esContent >= 1 && sc.en === 0 && sc.esContent > sc.frContent && /[ñáíóú]|ordenante|beneficiario|transferencia|pago|cuenta|remitente|destinatario/i.test(s));
  if (frHit) return "fr";
  if (ptHit) return "pt";
  if (esHit) return "es";
  return null;
}

/**
 * Did the flow come out (partly) in French, Portuguese or Spanish? The product
 * is English-only, so a single non-English string is drift. A proper name on
 * its own ("Banque du Canada", "Banco do Brasil") is not.
 */
export function languageDrift(flow: FlowOfFunds): LanguageDrift | null {
  const foreign: { lang: Exclude<PromptLanguage, "en">; s: string }[] = [];
  for (const s of flowStrings(flow)) {
    const lang = foreignLanguageOf(s);
    if (lang) foreign.push({ lang, s });
  }
  if (foreign.length === 0) return null;
  const counts = { fr: 0, pt: 0, es: 0 };
  for (const f of foreign) counts[f.lang] += 1;
  const language = (Object.keys(counts) as (keyof typeof counts)[]).reduce((a, b) => (counts[b] > counts[a] ? b : a), "fr");
  return { language, samples: foreign.slice(0, 6).map((f) => f.s.slice(0, 80)) };
}
