"use client";

import { useState } from "react";

/**
 * Minimal admin unlock form — mirrors the tester /unlock visual register but is
 * its own surface posting to /api/admin-unlock. On success it reloads /admin,
 * which re-reads the now-set `fof_admin` cookie server-side and renders the
 * review UI. `disabled` is true when the deploy has no FOF_ADMIN_SECRET, so we
 * tell the owner admin isn't enabled rather than letting them guess forever.
 */
export function AdminUnlock({ disabled }: { disabled: boolean }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = async () => {
    if (!password || checking || disabled) return;
    setChecking(true);
    setError(null);
    try {
      const res = await fetch("/api/admin-unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        window.location.href = new URL("/admin", window.location.origin).href;
        return;
      }
      if (res.status === 503) {
        setError("Admin review is not enabled on this deployment.");
      } else if (res.status === 401) {
        setError("That admin password isn't right.");
      } else if (res.status === 429) {
        setError("Too many attempts. Wait a bit and try again.");
      } else {
        setError(`Unlock failed (${res.status}).`);
      }
    } catch {
      setError("Network error. Try again.");
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="flex w-full flex-1 items-center justify-center px-4 py-12">
      <div className="w-[min(380px,calc(100vw-32px))]">
        <div className="mb-5 text-center">
          <h1 className="text-[22px] font-bold tracking-tight text-[var(--ink)]">Admin review</h1>
          <p className="mt-1 text-[12px] font-medium text-[var(--mute)]">
            Owner-only. Enter the admin password to review conversations
          </p>
        </div>
        <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-2.5 shadow-[var(--shadow-md)]">
          <div className="flex gap-2">
            <input
              type="password"
              autoFocus
              value={password}
              disabled={disabled}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
              placeholder={disabled ? "Admin disabled" : "Admin password"}
              className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--focus)] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/20 disabled:bg-[var(--surface-2)] disabled:text-[var(--mute)]"
            />
            <button
              onClick={() => void submit()}
              disabled={!password || checking || disabled}
              className="rounded-lg bg-[var(--go-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--go-text)] hover:opacity-90 disabled:opacity-30"
            >
              {checking ? "…" : "Enter"}
            </button>
          </div>
          {error && <p className="mt-2 px-1 text-[11px] font-medium text-[var(--red-text)]">{error}</p>}
          {disabled && !error && (
            <p className="mt-2 px-1 text-[11px] font-medium text-[var(--mute)]">
              Set <code className="font-mono">FOF_ADMIN_SECRET</code> to enable this page.
            </p>
          )}
        </div>
        <p className="mt-4 px-2 text-center text-[11px] leading-relaxed text-[var(--mute)]">
          This area is for the site owner. It is separate from the tester
          passphrase and shows logged prompts and replies.
        </p>
      </div>
    </main>
  );
}
