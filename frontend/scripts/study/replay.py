"""Replays every real position that fits the selection below, as it was and with each rule. Step 3 of 3 (README.md).

    .venv/bin/python scripts/study/replay.py <positions.json> <rules.json> lib/study.json

The selection was fixed before any result was looked at, and every position that fits is in the answer.
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "api"))
import _engine as E  # noqa: E402

MIN_USD, MIN_DAYS, DAY = 10_000, 3, 86_400


def pick(positions, s):
    """Opened in range with $10,000 or more, never resized, closed in one go or still open, held at least 3 days."""
    last = float(s.ts[-1])
    out, skipped = [], {}

    def skip(why):
        skipped[why] = skipped.get(why, 0) + 1

    for i, p in positions.items():
        at = max(int(np.searchsorted(s.ts, p["t"], side="right")) - 1, 0)
        usd = p["a0"] + p["a1"] * float(s.price(float(s.sp1[at])))
        ev = p.get("ev", [])
        added = [e for e in ev if e["k"] == "inc" and e["tx"] != p["tx"]]
        taken = [e for e in ev if e["k"] == "dec" and int(e["d"][0]) > 0]
        end = taken[0]["t"] if taken else last
        if usd < MIN_USD:
            skip("under $10,000")
        elif not p["tl"] <= int(s.tick[at]) < p["tu"]:
            skip("out of range when opened")
        elif added or len(taken) > 1 or (taken and taken[0]["d"][0] != p["L"]):
            skip("size changed later")
        elif end - p["t"] < MIN_DAYS * DAY:
            skip("held under 3 days")
        else:
            out.append((int(i), p, usd, end, taken[0] if taken else None, ev))
    return out, skipped


def main(positions_file, rules_file, out_file):
    s = E.load("eth_usdc_005")
    rules = json.load(open(rules_file))
    picked, skipped = pick(json.load(open(positions_file)), s)
    rows, ratios, refused, by_path = [], [], {n: 0 for n in rules}, {}
    for i, p, usd, end, taken, ev in picked:
        base = dict(
            pool="eth_usdc_005", start=p["t"], days=(end - p["t"]) / DAY, ticks=[p["tl"], p["tu"]], liquidity=p["L"],
            depositUsd=usd, gasUsdPerM=2, slippagePct=1, delaySec=12, baseIs0=False, homeIndex=0, spacing=10,
        )
        got, runs, r = [], [], None
        for n, words in rules.items():
            r = E.run({**base, "order": words})
            got.append(round(100 * (r["rules"]["final"] / r["deposit"] - 1), 2))
            runs.append(r["rules"]["runs"])
            refused[n] += r["rules"]["refused"] > 0
        pct = lambda k: round(100 * (r[k]["final"] / r["deposit"] - 1), 2)
        rows.append([i, round(usd), int(p["t"]), round((end - p["t"]) / DAY, 1), int(taken is None), round(r["range"]["lo"]), round(r["range"]["hi"]), pct("noRules"), pct("hold"), got, runs])
        by_path.setdefault(r["path"], []).append([rows[-1][7], rows[-1][8], *got])  # where the price went, seen from the range
        if taken:  # what the owner really collected, less the deposit that came back
            cols = [e for e in ev if e["k"] == "col"]
            real = sum(int(e["d"][1]) for e in cols) / 1e6 - int(taken["d"][1]) / 1e6
            real += (sum(int(e["d"][2]) for e in cols) - int(taken["d"][2])) / 1e18 * r["endPrice"]
            if real > 20:
                ratios.append(r["noRules"]["fees"] / real)
    rows.sort(key=lambda r: -r[2])

    alone = np.array([r[7] for r in rows])

    def stats(name, v):
        v = np.array(v)
        d = v - alone
        return dict(id=name, p=[round(float(x), 2) for x in np.percentile(v, [5, 25, 50, 75, 95])], worst=round(float(v.min()), 2),
                    better=int((d > 0.1).sum()), worse=int((d < -0.1).sum()))

    paths = [
        dict(path=k, count=len(by_path[k]), mean=dict(zip(["alone", "hold", *rules], np.mean(by_path[k], axis=0).round(2).tolist())))
        for k in ("above", "inside", "returned", "below") if k in by_path
    ]
    out = dict(
        from_=int(s.ts[0]), to=int(s.ts[-1]), picked=len(rows), skipped=skipped,
        check=dict(n=len(ratios), median=round(float(np.median(ratios)), 3), within5=int(sum(abs(x - 1) <= 0.05 for x in ratios))),
        stats=[stats("alone", alone), stats("hold", [r[8] for r in rows])] + [stats(n, [r[9][k] for r in rows]) for k, n in enumerate(rules)],
        rules=list(rules), paths=paths, rows=rows,
    )
    json.dump(out, open(out_file, "w"), separators=(",", ":"))
    print({k: v for k, v in out.items() if k != "rows"}, "refused at least once:", refused)


if __name__ == "__main__":
    main(*sys.argv[1:4])
