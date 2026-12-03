import { Bot, Zap } from "lucide-react";
import { fmt } from "@/lib/pools";
import { type Route } from "@/lib/route";

/** One line under a strategy: who runs it. The same for both, so nobody has to learn two kinds of position. */
export default function RunsBy({ route, quote, className = "" }: { route: Route; quote?: string; className?: string }) {
  const hook = route.by === "hook";
  const exits = hook ? [route.low !== null && `below ${fmt(route.low)}`, route.high !== null && `above ${fmt(route.high)}`].filter(Boolean).join(" or ") : "";
  return (
    <div className={`flex items-start gap-1.5 text-[12.5px] leading-relaxed text-[var(--muted)] ${className}`}>
      {hook ? <Zap className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--glow)]" /> : <Bot className="mt-[3px] h-3.5 w-3.5 shrink-0" />}
      <span>
        <b className="font-semibold text-[var(--ink2)]">{hook ? "Runs inside swaps, no keeper fee." : "Runs through keepers."}</b>{" "}
        {hook ? `Exits ${exits} ${quote ?? ""}; the tokens then wait here for you to collect.` : route.why && `${route.why[0].toUpperCase()}${route.why.slice(1)}.`}
      </span>
    </div>
  );
}
