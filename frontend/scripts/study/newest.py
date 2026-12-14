"""The newest real positions of the same pool that are open and in range now, for scripts/study/twins.ts to copy.

    python3 -I scripts/study/newest.py <how many> > newest.json

Opened in the last 7 days with $10,000 to $200,000 and not touched since. Newest first; nothing else decides.
"""
import importlib.util
import json
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("fetch", Path(__file__).with_name("fetch.py"))
F = importlib.util.module_from_spec(spec)
spec.loader.exec_module(F)
Q96 = 2**96


def main(count):
    head = int(F.rpc("eth_blockNumber", []), 16)
    slot0 = F.rpc("eth_call", [{"to": F.POOL, "data": "0x3850c7bd"}, "latest"])
    tick = F.signed("0x" + slot0[2 + 64 : 2 + 128])
    price = 1e12 / (F.word(slot0, 0) / Q96) ** 2
    out = []
    for m in reversed(F.logs(F.POOL, [F.MINT, F.topic(F.NFT[2:])], head - 50_400, head, 10_000)):
        usdc, weth = F.word(m["data"], 2) / 1e6, F.word(m["data"], 3) / 1e18
        lo, hi = F.signed(m["topics"][2]), F.signed(m["topics"][3])
        if not (10_000 <= usdc + weth * price <= 200_000 and lo <= tick < hi):
            continue
        logs = F.rpc("eth_getTransactionReceipt", [m["transactionHash"]])["logs"]
        minted = [x["topics"][3] for x in logs if x["address"] == F.NFT and x["topics"][0] == F.TRANSFER and x["topics"][1] == F.topic("")]
        if len(minted) != 1:
            continue
        changes = F.logs(F.NFT, [list(F.EVENTS), minted[0]], int(m["blockNumber"], 16), head, 10_000)
        if [F.EVENTS[e["topics"][0]] for e in changes] != ["inc"]:
            continue
        out.append({"id": int(minted[0], 16), "opened": int(m["blockTimestamp"], 16), "usd": round(usdc + weth * price), "tl": lo, "tu": hi, "L": str(F.word(changes[0]["data"], 0))})
        if len(out) == count:
            break
    print(json.dumps(out))


if __name__ == "__main__":
    main(int(sys.argv[1]))
