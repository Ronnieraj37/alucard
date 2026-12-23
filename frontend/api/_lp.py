"""A wallet's real Uniswap positions on Ethereum, Base and Arbitrum: which ones it has had, what each really earned, and what each
would have done with a plan. Read from the chain at past blocks (eth_call on an archive node), for any v3 or v4 pool.

How a position's life is rebuilt. Between the block it was opened and the block it was closed (or now), up to
MAX_ROWS evenly spaced blocks are read, plus the exact blocks where its size changed. At each: the pool's price, its
liquidity, its two fee counters (all fees per unit of liquidity, since the pool began), the same counters inside the
position's own range, and the position's size. So:
  * what it really earned is exact: its size x the growth of the counter inside its range
  * a plan runs on the same prices and the same counters, through the same engine as every replay (_engine.py), which
    runs the words the contract would get. While its range holds the price it earns what the pool's counter grew by
  * the same replay without a plan must earn what the position really earned. `feeCheck` says how close it came

Only the standard library and numpy.
"""
from __future__ import annotations

import http.client
import json
import math
import os
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace

import numpy as np

import _engine as E

HOME = 0x7E5F  # the made-up pool index lib/wallet.ts gives a position's pool
MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11"


@dataclass(frozen=True)
class Net:
    """One network Uniswap runs on: its contracts (checked against each other on chain) and the free nodes that keep old blocks."""
    name: str
    alchemy: str
    nodes: tuple
    nft3: str
    factory3: str
    nft4: str
    view4: str
    eth_usd: str  # Chainlink
    btc_usd: str
    multicall_block: int
    min_gwei: float = 0.0


