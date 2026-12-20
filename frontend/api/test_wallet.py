"""Offline checks for the wallet check (api/_lp.py): a made-up position whose right answers are known in advance.

Run: cd frontend && .venv/bin/python -I api/test_wallet.py
"""
from __future__ import annotations

import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _engine as e  # noqa: E402
import _lp  # noqa: E402

TL, TU = 193_600, 196_750  # ETH/USDC (USDC is token0, 6 decimals; WETH token1, 18): ETH about $3,700 down to $2,700
MID = 195_700  # ETH about $3,000. ETH rising is the tick falling
POOL = {"t0": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "t1": "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "s0": "USDC", "s1": "WETH", "d0": 6, "d1": 18,
        "fee": 500, "spacing": 10, "tl": TL, "tu": TU, "hooks": 0}


def life(ticks: np.ndarray, size: np.ndarray, per_l: float = 1e-11, pool_l: float = 1e18, away: np.ndarray | None = None) -> dict:
    """A position's life as _lp.life gives it: every row 15 minutes, the pool's own liquidity pool_l, and fees of per_l
    (raw, per unit of liquidity) in each token at every row. The position earns them while the price is in its range."""
    n = len(ticks)
    sp = np.power(1.0001, ticks / 2.0)
    inside = (ticks >= TL) & (ticks < TU)
    if away is not None:  # rows whose price left the range and came back between two looks: the pool earned, the range did not
        inside = inside & ~away
    g = np.full(n, per_l)
    g[0] = 0.0
    gi = g * inside
    earn = np.concatenate([[0.0], size[:-1] * gi[1:]])
    earn[1:][size[1:] == 0] = 0.0  # the step that closes it counts nothing, as in _lp.life
    return {"p": dict(POOL), "ts": 1_790_000_000 + 900.0 * np.arange(n), "sp": sp, "liq": np.full(n, pool_l), "g0": g, "g1": g.copy(), "e0": earn, "e1": earn.copy(),
            "i0": gi, "i1": gi.copy(), "tick": ticks.astype(np.int64), "size": size.astype(float), "quote": np.ones(n), "open": bool(size[-1] > 0), "blocks": list(range(n)), "gas": np.full(n, 1.0)}


def word(d: e.Side) -> str:
    return str(e.encode_word(d, _lp.HOME))


def order(lower: e.Side, upper: e.Side) -> dict:
    return {"lower": word(lower), "upper": word(upper), "home": {}, "away": {"shared": None}, "awayLower": "0", "awayUpper": "0"}


EXIT = e.ACT_REMOVE  # take everything out, keep both tokens


def test_keccak():
    assert _lp.keccak(b"").hex() == "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    assert _lp.keccak(b"Transfer(address,address,uint256)").hex() == "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"


def test_lots():
    ins, outs = _lp._lots(np.array([0, 0, 10, 10, 15, 15, 5, 0], dtype=float))
    assert ins == [(2, 10.0), (4, 5.0)], ins
    assert outs == [(6, 10 / 15), (7, 1.0)], outs
    # a change smaller than 2% of the largest size is dust, but closing always counts
    ins, outs = _lp._lots(np.array([0, 100, 100.5, 100.5, 0], dtype=float))
    assert ins == [(1, 100.0)] and outs == [(4, 1.0)], (ins, outs)


def test_flat_price_real_is_the_fees_and_the_replay_agrees():
    n = 400
    t = np.full(n, MID)
    size = np.concatenate([[0.0], np.full(n - 2, 1e15), [0.0]])
    r = _lp.compare(life(t, size), [], _lp.HOME)
    assert "why" not in r, r
    assert abs(r["real"] - r["fees"]) < 1e-6 * r["paidIn"], r  # nothing but fees: the price never moved
    assert abs(r["hold"]) < 1e-6 * r["paidIn"]
    assert abs(r["feeCheck"] - 1) < 0.02, r["feeCheck"]  # the replay without a plan earns what it really earned
    assert not r["rough"] and r["inRange"] > 0.99


def test_a_plan_that_never_acts_gains_nothing():
    n = 300
    t = np.full(n, MID)
    size = np.concatenate([[0.0], np.full(n - 1, 1e15)])
    stop = order(e.Side(edge=TL, checker=e.CHECK_EDGE, actions=EXIT, remove_bps=e.BPS), e.Side(edge=TU))
    r = _lp.compare(life(t, size), [stop], _lp.HOME)
    assert r["gains"][0] is not None and abs(r["gains"][0]) < 1e-6 * r["paidIn"], r["gains"]


def test_a_stop_sells_before_a_fall_and_pays_for_a_recovery():
    n = 600
    size = np.concatenate([[0.0], np.full(n - 1, 1e15)])
    # sell everything for USDC when ETH falls out of the range (the tick rises past the top)
    stop = order(e.Side(edge=TL), e.Side(edge=TU, checker=e.CHECK_EDGE, actions=EXIT | e.ACT_SWAP, remove_bps=e.BPS, swap_to_token1=False))
    fall = np.linspace(MID, 199_000, n).astype(int)  # ETH from $3,000 to about $2,250
    r = _lp.compare(life(fall, size), [stop], _lp.HOME)
    assert r["gains"][0] is not None and r["gains"][0] > 0, r["gains"]  # it kept the dollars it sold for at the edge
    back = np.concatenate([np.linspace(MID, 199_000, n // 2), np.linspace(199_000, MID, n // 2)]).astype(int)  # and back to $3,000
    r = _lp.compare(life(back, size), [stop], _lp.HOME)
    assert r["gains"][0] is not None and r["gains"][0] < 0, r["gains"]  # sold low, missed the way back, and earned no more fees


def test_withdrawals_are_followed():
    n = 400
    t = np.full(n, MID)
    size = np.concatenate([[0.0], np.full(199, 2e15), np.full(199, 1e15), [0.0]])
    r = _lp.compare(life(t, size), [], _lp.HOME)
    assert abs(r["feeCheck"] - 1) < 0.02, r["feeCheck"]  # half taken out half way: the replay earns half as much after it too
    assert abs(r["real"] - r["fees"]) < 1e-6 * r["paidIn"]


def test_fees_earned_outside_the_range_between_two_looks_are_not_counted():
    n = 400
    size = np.concatenate([[0.0], np.full(n - 1, 1e15)])
    away = np.zeros(n, dtype=bool)
    away[50:150] = True  # a quarter of the time the price was out of the range between looks
    r = _lp.compare(life(np.full(n, MID), size, away=away), [], _lp.HOME)
    assert abs(r["replayFees"] - r["fees"]) < 1e-6 * r["fees"], (r["replayFees"], r["fees"])  # its own range: exact
    assert 1.2 < r["feeCheck"] < 1.5, r["feeCheck"]  # the estimate from the pool's whole growth would count them


def test_too_many_changes_are_refused():
    n = 100
    size = np.array([0.0] + [1e15 * (1 + (i % 2)) for i in range(n - 1)])
    r = _lp.compare(life(np.full(n, MID), size), [], _lp.HOME)
    assert "why" in r, r


if __name__ == "__main__":
    tests = [(k, v) for k, v in dict(globals()).items() if k.startswith("test_") and callable(v)]
    for name, fn in tests:
        fn()
        print("ok", name)
    print(f"{len(tests)} wallet tests passed")
