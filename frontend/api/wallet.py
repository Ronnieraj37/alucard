"""Vercel Python function: a wallet's real Uniswap positions, and what plans would have done with each (_lp.py).

GET  /api/wallet?net=ethereum|base|arbitrum&address=0x...   the wallet's positions on that network, newest first
POST /api/wallet  {net, v, id, block, orders: [{lower, upper, home, away, awayLower, awayUpper}, ...]}
                  one position: what it really made, and each plan's gain over it (orders: the words lib/wallet.ts makes)

Local development:  python3 api/wallet.py   (serves on http://127.0.0.1:8788, Next.js dev proxies to it)
"""
from __future__ import annotations

import json
import os
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _lp  # noqa: E402

ADDRESS = re.compile(r"^0x[0-9a-fA-F]{40}$")
MAX_PLANS = 40


def _net(name: object) -> _lp.Net:
    if name not in _lp.NETS:
        raise ValueError("net must be ethereum, base or arbitrum")
    return _lp.NETS[name]  # type: ignore[index]


def _word(x: object) -> str:
    if not (isinstance(x, str) and x.isdigit() and int(x) < 1 << 256):
        raise ValueError("a word must be a whole number below 2^256, as a string")
    return x


def _order(o: object) -> dict:
    if not isinstance(o, dict):
        raise ValueError("each order must be an object")
    leg = lambda x: {k: int(x.get(k, 0)) for k in ("poolIndex", "kind", "a", "b") if isinstance(x.get(k, 0), int)} if isinstance(x, dict) else {}  # noqa: E731
    return {"lower": _word(o.get("lower", "0")), "upper": _word(o.get("upper", "0")), "awayLower": _word(o.get("awayLower", "0")), "awayUpper": _word(o.get("awayUpper", "0")),
            "home": leg(o.get("home")), "away": {**leg(o.get("away")), "shared": None}}


def positions(q: dict) -> dict:
    address = q.get("address", "")
    if not ADDRESS.match(address):
        raise ValueError("address must be 0x and 40 hex digits")
    pin = re.fullmatch(r"([34]):(\d{1,78})", q.get("pin", ""))
    return _lp.positions_of(_net(q.get("net")), address, (int(pin[1]), int(pin[2])) if pin else None)


def compare(req: object) -> dict:
    if not isinstance(req, dict):
        raise ValueError("the request must be a JSON object")
    orders = req.get("orders") or []
    if not isinstance(orders, list) or len(orders) > MAX_PLANS:
        raise ValueError(f"orders must be a list of at most {MAX_PLANS}")
    v, nid, block = req.get("v"), str(req.get("id", "")), req.get("block")
    if v not in (3, 4) or not nid.isdigit() or not isinstance(block, int) or block <= 0:
        raise ValueError("v must be 3 or 4, id a whole number and block a block number")
    until = req.get("until")
    if until is not None and (not isinstance(until, int) or until <= block):
        raise ValueError("until must be a block after block")
    net = _net(req.get("net"))
    try:
        x = _lp.life(net, v, int(nid), block, until)
    except _lp.Unsupported as e:
        return {"why": str(e)}
    return _lp.compare(x, [_order(o) for o in orders], _lp.HOME)


class handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict, cache: str = "no-store") -> None:
        try:
            data = json.dumps(body, separators=(",", ":"), allow_nan=False, default=lambda o: o.item()).encode()  # numpy numbers
        except ValueError:
            code, cache, data = 500, "no-store", b'{"error":"the comparison gave a value that is not a number"}'
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _do(self, work, cache: str) -> None:
        try:
            self._send(200, work(), cache)
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
        except RuntimeError as exc:  # a node did not answer: worth trying again
            self._send(503, {"error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._send(500, {"error": f"the comparison failed: {exc}"})

    def do_GET(self) -> None:  # noqa: N802
        q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
        # a wallet's list changes when it opens or closes a position: kept for a few minutes
        self._do(lambda: positions(q), "public, max-age=60, s-maxage=300")

    def do_POST(self) -> None:  # noqa: N802
        n = int(self.headers.get("content-length") or 0)
        if n > 200_000:
            self._send(413, {"error": "the request is too large"})
            return
        try:
            req = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            self._send(400, {"error": "body must be JSON"})
            return
        self._do(lambda: compare(req), "no-store")


if __name__ == "__main__":
    # locally the node's address is in .env.local, as for the site (on Vercel it is in the project's settings)
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env.local")
    if os.path.exists(here) and not os.environ.get("NEXT_PUBLIC_RPC_URL"):
        for line in open(here):
            k, _, v = line.strip().partition("=")
            if k == "NEXT_PUBLIC_RPC_URL":
                os.environ[k] = v.strip().strip('"')
    port = int(os.environ.get("PORT", "8788"))
    print(f"wallet API on http://127.0.0.1:{port}/api/wallet")
    ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
