"use client";

import { Moon, Sun } from "lucide-react";
import { setThemeChoice, useThemeChoice } from "@/lib/state/theme";

/**
 * The sun/moon theme switch (look v2), used in the studio top bar and the site
 * header. Light is everyone's default; dark is an opt-in remembered in this
 * browser (lib/state/theme.ts). Styles: .fs-theme in globals.css.
 */
export function ThemeToggle({ className = "fs-theme" }: { className?: string }) {
  const choice = useThemeChoice();
  return (
    <div role="group" aria-label="Theme" className={className}>
      <button
        type="button"
        aria-pressed={choice === "light"}
        aria-label="Light theme"
        title="Light theme"
        onClick={() => setThemeChoice("light")}
      >
        <Sun size={16} strokeWidth={1.7} aria-hidden />
      </button>
      <button
        type="button"
        aria-pressed={choice === "dark"}
        aria-label="Dark theme"
        title="Dark theme"
        onClick={() => setThemeChoice("dark")}
      >
        <Moon size={16} strokeWidth={1.7} aria-hidden />
      </button>
    </div>
  );
}
