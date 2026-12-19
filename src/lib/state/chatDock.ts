"use client";

import { useSyncExternalStore } from "react";

/**
 * Where the desktop chat panel docks, and whether it is collapsed to its rail
 * (studio rebrand, 2026-09-26; owner: "give folks the option like Miro or
 * Lucid chats"). Docked right by default, open by default. Both are reading
 * preferences, remembered per browser in localStorage; storage can be blocked,
 * so reads and writes are wrapped and the controls still work for the page.
 *
 * Phones ignore both: the chat is a bottom sheet there (ChatDock).
 */

export type ChatDockSide = "left" | "right";
export type ChatDockState = { side: ChatDockSide; collapsed: boolean };

const KEY = "fof-chat-dock-v1";
const DEFAULT: ChatDockState = { side: "right", collapsed: false };
const listeners = new Set<() => void>();
let fallback: ChatDockState | null = null;
let cached: { raw: string | null; value: ChatDockState } | null = null;

export function parseChatDock(raw: string | null): ChatDockState {
  if (!raw) return DEFAULT;
  try {
    const v = JSON.parse(raw) as Partial<ChatDockState>;
    return {
      side: v.side === "left" ? "left" : "right",
      collapsed: v.collapsed === true,
    };
  } catch {
    return DEFAULT;
  }
}

export function getChatDock(): ChatDockState {
  if (fallback) return fallback;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return DEFAULT;
  }
  // useSyncExternalStore needs a stable snapshot between changes.
  if (!cached || cached.raw !== raw) cached = { raw, value: parseChatDock(raw) };
  return cached.value;
}

export function setChatDock(patch: Partial<ChatDockState>): void {
  const next = { ...getChatDock(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    fallback = null;
  } catch {
    fallback = next;
  }
  listeners.forEach((l) => l());
}

export function toggleChatCollapsed(): void {
  setChatDock({ collapsed: !getChatDock().collapsed });
}

export function flipChatSide(): void {
  setChatDock({ side: getChatDock().side === "left" ? "right" : "left" });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) {
      fallback = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useChatDock(): ChatDockState {
  return useSyncExternalStore(subscribe, getChatDock, () => DEFAULT);
}
