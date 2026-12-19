"use client";

import { useSyncExternalStore } from "react";

/**
 * Colour theme (look v2, 2026-09-26): white light (the default for everyone)
 * or charcoal dark (opt-in). The resolved theme lives on
 * <html data-theme="light|dark">, which every token in globals.css keys off.
 *
 * The system colour scheme is deliberately ignored: the owner wants everyone
 * to open on the white studio. The sun/moon toggle in the top bar stores an
 * explicit choice in localStorage. Storage can be blocked (private mode,
 * strict settings), so every read and write is wrapped and the toggle still
 * works for the page view.
 *
 * THEME_BOOT_SCRIPT runs inline in <head> before first paint (layout.tsx) so a
 * stored dark choice never flashes the light theme.
 */

import { THEME_KEY, parseThemeChoice, type ThemeChoice } from "./themeBoot";

export { THEME_KEY, parseThemeChoice, type ThemeChoice };
export type ResolvedTheme = ThemeChoice;

const listeners = new Set<() => void>();
let fallbackChoice: ThemeChoice | null = null;

export function getThemeChoice(): ThemeChoice {
  if (fallbackChoice) return fallbackChoice;
  try {
    return parseThemeChoice(localStorage.getItem(THEME_KEY));
  } catch {
    return "light";
  }
}

function applyTheme(): void {
  try {
    document.documentElement.setAttribute("data-theme", getThemeChoice());
  } catch {
    // No DOM (tests): nothing to apply.
  }
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === "light") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
    fallbackChoice = null;
  } catch {
    // Blocked storage: remember for this page view only.
    fallbackChoice = choice;
  }
  applyTheme();
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY || e.key === null) {
      fallbackChoice = null;
      applyTheme();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The stored choice (light / dark). */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, getThemeChoice, () => "light");
}
