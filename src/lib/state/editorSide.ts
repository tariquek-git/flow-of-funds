"use client";

import { useSyncExternalStore } from "react";

export type EditorSide = "left" | "right";

const KEY = "fof-editor-side-v1";
const DEFAULT_SIDE: EditorSide = "right";
const listeners = new Set<() => void>();
let fallbackSide: EditorSide | null = null;

export function parseEditorSide(value: string | null): EditorSide {
  return value === "left" || value === "right" ? value : DEFAULT_SIDE;
}

export function getEditorSide(): EditorSide {
  if (fallbackSide) return fallbackSide;
  try {
    return parseEditorSide(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_SIDE;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) {
      fallbackSide = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function setEditorSide(side: EditorSide): void {
  try {
    localStorage.setItem(KEY, side);
    fallbackSide = null;
  } catch {
    // A blocked or full store must not make the control unusable this session.
    fallbackSide = side;
  }
  listeners.forEach((listener) => listener());
}

export function useEditorSide(): EditorSide {
  return useSyncExternalStore(subscribe, getEditorSide, () => DEFAULT_SIDE);
}
