"""Real LP positions: every NFT position opened in mainnet's ETH/USDC 0.05% v3 pool during the recorded swap history, with
its later changes. Reads public event logs only. Step 1 of 3 (README.md); about 20 minutes.

    python3 -I scripts/study/fetch.py <out.json> [from-block to-block]
"""
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

RPC = "https://gateway.tenderly.co/public/mainnet"
POOL = "0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640"
NFT = "0xc36442b4a4522e871399cd717abdd847ab11fe88"  # Uniswap's v3 position manager
FROM, TO = 24_809_736, 26_115_257  # the blocks of the recorded swaps, 5 April to 3 October 2026
MINT = "0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde"  # the pool's
TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
EVENTS = {  # the position manager's
    "0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f": "inc",
    "0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4": "dec",
    "0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01": "col",
}
INC = next(iter(EVENTS))
topic = lambda x: "0x" + x.zfill(64)


def rpc(method, params):
    err = None
    for k in range(8):
        try:
            body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
            q = urllib.request.Request(RPC, body, {"content-type": "application/json", "user-agent": "Mozilla/5.0"})
            r = json.load(urllib.request.urlopen(q, timeout=60))
            if "result" in r:
                return r["result"]
            err = r.get("error")
        except OSError as e:
            err = repr(e)
        time.sleep(min(20, 1.5 * 2**k))
    raise SystemExit(f"{method}: {err}")


SPAN = 1500  # blocks per request: the most this public node answers without a key


def logs(address, topics, a, b):
    spans = [(x, min(x + SPAN - 1, b)) for x in range(a, b + 1, SPAN)]
    one = lambda r: rpc("eth_getLogs", [{"address": address, "topics": topics, "fromBlock": hex(r[0]), "toBlock": hex(r[1])}])
    with ThreadPoolExecutor(4) as ex:
        return [x for page in ex.map(one, spans) for x in page]


def word(data, i):
    return int(data[2 + 64 * i : 66 + 64 * i], 16)


def signed(t):
    v = int(t, 16)
    return v - (1 << 256) if v >> 255 else v


def main(out, a=FROM, b=TO):
    mints = logs(POOL, [MINT, topic(NFT[2:])], a, b)
    # a rough floor to save requests (USDC is token0, WETH token1); replay.py applies the real one
    big = [m for m in mints if word(m["data"], 2) / 1e6 + word(m["data"], 3) / 1e18 * 1400 >= 5000]
    time_of = {m["transactionHash"]: int(m["blockTimestamp"], 16) for m in big}
    print(len(mints), "additions,", len(big), "over about $5,000", flush=True)
    with ThreadPoolExecutor(6) as ex:
        receipts = list(ex.map(lambda h: rpc("eth_getTransactionReceipt", [h]), sorted(time_of)))
    positions = {}
    for r in receipts:
        ls = r["logs"]
        new = {x["topics"][3] for x in ls if x["address"] == NFT and x["topics"][0] == TRANSFER and x["topics"][1] == topic("")}
        for i, x in enumerate(ls):
            if x["address"] != POOL or x["topics"][0] != MINT:
                continue
            inc = next((y for y in ls[i + 1 :] if y["address"] == NFT and y["topics"][0] == INC), None)
            if inc and inc["topics"][1] in new:
                positions[int(inc["topics"][1], 16)] = {
                    "t": time_of[r["transactionHash"]], "tx": r["transactionHash"],
                    "tl": signed(x["topics"][2]), "tu": signed(x["topics"][3]),
                    "L": str(word(inc["data"], 0)), "a0": word(inc["data"], 1) / 1e6, "a1": word(inc["data"], 2) / 1e18,
                }
    print(len(positions), "of them new positions", flush=True)
    ids = list(positions)
    for k in range(0, len(ids), 500):
        for e in logs(NFT, [list(EVENTS), [topic(hex(i)[2:]) for i in ids[k : k + 500]]], a, b):
            positions[int(e["topics"][1], 16)].setdefault("ev", []).append({
                "k": EVENTS[e["topics"][0]], "b": int(e["blockNumber"], 16), "t": int(e["blockTimestamp"], 16),
                "tx": e["transactionHash"], "d": [str(word(e["data"], i)) for i in range(3)],
            })
    with open(out, "w") as f:
        json.dump(positions, f)
    print("saved", out)


if __name__ == "__main__":
    main(sys.argv[1], *map(int, sys.argv[2:4]))
