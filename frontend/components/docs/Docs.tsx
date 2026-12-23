"use client";

import { Code2, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SECTIONS } from "./content";

export default function Docs() {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState("overview");

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => (q ? SECTIONS.filter((s) => (s.title + " " + s.keywords).toLowerCase().includes(q)) : SECTIONS), [q]);

  // one section at a time: the one in the address, or all that match a search
  useEffect(() => {
    const show = () => {
      const id = window.location.hash.slice(1);
      setQuery("");
      setActive(SECTIONS.some((s) => s.id === id) ? id : "overview");
      window.scrollTo(0, 0);
    };
    if (window.location.hash) show();
    window.addEventListener("hashchange", show);
    return () => window.removeEventListener("hashchange", show);
  }, []);
  const go = (id: string) => {
    if (window.location.hash !== `#${id}`) window.location.hash = id;
    else setQuery("");
  };

  const guide = matches.filter((s) => s.group === "guide");
  const internals = matches.filter((s) => s.group === "dev");

  return (
    <div className="mx-auto max-w-[1200px] px-4 pt-6">
      <div className="grid gap-10 lg:grid-cols-[230px_1fr]">
        {/* sidebar */}
        <aside className="lg:sticky lg:top-16 lg:h-[calc(100vh-64px)] lg:overflow-y-auto lg:py-6">
          <div className="relative mt-4 lg:mt-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted2)]" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the docs" className="input !py-1.5 !pl-8 !pr-8 text-[13px]" aria-label="Search the docs" />
            {query && (
              <button className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)]" onClick={() => setQuery("")} aria-label="Clear search">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <select className="input mt-2 lg:hidden" value={active} onChange={(e) => go(e.target.value)} aria-label="Section">
            {SECTIONS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </select>
          <nav className="mt-4 flex-col gap-5 text-[13.5px] max-lg:hidden lg:flex">
            {guide.length > 0 && <TocGroup title="Using Alucard" items={guide} active={active} onGo={go} />}
            {internals.length > 0 && <TocGroup title="Under the hood" items={internals} active={active} onGo={go} code />}
          </nav>
        </aside>

        {/* content */}
        <main className="doc min-w-0 max-w-[760px] pb-24">
          {!matches.length && <p className="py-8 text-[14px] text-[var(--muted)]">Nothing matches “{query}”.</p>}
          {(q ? matches : SECTIONS.filter((s) => s.id === active)).map((s) => (
            <div key={s.id}>{s.render()}</div>
          ))}
        </main>
      </div>
    </div>
  );
}

function TocGroup({ title, items, active, onGo, code }: { title: string; items: { id: string; title: string }[]; active: string; onGo: (id: string) => void; code?: boolean }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 px-2 text-[12px] font-semibold uppercase tracking-wider text-[var(--muted)]">
        {code && <Code2 className="h-3 w-3" />}
        {title}
      </div>
      <ul className="flex flex-col">
        {items.map((s) => (
          <li key={s.id}>
            <button
              onClick={() => onGo(s.id)}
              className={`relative w-full rounded-[8px] px-2 py-1.5 text-left transition-colors ${
                active === s.id ? "bg-[var(--accent-lt)] font-medium text-[var(--accent-ink)]" : "text-[var(--muted)] hover:bg-[var(--line2)] hover:text-[var(--ink)]"
              }`}
            >
              {s.title}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
