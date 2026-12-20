"""Vercel Python function: GET /api/backtest?q=<base64url JSON>  (POST with a JSON body works too).

Request JSON: {pool ("eth_usdc_030" | "eth_usdc_005" | "sepolia:<pool index>"), start?, days, depositUsd, range: {loPct, hiPct} | {full: true},
               order: {lower, upper, home, away: {kind, a, b, shared}, awayLower, awayUpper} (the words createOrder would get,
               as decimal strings), refTick, otherRefTick?, otherPool? (the recorded history of a watched pool), otherBaseIs0?, homeIndex, baseIs0,
               slippagePct, delaySec, gasUsdPerM, maxCostUsd, pokeSec, mode?: "single" | "windows"}
The recorded history never changes, so a GET answer is cached by Vercel's CDN: the same backtest is computed once.
Our Sepolia pools ("sepolia:<index>") are built from the chain at request time (Chainlink rounds, see _chain.py) and
cached for an hour.

Local development:  python3 api/backtest.py   (serves on http://127.0.0.1:8787, Next.js dev proxies to it)
"""
from __future__ import annotations

import base64
import json
import math
import os
import sys
import traceback
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _engine  # noqa: E402

MAX_DAYS = 200


# every number a request may carry, with the range it must be in: anything else is a 400, before any work is done
LIMITS = {
    "days": (0.01, 36_500),  # longer is shortened to MAX_DAYS below, as before
    "start": (0, 4e9), "windowDays": (1, MAX_DAYS), "everyDays": (1, MAX_DAYS),
    "depositUsd": (1e-6, 1e12), "slippagePct": (0, 10), "delaySec": (0, 86_400), "gasUsdPerM": (0, 1e6), "maxCostUsd": (0, 1e6), "pokeSec": (0, 604_800),
    "expirySec": (0, 3_153_600_000),
    "refTick": (-887_272, 887_272), "otherRefTick": (-887_272, 887_272), "homeIndex": (0, 1e6), "spacing": (1, 32_767),
    "liquidity": (1e-12, 1e40),
}


def number(name: str, value: object) -> float:
    lo, hi = LIMITS[name]
    try:
        if isinstance(value, bool):  # JSON true is not 1 here
            raise TypeError
        x = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{name} must be a number") from None
    if not (lo <= x <= hi):  # also false for NaN
        raise ValueError(f"{name} must be between {lo:g} and {hi:g}")
    return x


def pct(value: object) -> float:
    try:
        x = math.nan if isinstance(value, bool) else float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        x = math.nan
    if not (-100 < x < 1e6):  # a price above zero: a range down to $10 from $2,000 is -99.5%
        raise ValueError("range must be {full: true} or {loPct, hiPct} above -100")
    return x


def check(req: object) -> dict:
    """Refuse a request that could not give a sensible answer, or would run long. Returns it with its numbers as
    numbers; a field sent as null counts as not sent (its default applies)."""
    if not isinstance(req, dict):
        raise ValueError("the request must be a JSON object")
    for name in LIMITS:
        if name in req and req[name] is None:
            del req[name]
        elif name in req:
            req[name] = number(name, req[name])
    for name in ("range", "ticks"):
        if name in req and req[name] is None:
            del req[name]
    rng = req.get("range")
    if rng is not None:
        if not isinstance(rng, dict):
            raise ValueError("range must be an object")
        if rng.get("full") is True:
            req["range"] = {"full": True}
        else:
            req["range"] = {"loPct": pct(rng.get("loPct")), "hiPct": pct(rng.get("hiPct"))}
            if not req["range"]["loPct"] < req["range"]["hiPct"]:
                raise ValueError("range must have loPct below hiPct")
    ticks = req.get("ticks")
    if ticks is not None and not (isinstance(ticks, list) and len(ticks) == 2 and all(type(t) is int and abs(t) <= 887_272 for t in ticks) and ticks[0] < ticks[1]):
        raise ValueError("ticks must be two whole numbers, the lower first")
    return req


def compute(req: dict) -> dict:
    req = check(req)
    req["days"] = min(float(req.get("days", 30)), MAX_DAYS)
    if req.get("mode") == "windows":
        return _engine.run_windows(req, int(number("windowDays", req.get("windowDays", 30))), int(number("everyDays", req.get("everyDays", 7))))
    return _engine.run(req)


class handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict, cache: bool | str) -> None:
        try:
            data = json.dumps(body, separators=(",", ":"), allow_nan=False).encode()
        except ValueError:  # NaN or infinity is not JSON a browser can read: a bug, never cached
            code, cache, data = 500, False, b'{"error":"the backtest gave a value that is not a number"}'
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        if cache == "short":
            self.send_header("Cache-Control", "public, max-age=600, s-maxage=3600")
        elif cache:
            self.send_header("Cache-Control", "public, max-age=3600, s-maxage=31536000, immutable")
        else:
            self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _run(self, req: dict, cache: bool) -> None:
        try:
            # our Sepolia pools read live Chainlink history, so their answers may only be cached for a while
            live = str(check(req).get("pool", "")).startswith(_engine.CHAIN_PREFIX)
            self._send(200, compute(req), "short" if cache and live else cache)
        except (ValueError, KeyError, TypeError) as exc:
            self._send(400, {"error": str(exc)}, False)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._send(500, {"error": f"backtest failed: {exc}"}, False)

    def do_GET(self) -> None:  # noqa: N802
        q = parse_qs(urlparse(self.path).query).get("q", [""])[0]
        if not q:
            self._send(200, {"ok": True, "pools": list(_engine.POOL_LABELS)}, False)
            return
        try:
            req = json.loads(base64.urlsafe_b64decode(q + "=" * (-len(q) % 4)))
        except Exception:  # noqa: BLE001
            self._send(400, {"error": "q must be base64url-encoded JSON"}, False)
            return
        self._run(req, cache=True)

    def do_POST(self) -> None:  # noqa: N802
        n = int(self.headers.get("content-length") or 0)
        try:
            req = json.loads(self.rfile.read(n) or b"{}")
        except Exception:  # noqa: BLE001
            self._send(400, {"error": "body must be JSON"}, False)
            return
        self._run(req, cache=False)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "content-type")
        self.end_headers()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8787"))
    print(f"backtest API on http://127.0.0.1:{port}/api/backtest")
    HTTPServer(("127.0.0.1", port), handler).serve_forever()
