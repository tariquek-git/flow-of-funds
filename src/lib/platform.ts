/**
 * Tiny platform helpers shared by the studio's keyboard hints (ChatDock and
 * the shortcuts sheet), so both show the same modifier key.
 */

export const noopSubscribe = () => () => {};

/** Mac keyboards show ⌘; everyone else Ctrl. SSR-safe (false on the server). */
export function isMacLike(): boolean {
  try {
    return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  } catch {
    return false;
  }
}