NETS = {
    "ethereum": Net("Ethereum", "eth-mainnet", ("https://eth-mainnet.public.blastapi.io", "https://rpc.mevblocker.io"),
                    "0xc36442b4a4522e871399cd717abdd847ab11fe88", "0x1f98431c8ad98523631ae4a59f267346ea31f984",
                    "0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e", "0x7ffe42c4a5deea5b0fec41c94c136cf115597227",
                    "0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419", "0xf4030086522a5beea4988f8ca5b36dbc97bee88c", 14_353_601),
    # on these two most of what a transaction costs is not in the base fee, so gas is counted at a little more than it
    "base": Net("Base", "base-mainnet", ("https://base-mainnet.public.blastapi.io",),
                "0x03a520b32c04bf3beef7beb72e919cf822ed34f1", "0x33128a8fc17869897dce68ed026d694621f6fdfd",
                "0x7c5f5a4bbd8fd63184577525326123b519429bdc", "0xa3c0c9b65bad0b08107aa264b0f3db444b867a71",
                "0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70", "0x64c911996d3c6ac71f9b455b1e8e7266bcbd848f", 5_022, 0.02),
    "arbitrum": Net("Arbitrum", "arb-mainnet", ("https://arbitrum-one.public.blastapi.io",),
                    "0xc36442b4a4522e871399cd717abdd847ab11fe88", "0x1f98431c8ad98523631ae4a59f267346ea31f984",
                    "0xd88f38f930b7952f2db2432cb002e7abbf3dd869", "0x76fd297e2d437cd7f76d50f01afe6160f86e9990",
                    "0x639fe6ab55c921f74e7fac1ee960c0b6293ba612", "0x6ce185860a4963106506c203335a2910413708e9", 7_654_707, 0.02),
}
ETHS = {"0x" + "0" * 40, "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "0x4200000000000000000000000000000000000006", "0x82af49447d8a07e3bd95bd0d56f35241523fbab1"}
BTCS = {"0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf", "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f"}
USDS = {"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "0xdac17f958d2ee523a2206206994597c13d831ec7", "0x6b175474e89094c44da98b954eedeac495271d0f",
        "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca", "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2",
        "0xaf88d065e77c8cc2239327c5edb3a432268e5831", "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8", "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9"}
MAX_ROWS, MIN_ROWS = 4_000, 600
MAX_POSITIONS = 40
BATCH = 100
Q128, M256 = 1 << 128, 1 << 256


class Unsupported(ValueError):
    """A position that cannot be replayed honestly: the reason is shown to the visitor."""


# ---------------------------------------------------------------- reading the chain

def _alchemy(net: Net) -> str | None:
    """The project's own node, pointed at this network. It alone can list what a wallet was ever sent."""
    sep = os.environ.get("RPC_URL") or os.environ.get("NEXT_PUBLIC_RPC_URL") or ""
    return sep.replace("eth-sepolia", net.alchemy) if "eth-sepolia.g.alchemy.com" in sep else None


def _post(url: str, body: object, timeout: float = 6) -> object:
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json", "user-agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def _batch(net: Net, calls: list[tuple[str, list]]) -> list:
    """JSON-RPC calls in one request, moving to the next node when one fails. A call that reverts gives None."""
    out: list = [None] * len(calls)
    todo = list(range(len(calls)))
    own = _alchemy(net)
    # a node of our own choosing for this network (ETHEREUM_ARCHIVE_RPC, BASE_ARCHIVE_RPC, ARBITRUM_ARCHIVE_RPC) goes first
    paid = os.environ.get(f"{net.name.upper()}_ARCHIVE_RPC")
    nodes = [x for x in (paid, *net.nodes, own) if x]
    for attempt in range(9):
        # the free nodes first; our own one, which allows few calls a second, takes every other turn once one fails.
        # A node that says "too many" is given a moment, longer each time
        url = nodes[0] if attempt == 0 else nodes[attempt % len(nodes)]
        try:
            res = _post(url, [{"jsonrpc": "2.0", "id": i, "method": calls[i][0], "params": calls[i][1]} for i in todo], 4 if attempt < 2 else 10)
        except (OSError, ValueError, http.client.HTTPException):  # a node that hangs up half way is like one that fails
            res = None
        if isinstance(res, list):
            again = []
            by = {x.get("id"): x for x in res if isinstance(x, dict)}
            for i in todo:
                x = by.get(i, {})
                if "result" in x:
                    out[i] = x["result"]
                elif "revert" not in str(x.get("error", "")).lower() and "execution" not in str(x.get("error", "")).lower():
                    again.append(i)
            todo = again
            if not todo:
                return out
        time.sleep(min(3.0, 0.3 * 2**attempt))
    raise RuntimeError(f"{net.name} could not be read just now")


def rpc_all(net: Net, calls: list[tuple[str, list]]) -> list:
    parts = [calls[i : i + BATCH] for i in range(0, len(calls), BATCH)]
    with ThreadPoolExecutor(8) as ex:
        return [x for part in ex.map(lambda p: _batch(net, p), parts) for x in part]


w = lambda x: format(x % M256, "064x")  # noqa: E731
ad = lambda a: a.lower().replace("0x", "").rjust(64, "0")  # noqa: E731
words = lambda h: [int(h[i : i + 64], 16) for i in range(0, len(h) - len(h) % 64, 64)]  # noqa: E731
signed = lambda x: x - M256 if x >> 255 else x  # noqa: E731
s24 = lambda x: (x & 0xFFFFFF) - (1 << 24) if x & 0x800000 else x & 0xFFFFFF  # noqa: E731


def eth_call(to: str, data: str, block: int | str = "latest") -> tuple[str, list]:
    return "eth_call", [{"to": to, "data": "0x" + data}, hex(block) if isinstance(block, int) else block]


def _agg(calls: list[tuple[str, str]]) -> str:
    heads, tails, off = [], [], 32 * len(calls)
    for to, data in calls:
        n = len(data) // 2
        enc = ad(to) + w(1) + w(96) + w(n) + data + "00" * ((32 - n % 32) % 32)
        heads.append(w(off))
        tails.append(enc)
        off += len(enc) // 2
    return "82ad56cb" + w(32) + w(len(calls)) + "".join(heads) + "".join(tails)


def _unagg(h: str | None, n: int) -> list[str | None]:
    if not h or len(h) < 130:
        return [None] * n
    b = h[2:]
    at = lambda p: int(b[2 * p : 2 * p + 64], 16)  # noqa: E731
    base = at(0) + 32
    out = []
    for i in range(n):
        p = base + at(base + 32 * i)
        q = p + at(p + 32)
        ln = at(q)
        out.append(b[2 * (q + 32) : 2 * (q + 32 + ln)] if at(p) and ln else None)
    return out


def many(net: Net, calls: list[tuple[str, str]], blocks: list[int]) -> list[list[str | None]]:
    """Every one of `calls` at every one of `blocks`: one list per block."""
    new = [b for b in blocks if b >= net.multicall_block]
    old = [b for b in blocks if b < net.multicall_block]  # before Multicall3 existed: one by one
    got = {b: _unagg(h, len(calls)) for b, h in zip(new, rpc_all(net, [eth_call(MULTICALL, _agg(calls), b) for b in new]))}
    if old:
        flat = rpc_all(net, [eth_call(to, data, b) for b in old for to, data in calls])
        for k, b in enumerate(old):
            got[b] = [x[2:] if x and len(x) > 2 else None for x in flat[k * len(calls) : (k + 1) * len(calls)]]
    return [got[b] for b in blocks]


def keccak(data: bytes) -> bytes:
    """Keccak-256 (hashlib has only the later SHA-3 padding). For a v4 pool's id."""
    rot = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]]
    mask = (1 << 64) - 1
    rol = lambda x, n: ((x << n) | (x >> (64 - n))) & mask if n else x  # noqa: E731
    data = bytearray(data) + b"\x01"
    data += b"\x00" * (-len(data) % 136)
    data[-1] |= 0x80
    a = [[0] * 5 for _ in range(5)]
    for off in range(0, len(data), 136):
        for i in range(17):
            a[i % 5][i // 5] ^= int.from_bytes(data[off + 8 * i : off + 8 * i + 8], "little")
        r = 1
        for _ in range(24):
            c = [a[x][0] ^ a[x][1] ^ a[x][2] ^ a[x][3] ^ a[x][4] for x in range(5)]
            d = [c[(x - 1) % 5] ^ rol(c[(x + 1) % 5], 1) for x in range(5)]
            a = [[a[x][y] ^ d[x] for y in range(5)] for x in range(5)]
            b = [[0] * 5 for _ in range(5)]
            for x in range(5):
                for y in range(5):
                    b[y][(2 * x + 3 * y) % 5] = rol(a[x][y], rot[x][y])
            a = [[b[x][y] ^ (~b[(x + 1) % 5][y] & b[(x + 2) % 5][y]) for y in range(5)] for x in range(5)]
            for j in range(7):
                r = ((r << 1) ^ ((r >> 7) * 0x71)) % 256
                if r & 2:
                    a[0][0] ^= 1 << ((1 << j) - 1)
    return b"".join(a[i % 5][i // 5].to_bytes(8, "little") for i in range(4))


# ---------------------------------------------------------------- which positions

def _received(net: Net, wallet: str, pin: tuple[int, int] | None = None) -> tuple[list[dict], bool]:
    """Every position NFT this wallet was ever sent, newest first: {v, id, block, time}; and whether there were more.
    `pin` (v, id), a position the visitor came for: looked for further back and put first, so it is never cut off."""
    url = _alchemy(net)
    if not url:
        raise RuntimeError("This server has no node that can list a wallet's positions")
    def ask(side: str, page: str | None = None) -> dict:
        q = {"fromBlock": "0x0", "toBlock": "latest", side: wallet, "contractAddresses": [net.nft3, net.nft4], "category": ["erc721"], "order": "desc", "maxCount": hex(1000 if side == "fromAddress" or page else 200)}
        if page:
            q["pageKey"] = page
        for k in range(5):
            try:
                res = _post(url, {"jsonrpc": "2.0", "id": 1, "method": "alchemy_getAssetTransfers", "params": [q]}, 20)
                if isinstance(res, dict) and "result" in res:
                    return res["result"]
            except (OSError, ValueError, http.client.HTTPException):
                pass
            time.sleep(0.5 * 2**k)
        raise RuntimeError("The list of positions could not be read just now")

    got, sent = ask("toAddress"), ask("fromAddress")
    key = lambda t: (4 if t["rawContract"]["address"].lower() == net.nft4 else 3, int(t["erc721TokenId"] or t["tokenId"], 16))  # noqa: E731
    gone: dict = {}
    for t in sent["transfers"]:
        gone.setdefault(key(t), []).append(int(t["blockNum"], 16))
    seen, out = set(), []
    for t in got["transfers"]:
        v, nid = key(t)
        if (v, nid) in seen:
            continue
        seen.add((v, nid))
        b = int(t["blockNum"], 16)
        # it is this wallet's until it sends it on: what happens after that is someone else's
        until = min((x for x in gone.get((v, nid), []) if x > b), default=None)
        out.append({"v": v, "id": nid, "block": b, "until": until, "minted": int(t["from"], 16) == 0})
    more = len(out) > MAX_POSITIONS or bool(got.get("pageKey"))
    if pin and pin not in seen:
        # further back, a few pages at most: wallets with thousands of positions are apps, not the LPs this is for
        page = got.get("pageKey")
        for _ in range(5):
            if not page:
                break
            older = ask("toAddress", page)
            hit = next((t for t in older["transfers"] if key(t) == pin), None)
            if hit:
                # the wallet holds it now, so its newest arrival is the one that counts and it was not sent on since
                out.append({"v": pin[0], "id": pin[1], "block": int(hit["blockNum"], 16), "until": None, "minted": int(hit["from"], 16) == 0})
                break
            page = older.get("pageKey")
    out.sort(key=lambda p: (p["v"], p["id"]) != pin)  # stable: the pinned one first, the rest newest first
    return out[:MAX_POSITIONS], more


def _text(h: str | None) -> str:
    if not h:
        return "?"
    b = bytes.fromhex(h)
    if len(b) == 32:
        return b.rstrip(b"\0").decode("utf-8", "replace")
    n = int.from_bytes(b[32:64], "big")
    return b[64 : 64 + min(n, 32)].decode("utf-8", "replace")


def _tokens(net: Net, addresses: set[str]) -> dict[str, dict]:
    todo = [a for a in addresses if int(a, 16)]
    out = {"0x" + "0" * 40: {"symbol": "ETH", "decimals": 18}}
    if todo:
        r = many(net, [c for a in todo for c in ((a, "95d89b41"), (a, "313ce567"))], [_head(net) - 5])[0]
        for i, a in enumerate(todo):
            sym = "".join(ch for ch in _text(r[2 * i]) if ch.isprintable())[:12] or "?"
            dec = int(r[2 * i + 1][:64], 16) if r[2 * i + 1] else None
            out[a] = {"symbol": sym, "decimals": dec if dec is not None and dec <= 36 else None}  # unknown: not compared
    return out


def _head(net: Net) -> int:
    return int(_batch(net, [("eth_blockNumber", [])])[0], 16)


def _describe(net: Net, found: list[dict]) -> list[dict]:
    """Pool, range and tokens of each position, read at the block it arrived in (a closed one may be gone since)."""
    info = rpc_all(net, [eth_call(net.nft3 if p["v"] == 3 else net.nft4, ("99fbab88" if p["v"] == 3 else "7ba03aad") + w(p["id"]), p["block"]) for p in found])
    good = []
    for p, h in zip(found, info):
        if not h or len(h) < 66:
            continue
        x = words(h[2:])
        if p["v"] == 3:
            p.update(t0="0x" + format(x[2], "040x"), t1="0x" + format(x[3], "040x"), fee=x[4], tl=s24(x[5]), tu=s24(x[6]), spacing={100: 1, 500: 10, 3000: 60, 10000: 200}.get(x[4], 1), hooks=0)
        else:
            if not x[3]:
                continue
            p.update(t0="0x" + format(x[0], "040x"), t1="0x" + format(x[1], "040x"), fee=x[2], spacing=s24(x[3]), hooks=x[4], tl=s24(x[5] >> 8), tu=s24(x[5] >> 32))
            p["pool"] = "0x" + keccak(bytes.fromhex(h[2 : 2 + 5 * 64])).hex()
        good.append(p)
    v3 = [p for p in good if p["v"] == 3]
    for p, h in zip(v3, rpc_all(net, [eth_call(net.factory3, "1698ee82" + ad(p["t0"]) + ad(p["t1"]) + w(p["fee"])) for p in v3])):
        p["pool"] = "0x" + h[-40:]
    # the spacing from the pool itself: a network can add fee tiers beyond the usual four
    for p, h in zip(v3, rpc_all(net, [eth_call(p["pool"], "d0c93a7c", p["block"]) for p in v3])):
        if h and len(h) >= 66:
            p["spacing"] = s24(int(h[2:66], 16))
    toks = _tokens(net, {p[k] for p in good for k in ("t0", "t1")})
    for p in good:
        p["s0"], p["d0"] = toks[p["t0"]]["symbol"], toks[p["t0"]]["decimals"]
        p["s1"], p["d1"] = toks[p["t1"]]["symbol"], toks[p["t1"]]["decimals"]
    return good


def _money(a: str) -> str | None:
    return "usd" if a in USDS else "eth" if a in ETHS else "btc" if a in BTCS else None


def base_is0(p: dict) -> bool:
    """Whether token0 is the one people price ("1 ETH = x USDC"): the other one is the money it is priced in."""
    rank = {"usd": 0, "eth": 1, "btc": 2, None: 3}
    return rank[_money(p["t0"])] > rank[_money(p["t1"])]


MAX_FEE = 30_000  # 3% a swap: legitimate pools stay far below; above it are mostly pools made to catch swaps


def _unsupported(p: dict) -> str | None:
    if p["d0"] is None or p["d1"] is None:
        return "One of its tokens does not say how many decimals it has."
    if not _money(p["t0"]) and not _money(p["t1"]):
        return "Neither token is a dollar, ETH or BTC, so it has no reliable dollar price."
    if p["fee"] & 0x800000:
        return "Its pool's fee changes from swap to swap, which the replay cannot follow yet."
    if p["fee"] > MAX_FEE:
        return f"Its pool charges {p['fee'] / 10_000:g}% a swap, far above normal pools (at most 1% on Uniswap v3), so it is not compared."
    if p["hooks"] & 0b1111:  # the four permissions that let a hook change what a swap or a deposit moves
        return "Its pool's hook changes what swaps and deposits move."
    return None


def _size_call(net: Net, p: dict) -> tuple[str, str]:
    return (net.nft3, "99fbab88" + w(p["id"])) if p["v"] == 3 else (net.nft4, "1efeed33" + w(p["id"]))


def _size(p: dict, h: str | None) -> int:
    if not h:
        return 0
    x = words(h)
    return x[7] if p["v"] == 3 else x[0]


def _tick_call(net: Net, p: dict) -> tuple[str, str]:
    return (p["pool"], "3850c7bd") if p["v"] == 3 else (net.view4, "c815641c" + p["pool"][2:])


def positions_of(net: Net, wallet: str, pin: tuple[int, int] | None = None) -> dict:
    """The positions of a wallet, newest first, each with what a browser needs to make plans for it."""
    found, more = _received(net, wallet.lower(), pin)
    ps = _describe(net, found)
    head = _head(net) - 5
    now = rpc_all(net, [eth_call(*_size_call(net, p), min(head, (p.get("until") or head + 1) - 1)) for p in ps])
    then = rpc_all(net, [eth_call(*_tick_call(net, p), p["block"]) for p in ps])
    first = rpc_all(net, [eth_call(*_size_call(net, p), p["block"]) for p in ps])
    when = rpc_all(net, [("eth_getBlockByNumber", [hex(p["block"]), False]) for p in ps])
    out = []
    for p, a, b, c, d in zip(ps, now, then, when, first):
        why = _unsupported(p)
        if not _size(p, (a or "0x")[2:]) and not _size(p, (d or "0x")[2:]):
            why = "It was already closed when it reached this wallet."
        if p.get("until") and p["until"] <= p["block"] + 1:
            why = "It left this wallet straight away."
        if not b or len(b) < 130:
            why = why or "Its pool could not be read at the time it was opened."
        elif not why and not p["tl"] <= s24(words(b[2:])[1]) < p["tu"]:
            # all one token, waiting for the price to come to it: an order to swap at a price, which a plan does not improve on
            why = "It was opened outside its range, as an order to swap at a price."
        out.append({
            "v": p["v"], "id": str(p["id"]), "block": p["block"], "until": p.get("until"), "opened": int(c["timestamp"], 16), "open": _size(p, a[2:] if a else None) > 0,
            "symbols": [p["s0"].replace("WETH", "ETH"), p["s1"].replace("WETH", "ETH")], "decimals": [p["d0"], p["d1"]], "baseIs0": base_is0(p),
            "fee": p["fee"] & 0x7FFFFF, "spacing": p["spacing"], "ticks": [p["tl"], p["tu"]], "tick": s24(words(b[2:])[1]) if b and len(b) >= 130 else 0,
            "dollars": _money(p["t0"]) == "usd" and _money(p["t1"]) == "usd", "why": why,
        })
    return {"positions": out, "more": more}


# ---------------------------------------------------------------- one position's life

def _changes(net: Net, p: dict, blocks: list[int], sizes: list[int]) -> list[int]:
    """The exact blocks where the position's size changed: each gap with a change in it is searched 100 blocks at a time."""
    gaps = [(a, b, x, y) for a, b, x, y in zip(blocks, blocks[1:], sizes, sizes[1:]) if x != y]
    found = []
    to, data = _size_call(net, p)
    while gaps:
        asks, spans = [], []
        for a, b, x, y in gaps:
            pts = sorted({a + (b - a) * k // 50 for k in range(1, 50)} - {a, b})
            spans.append((a, b, x, y, pts))
            asks += [eth_call(to, data, q) for q in pts]
        got = iter(rpc_all(net, asks))
        gaps = []
        for a, b, x, y, pts in spans:
            seq = [(a, x)] + [(q, _size(p, (h or "0x")[2:])) for q, h in zip(pts, [next(got) for _ in pts])] + [(b, y)]
            for (a1, x1), (b1, y1) in zip(seq, seq[1:]):
                if x1 != y1:
                    (found.append(b1) if b1 - a1 == 1 else gaps.append((a1, b1, x1, y1)))
    return sorted(found)


def life(net: Net, v: int, nid: int, block: int, until: int | None = None) -> dict:
    """Everything about one position from `block` (when it reached the wallet) to its end, or to the block before
    `until`, when the wallet sent it on, as rows in time. Sent on while open counts as taken out then, at that price."""
    ps = _describe(net, [{"v": v, "id": nid, "block": block}])
    if not ps:
        raise Unsupported("This position could not be found.")
    p = ps[0]
    why = _unsupported(p)
    if why:
        raise Unsupported(why)
    head = _head(net) - 5
    if until:
        head = min(head, until - 1)

    # when it ended: its size now and on the way, then the exact blocks
    coarse = sorted({block + (head - block) * k // 400 for k in range(401)})
    sizes = [_size(p, (h or "0x")[2:]) for h in rpc_all(net, [eth_call(*_size_call(net, p), b) for b in coarse])]
    if not any(sizes):  # opened and closed between two looks: look closer, near its start
        coarse = sorted({block + k * k for k in range(0, 400) if block + k * k <= head})
        sizes = [_size(p, (h or "0x")[2:]) for h in rpc_all(net, [eth_call(*_size_call(net, p), b) for b in coarse])]
    changes = _changes(net, p, coarse, sizes)
    last = next((i for i in range(len(sizes) - 1, -1, -1) if sizes[i]), None)
    if last is None:
        raise Unsupported("It was open for too short a time to compare.")
    is_open = sizes[-1] > 0 and not until  # sent on while open: for this wallet it ended there
    # still in it at the last look (open, or sent on while open): it ends there; otherwise at the block it was emptied
    end = head if sizes[-1] > 0 else max((c for c in changes if c > coarse[last]), default=coarse[min(last + 1, len(coarse) - 1)])

    t0, t1 = (int(b["timestamp"], 16) for b in rpc_all(net, [("eth_getBlockByNumber", [hex(q), False]) for q in (block, end)]))
    rows = min(MAX_ROWS, max(MIN_ROWS, (t1 - t0) // 900))  # every 15 minutes while that is possible
    exact = {b for c in changes if block < c <= end for b in (c - 1, c)}
    blocks = sorted({block + (end - block) * k // rows for k in range(rows + 1)} | exact | {block, end})

    if v == 3:
        pool = p["pool"]
        calls = [(pool, "3850c7bd"), (pool, "1a686502"), (pool, "f3058399"), (pool, "46141319"),
                 (pool, "f30dba93" + w(p["tl"])), (pool, "f30dba93" + w(p["tu"]))]
    else:
        pid = p["pool"][2:]
        calls = [(net.view4, "c815641c" + pid), (net.view4, "fa6793d5" + pid), (net.view4, "9ec538c8" + pid), (net.view4, "53e9c1fb" + pid + w(p["tl"]) + w(p["tu"]))]
    calls += [_size_call(net, p), (net.eth_usd, "50d25bcd"), (net.btc_usd, "50d25bcd"), (MULTICALL, "0f28c97d")]
    got = dict(zip(blocks, many(net, calls, blocks)))
    # a change of size between two of these rows that the first search missed (money in and out again between two of its
    # looks): find its exact block too, and read either side of it
    for _ in range(2):
        seq = [(b, _size(p, got[b][-4])) for b in blocks]
        gaps = [(a, b, x, y) for (a, x), (b, y) in zip(seq, seq[1:]) if x != y and b - a > 1]
        if not gaps:
            break
        more = sorted({q for a, b, x, y in gaps for c in _changes(net, p, [a, b], [x, y]) for q in (c - 1, c)} - set(blocks))
        got |= dict(zip(more, many(net, calls, more)))
        blocks = sorted(got)
    got = [got[b] for b in blocks]

    n = len(blocks)
    sp, liq, size, quote, ts = (np.zeros(n) for _ in range(5))
    ticks = np.zeros(n, dtype=np.int64)
    glob, inside, sizes_exact = [], [], []
    money = _money(p["t1"] if base_is0(p) else p["t0"])
    for i, r in enumerate(got):
        if not r[0]:
            raise RuntimeError("Part of the pool's history could not be read")
        x = words(r[0])
        tick = s24(x[1])
        ticks[i] = tick
        sp[i] = x[0] / 2**96
        liq[i] = words(r[1])[0] if r[1] else 0
        if v == 3:
            g = (words(r[2])[0], words(r[3])[0])
            lo, hi = (words(h) if h else [0] * 8 for h in r[4:6])
            ins = []
            for k in (0, 1):
                below = lo[2 + k] if tick >= p["tl"] else (g[k] - lo[2 + k]) % M256
                above = hi[2 + k] if tick < p["tu"] else (g[k] - hi[2 + k]) % M256
                ins.append((g[k] - below - above) % M256)
        else:
            g, ins = tuple(words(r[2])[:2]), words(r[3])[:2]
        glob.append(g)
        inside.append(ins)
        sizes_exact.append(_size(p, r[-4]))
        size[i] = sizes_exact[-1]
        quote[i] = 1.0 if money == "usd" else words(r[-3 if money == "eth" else -2])[0] / 1e8
        ts[i] = words(r[-1])[0] if r[-1] else 0
    if not ts.all():  # before Multicall3: the time of a few blocks, and even steps between them
        at = [i for i in range(n) if not ts[i]]
        pick = sorted({at[k * (len(at) - 1) // 60] for k in range(61)})
        for i, b in zip(pick, rpc_all(net, [("eth_getBlockByNumber", [hex(blocks[i]), False]) for i in pick])):
            ts[i] = int(b["timestamp"], 16)
        known = [i for i in range(n) if ts[i]]
        ts = np.interp(blocks, [blocks[i] for i in known], ts[known])
    if min(quote) <= 0:
        raise Unsupported("There is no dollar price for part of its life.")

    step = lambda a, b: ((b - a) % M256)  # noqa: E731
    small = lambda x: 0.0 if x > M256 // 2 else x / Q128  # noqa: E731  a counter cannot go back: a tick cleared between two rows
    # the step that closes it counts nothing (below): the replays get no fees for it either
    g0, g1 = (np.array([0.0] + [small(step(glob[i - 1][k], glob[i][k])) if sizes_exact[i] or not sizes_exact[i - 1] else 0.0 for i in range(1, n)]) for k in (0, 1))
    # what it really earned in each step: its size at the step's start x the growth inside its range. The two looks on
    # either side of a change are one block apart, so no step spans a change. The step that closes it counts nothing:
    # closing can erase the range's own marks in the pool, and the counter read without them means nothing
    e0, e1 = (np.array([0.0] + [sizes_exact[i - 1] * small(step(inside[i - 1][k], inside[i][k])) if sizes_exact[i - 1] and sizes_exact[i] else 0.0 for i in range(1, n)]) for k in (0, 1))
    # the growth inside its own range for one unit of liquidity: what any plan that keeps this range earns, exactly
    i0, i1 = (np.array([0.0] + [small(step(inside[i - 1][k], inside[i][k])) if sizes_exact[i] or not sizes_exact[i - 1] else 0.0 for i in range(1, n)]) for k in (0, 1))
    # what gas cost at the time, in dollars for a million units: plans pay it
    at = sorted({k * (n - 1) // 80 for k in range(81)})
    heads = rpc_all(net, [("eth_getBlockByNumber", [hex(blocks[i]), False]) for i in at])
    gwei = np.interp(np.arange(n), at, [int(b.get("baseFeePerGas") or hex(40 * 10**9), 16) / 1e9 for b in heads])
    eth = np.array([words(r[-3])[0] / 1e8 if r[-3] else 2_000.0 for r in got])
    return {"gas": np.maximum(gwei + net.min_gwei, 0.02) * eth / 1_000, "p": p, "ts": ts, "sp": sp, "liq": liq, "g0": g0, "g1": g1, "i0": i0, "i1": i1, "tick": ticks, "e0": e0, "e1": e1, "size": size, "quote": quote, "open": is_open, "blocks": blocks}


def series(x: dict) -> E.Series:
    """Those rows as a history the engine replays: each row is the move from the one before it."""
    p, sp = x["p"], x["sp"]
    n = len(sp)
    sp0 = np.concatenate([[sp[0]], sp[:-1]])
    sym = lambda k: {"usd": "USDC", "eth": "WETH"}.get(_money(p["t" + k]) or "", p["s" + k])  # noqa: E731
    s = E.Series(
        key="life", dec0=p["d0"], dec1=p["d1"], fee=p["fee"] / 1e6, spacing=p["spacing"], token0=sym("0"), token1=sym("1"),
        ts=x["ts"], sp0=sp0, sp1=sp, lpre=x["liq"], lpost=x["liq"], fee_raw=np.zeros(n), t0in=np.ones(n, dtype=bool),
        tick=x["tick"] if "tick" in x else np.floor(2 * np.log(sp) / E.LN).astype(np.int64), quote_usd=x["quote"], own_l=np.concatenate([[0.0], x["size"][:-1]]) * ((sp0 >= E.sqrt_at(p["tl"])) & (sp0 < E.sqrt_at(p["tu"]))), fee_per_l=x["g0"], fee1_per_l=x["g1"], label=f"{p['s0']}/{p['s1']}", source="recorded",
    )
    s.base0, s.gas_usd = base_is0(p), x["gas"]
    if "i0" in x:
        s.inside = (p["tl"], p["tu"], x["i0"], x["i1"], x["size"])
    return s


# ---------------------------------------------------------------- with a plan, and without

MAX_LOTS = 8
SMALL = 0.02  # a change of size below this much of what was there is left out (dust, fees put back)
MIN_USD = 100.0
MIN_HOURS = 1.0
CHECK = 0.2  # the replay without a plan must earn within this much of the real fees, or no plan is shown


def _lots(size: np.ndarray) -> tuple[list[tuple[int, float]], list[tuple[int, float]]]:
    """Deposits as (row, liquidity) and withdrawals as (row, the part of what was there that left). Every deposit is
    followed on its own, and a withdrawal takes the same part out of each, with a plan and without. Only what was there
    at the time decides what is too small to count."""
    ins, outs = [], []
    have = 0.0
    for i in range(len(size)):
        d = float(size[i]) - have
        if not d or (have and abs(d) < SMALL * have and size[i]):
            continue
        if d > 0:
            ins.append((i, d))
        else:
            outs.append((i, -d / have))
        have = float(size[i])
    return ins, outs


def _sides(order: dict | None, tl: int, tu: int):
    if not order:
        return {"lower": E.Side(edge=tl), "upper": E.Side(edge=tu)}, None, {}
    dec = lambda k: E.decode_word(int(order.get(k, "0") or 0), HOME)  # noqa: E731
    plan = None
    other: dict = {}
    away = order.get("away") or {}
    if int(away.get("kind", 0)):
        home = order.get("home") or {}
        plan = E.Plan(home_kind=int(home.get("kind", E.LEG_RANGE)), home_a=tl, home_b=tu, away_kind=int(away["kind"]), shared=away.get("shared"))
        other = {"lower": dec("awayLower"), "upper": dec("awayUpper")}
    return {"lower": dec("lower"), "upper": dec("upper")}, plan, other


def _lot(s: E.Series, i0: int, L: float, tl: int, tu: int, outs: list[tuple[int, float]], chart: list[int], order: dict | None, slippage: float) -> dict:
    """One deposit from row i0 to the end, with or without a plan. At each withdrawal the same part of everything it has
    then (in the position, its fees, what a plan sold or holds) leaves, valued at that moment; the rest goes on. So a plan
    pays every later run's gas in full, on what is left."""
    n = len(s.ts)
    p = E.Params(slippage_steps=max(1, round(slippage * 10)), delay_s=12.0)
    sides, plan, other = _sides(order, tl, tu)
    st = E.State(tl=tl, tu=tu, row=i0, L=L)
    first = E.Sim(s, i0, n, p, None, plan)
    edge = {"lower": tl, "upper": tu}
    st.sides = {k: first._start_side(replace(d, edge=edge[k]), i0) if d.checker != E.CHECK_OFF else E.Side(edge=edge[k], last_run=E.stored_time(float(s.ts[i0]))) for k, d in sides.items()}
    st.other_sides = other
    stops = [(i, f) for i, f in outs if i > i0] + [(n - 1, 0.0)]
    out_usd, fee_out, curve, events, a = 0.0, 0.0, {}, [], i0

    def worth(x: E.State, sim: E.Sim, k: int) -> tuple[float, float]:
        sp = float(s.sp1[k])
        a0, a1 = E.amounts(x.L, sp, E.sqrt_at(x.tl), E.sqrt_at(x.tu)) if x.L > 0 else (0.0, 0.0)
        return sim.usd(x.w0 + a0 + x.f0 + x.held0, x.w1 + a1 + x.f1 + x.held1, sp, k), sim.usd(x.f0, x.f1, sp, k)

    for b, part in stops:
        sim = E.Sim(s, a, b + 1, p, None, plan)
        st = sim.run(st, [c for c in chart if a < c <= b])
        events += sim.events
        for c in chart:
            if a < c <= b:
                curve[c] = sim.samples.get(c, worth(st, sim, c)[0]) + out_usd
        if part:
            total, fees = worth(st, sim, b)
            out_usd += part * total
            fee_out += part * fees
            keep = 1.0 - part
            st = replace(st, L=st.L * keep, f0=st.f0 * keep, f1=st.f1 * keep, w0=st.w0 * keep, w1=st.w1 * keep, held0=st.held0 * keep, held1=st.held1 * keep,
                         sides={k: replace(d) for k, d in st.sides.items()}, other_sides={k: replace(d) for k, d in st.other_sides.items()})
            if st.L <= 0 and not (st.w0 or st.w1 or st.held0 or st.held1):
                break
        a = b
    end, fees_left = worth(st, sim, n - 1)
    for c in chart:  # after everything was taken out: only what left counts
        if c > i0 and c not in curve:
            curve[c] = out_usd + worth(st, sim, c)[0]
    return {"value": out_usd + end, "fees": st.fees_usd + fees_left + fee_out, "curve": curve, "events": events}


def compare(x: dict, orders: list[dict], home_index: int = HOME, slippage: float = 1.0) -> dict:
    """What really happened, and what each plan would have made of the same money over the same time."""
    p, s = x["p"], series(x)
    n = len(s.ts)
    tl, tu = p["tl"], p["tu"]
    sa, sb = E.sqrt_at(tl), E.sqrt_at(tu)
    usd = E.Sim(s, 0, n, E.Params(), None).usd
    worth = lambda a0, a1, i: usd(a0, a1, float(s.sp1[i]), i)  # noqa: E731
    ins, outs = _lots(x["size"])
    days = (float(s.ts[-1]) - float(s.ts[0])) / 86_400

    # what really happened: money in, money out, and the fees, each in the dollars of its day
    size, paid_in, paid_out, fees = x["size"], 0.0, 0.0, 0.0
    f0 = f1 = 0.0
    for i in range(n):
        d = float(size[i] - (size[i - 1] if i else 0.0))
        f0, f1 = f0 + x["e0"][i], f1 + x["e1"][i]
        if d > 0:
            paid_in += worth(*E.amounts(d, float(s.sp1[i]), sa, sb), i)
        elif d < 0:
            paid_out += worth(*E.amounts(-d, float(s.sp1[i]), sa, sb), i)
        if d < 0 or i == n - 1:  # fees are counted when money is taken out, as in the replays
            part = 1.0 if i == n - 1 or not size[i] else min(1.0, -d / float(size[i - 1]))
            fees += worth(f0 * part, f1 * part, i)
            f0, f1 = f0 * (1 - part), f1 * (1 - part)
    left = worth(*E.amounts(float(size[-1]), float(s.sp1[-1]), sa, sb), n - 1) if size[-1] else 0.0
    real = paid_out + left + fees - paid_in
    live = np.diff(s.ts) * (size[:-1] > 0)
    in_range = (s.sp1[1:] >= sa) & (s.sp1[1:] < sb) & (size[:-1] > 0)
    hold = 0.0
    for i0, L in ins:
        a = E.amounts(L, float(s.sp1[i0]), sa, sb)
        stay = 1.0
        for i, f in outs:
            if i > i0:
                hold += stay * f * worth(*a, i)
                stay *= 1.0 - f
        hold += stay * worth(*a, n - 1) - worth(*a, i0)
    out = {
        "opened": float(s.ts[0]), "ended": float(s.ts[-1]), "open": bool(x["open"]), "days": days, "rows": n, "everySec": float(np.median(np.diff(s.ts))),
        "paidIn": paid_in, "fees": fees, "real": real, "hold": hold, "inRange": float(np.sum(live * in_range) / max(np.sum(live), 1.0)),
        "entryPrice": float(s.price(s.sp1[0])), "endPrice": float(s.price(s.sp1[-1])),
    }
    if paid_in < MIN_USD:
        return {**out, "why": f"Less than ${MIN_USD:.0f} was in it."}
    if days * 24 < MIN_HOURS:
        return {**out, "why": "It was open for less than an hour."}
    if float(np.ptp(s.sp1) / np.mean(s.sp1)) < 1e-4 and fees < max(1.0, paid_in * 1e-5):
        # (almost) no trading: its price is whatever its maker set, often for a copy of a real token, so its dollars mean
        # nothing. A real stablecoin position moves less than this too, but it earns fees
        return {**out, "why": "Almost nobody traded in its pool while it was open: its price barely moved and it earned almost no fees, so there is nothing to compare."}
    if len(ins) > MAX_LOTS:
        return {**out, "why": f"Money went in {len(ins)} times, too often to compare fairly."}

    chart = sorted(set(np.linspace(1, n - 1, 160).astype(int).tolist()))
    start = sum(worth(*E.amounts(L, float(s.sp1[i0]), sa, sb), i0) for i0, L in ins)

    def total(order: dict | None) -> dict:
        lots = [_lot(s, i0, L, tl, tu, outs, chart, order, slippage) for i0, L in ins]
        curve = [sum(lot["curve"].get(c, 0.0) for lot in lots) for c in chart]
        # a lot not yet put in by a chart point counts nothing there; one put in counts its value less what went in
        spent = [sum(worth(*E.amounts(L, float(s.sp1[i0]), sa, sb), i0) for i0, L in ins if i0 < c) for c in chart]
        return {"gain": sum(lot["value"] for lot in lots) - start, "fees": sum(lot["fees"] for lot in lots),
                "curve": [v - w for v, w in zip(curve, spent)], "events": [e for lot in lots for e in lot["events"]]}

    # the check: the estimate from the pool's whole growth (what a plan that moves the range earns from) against the real
    # fees. Then every replay that keeps the position's range earns from the exact counter of that range
    s.use_inside = False
    model = total(None)
    s.use_inside = True
    plain = total(None)
    check = model["fees"] / fees if fees > 0 else None
    # the replay without a plan must earn what the position really earned (within CHECK, and a dollar), or nothing is
    # shown. The estimate from the pool's whole growth, which only plans that move the range use, is checked the same
    # way: when it is off, those plans are left out
    far = lambda x: abs(x - fees) > max(CHECK * fees, 1.0)  # noqa: E731
    rough, estimate_off = far(plain["fees"]), far(model["fees"])
    out |= {"feeCheck": check, "rough": bool(rough), "replayFees": plain["fees"], "movesLeftOut": bool(estimate_off)}
    if rough:
        return out
    gains, noises = [], []
    for o in orders:
        try:
            t = total(o)
            moved = any(n.startswith("new range") for e in t["events"] for n in e["note"])
            gains.append(None if moved and estimate_off else t["gain"] - plain["gain"])
            # a plan that did better by less than the replay can be off by is not shown as better
            noises.append(abs(plain["fees"] - fees) + (abs(model["fees"] - fees) if moved else 0.0))
        except (ValueError, KeyError):
            gains.append(None)
            noises.append(0.0)
    ok = [k for k, g in enumerate(gains) if g is not None and g > noises[k]]
    best = max(ok, key=lambda k: gains[k]) if ok else None
    noise = noises[best] if best is not None else 0.0
    out |= {"gains": gains, "best": best, "noise": noise}
    if best is not None:
        b = total(orders[best])
        lo, hi = sorted((float(s.price(sa)), float(s.price(sb))))
        out |= {"chart": {"t": [float(s.ts[i]) for i in chart], "price": [float(s.price(s.sp1[i])) for i in chart], "plan": b["curve"], "was": plain["curve"]},
                "range": [lo, hi], "events": [{"t": e["t"], "price": e["price"], "side": e["side"], "note": e["note"]} for e in b["events"][:60]]}
    return out
