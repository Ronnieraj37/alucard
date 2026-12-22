"""Usage: .venv/bin/python scripts/study/sample_wallets.py rows.jsonl
Random sample of public Uniswap positions through the wallet check's replay (no plans): how often does the
replay match the real fees (shown) and how often is it hidden (rough) or not replayable (why)."""
import json, os, random, sys, time, traceback
API = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "api")
sys.path.insert(0, API)
for line in open(os.path.join(API, "..", ".env.local")):
    k, _, v = line.strip().partition("=")
    if k == "NEXT_PUBLIC_RPC_URL" and not os.environ.get(k):
        os.environ[k] = v.strip().strip('"')
import _lp  # noqa: E402

random.seed(20261223)  # fixed before any result is seen
OUT = sys.argv[1]
PER, TRIES = 8, 30
SEL = {"total": "0x18160ddd", "byIndex": "0x4f6ccce7", "next": "0x75794a3c", "owner": "0x6352211e"}

def call(net, to, data):
    r = _lp.rpc_all(net, [("eth_call", [{"to": to, "data": data}, "latest"])])[0]
    return r

def word(n): return hex(n)[2:].rjust(64, "0")

def sample_ids(net, v):
    if v == 3:
        total = int(call(net, net.nft3, SEL["total"]), 16)
        for _ in range(TRIES):
            i = random.randrange(int(total * 0.6), total)
            r = call(net, net.nft3, SEL["byIndex"] + word(i))
            if r and len(r) >= 66: yield int(r, 16)
    else:
        nxt = int(call(net, net.nft4, SEL["next"]), 16)
        for _ in range(TRIES):
            yield random.randrange(max(1, int(nxt * 0.6)), nxt)

with open(OUT, "a") as f:
    for name, net in _lp.NETS.items():
        for v in (3, 4):
            done = 0
            try:
                ids = list(sample_ids(net, v))
            except Exception as e:
                f.write(json.dumps({"net": name, "v": v, "error": f"sampling: {e}"}) + "\n"); f.flush(); continue
            for nid in ids:
                if done >= PER: break
                row = {"net": name, "v": v, "id": nid}
                t0 = time.time()
                try:
                    nft = net.nft3 if v == 3 else net.nft4
                    o = call(net, nft, SEL["owner"] + word(nid))
                    if not o or len(o) < 66: row["skip"] = "no owner (burned)"; f.write(json.dumps(row) + "\n"); f.flush(); continue
                    owner = "0x" + o[-40:]
                    ps = _lp.positions_of(net, owner)["positions"]
                    p = next((p for p in ps if p["id"] == str(nid) and p["v"] == v), None)
                    if not p: row["skip"] = "not in owner's list (too many positions or received long ago)"; f.write(json.dumps(row) + "\n"); f.flush(); continue
                    row |= {"open": p["open"], "pair": "/".join(p["symbols"]), "why": p.get("why")}
                    if not p.get("why"):
                        x = _lp.life(net, v, nid, p["block"], p.get("until"))
                        r = _lp.compare(x, [], _lp.HOME)
                        row |= {k: r.get(k) for k in ("why", "feeCheck", "rough", "movesLeftOut", "rows", "everySec")}
                        row["realFees"] = x.get("fees") if isinstance(x.get("fees"), (int, float)) else None
                        row["replayFees"] = r.get("replayFees")
                    done += 1
                except _lp.Unsupported as e:
                    row["why"] = str(e); done += 1
                except Exception as e:
                    row["error"] = f"{type(e).__name__}: {str(e)[:160]}"
                row["sec"] = round(time.time() - t0, 1)
                f.write(json.dumps(row, default=float) + "\n"); f.flush()
print("finished")
