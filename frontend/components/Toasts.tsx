"use client";

// Small transaction notices, bottom right: what was sent, whether it went through, and a link to the explorer.
// A module-level store, so any hook (useTx) can raise one without a context.
import { Check, ExternalLink, Loader2, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { explorerTx } from "@/lib/chain";

export type Toast = { id: number; tone: "pending" | "ok" | "error"; title: string; body?: string; hash?: string; link?: { href: string; label: string } };

let toasts: Toast[] = [];
let nextId = 1;
const subs = new Set<(t: Toast[]) => void>();
const emit = () => subs.forEach((f) => f(toasts));
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  clearTimeout(timers.get(id));
  timers.delete(id);
  emit();
}

/** Show a notice, or update one by id. Finished notices close by themselves; pending ones stay until updated. */
export function toast(t: Omit<Toast, "id"> & { id?: number }): number {
  const id = t.id ?? nextId++;
  const next = { ...t, id } as Toast;
  toasts = toasts.some((x) => x.id === id) ? toasts.map((x) => (x.id === id ? next : x)) : [...toasts.slice(-3), next];
  clearTimeout(timers.get(id));
  if (next.tone !== "pending") timers.set(id, setTimeout(() => dismiss(id), next.tone === "error" ? 12_000 : 8_000));
  emit();
  return id;
}

export function Toaster() {
  const [list, setList] = useState<Toast[]>(toasts);
  useEffect(() => {
    subs.add(setList);
    return () => void subs.delete(setList);
  }, []);
  if (!list.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <span className="toast-ic">
            {t.tone === "pending" ? <Loader2 className="h-4 w-4 animate-spin" /> : t.tone === "ok" ? <Check className="h-4 w-4" /> : <TriangleAlert className="h-4 w-4" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="toast-t">{t.title}</p>
            {t.body && <p className="toast-b">{t.body}</p>}
            {t.link && (
              <a className="toast-a" href={t.link.href} target="_blank" rel="noreferrer">
                {t.link.label} <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {t.hash && (
              <a className="toast-a" href={explorerTx(t.hash)} target="_blank" rel="noreferrer">
                View transaction <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          <button className="toast-x" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
