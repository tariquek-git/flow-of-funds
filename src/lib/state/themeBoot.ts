/**
 * Theme constants shared by the server layout (the pre-paint boot script) and
 * the client theme store (lib/state/theme.ts). No React here, so the root
 * layout (a server component) can import it.
 *
 * Look v2 (2026-09-26): light is the default for everyone. It is NOT driven by
 * prefers-color-scheme; dark is an explicit opt-in from the sun/moon toggle in
 * the top bar, remembered in localStorage.
 */

export type ThemeChoice = "light" | "dark";
export type ResolvedTheme = ThemeChoice;

export const THEME_KEY = "fof-theme-v1";

/** A stored value, read safely: only an explicit "dark" opts in. */
export function parseThemeChoice(value: string | null | undefined): ThemeChoice {
  return value === "dark" ? "dark" : "light";
}

/** Inline, dependency-free twin of applyTheme() for the pre-paint boot. */
export const THEME_BOOT_SCRIPT = `(function(){var d=false;try{d=localStorage.getItem(${JSON.stringify(THEME_KEY)})==="dark"}catch(e){}try{document.documentElement.setAttribute("data-theme",d?"dark":"light")}catch(e){}})();`;
