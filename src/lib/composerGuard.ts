/**
 * Client-side composer guards (beta 2026-09-24). Pure and DOM-free so
 * scripts/test.ts can assert on them.
 *
 *  - The server refuses prompts over PROMPT_MAX_CHARS with a 413; the composer
 *    shows a counter as the user nears it and holds the send button (text kept)
 *    instead of letting the request fail.
 *  - A gentle, non-blocking warning when the text looks like it holds real
 *    account details: card numbers, IBAN, CLABE, long account numbers, email.
 */

export const PROMPT_MAX_CHARS = 4_000;
/** Show the counter from here on. */
export const PROMPT_COUNTER_FROM = 3_500;

export const SENSITIVE_WARNING = "Leave out real account details. Use made-up names.";

function luhnOk(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
// IBAN: 2 letters, 2 check digits, 11-30 alphanumerics (spaces allowed in groups of 4).
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/;
// Runs of digits, allowing single spaces or dashes between groups.
const DIGIT_RUN = /\d(?:[ -]?\d){7,22}/g;

/** Why the text looks sensitive, or null. Amounts, years, routing-style short
    numbers and phone-length numbers stay quiet. */
export function sensitiveKind(text: string): "email" | "iban" | "card" | "clabe" | "account" | null {
  if (!text) return null;
  if (EMAIL.test(text)) return "email";
  if (IBAN.test(text.toUpperCase()) && /\d{6,}/.test(text.replace(/[ ]/g, ""))) {
    const m = text.toUpperCase().match(IBAN)?.[0].replace(/ /g, "") ?? "";
    if (m.length >= 15 && /[A-Z]{2}\d{2}/.test(m.slice(0, 4))) return "iban";
  }
  for (const run of text.match(DIGIT_RUN) ?? []) {
    const digits = run.replace(/[ -]/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhnOk(digits)) return "card";
    if (digits.length === 18) return "clabe";
    // Bank account numbers are typically 7-17 digits. Skip 10/11-digit runs that
    // are formatted like phone numbers (dashes/spaces in 3-3-4 groups).
    if (digits.length >= 9 && digits.length <= 17 && !/^\d{3}[ -]\d{3}[ -]\d{4}$/.test(run)) return "account";
  }
  return null;
}

/** Counter text, or null when the user is far from the limit. */
export function counterText(length: number): string | null {
  if (length < PROMPT_COUNTER_FROM) return null;
  const n = (v: number) => v.toLocaleString("en-CA");
  if (length > PROMPT_MAX_CHARS) {
    return `${n(length)} / ${n(PROMPT_MAX_CHARS)}. Shorten it a little to send.`;
  }
  return `${n(length)} / ${n(PROMPT_MAX_CHARS)}`;
}
