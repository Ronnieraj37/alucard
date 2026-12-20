"""Offline checks for the backtest of our own pools (arbitrage swaps on a Chainlink price path).

Run: cd frontend && .venv/bin/python -I api/test_chain_history.py
"""
from __future__ import annotations

import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _engine as e  # noqa: E402

rng = np.random.default_rng(7)


def path(n=2000, vol=0.004, p0=2000e-12):
    """An hourly random walk of a raw token1-per-token0 price (WETH 18 / USDC 6 decimals: 2000 USDC = 2000e-12)."""
    return p0 * np.exp(np.cumsum(rng.normal(0, vol, n)))


def series(p, fee_pips=3000, L=1e15, spacing=60):
    ts = 1_780_000_000 + 3600.0 * np.arange(len(p))
    sw = e.arb_swaps(ts, p, L, fee_pips)
    sp1 = np.array(sw["sp1"])
    return e.Series(
        key="test", dec0=18, dec1=6, fee=fee_pips / 1e6, spacing=spacing, token0="WETH", token1="USDC",
        ts=np.array(sw["ts"]), sp0=np.array(sw["sp0"]), sp1=sp1, lpre=np.full(len(sp1), L), lpost=np.full(len(sp1), L),
        fee_raw=np.array(sw["fee"]), t0in=np.array(sw["t0in"], dtype=bool), tick=np.floor(2 * np.log(sp1) / e.LN).astype(np.int64),
        fee_per_l=np.array(sw["fee_per_l"]), source="chainlink",
    ), sw, ts


def order(lower: e.Side | None = None, upper: e.Side | None = None) -> dict:
    """An order as the app sends it: packed sides (made at tick 0 here, so levels are ticks from the entry price)."""
    w = lambda d: str(e.encode_word(d)) if d else "0"  # noqa: E731
    return {"lower": w(lower), "upper": w(upper)}


def req(**kw):
    r = {"pool": "test", "days": 60, "depositUsd": 10_000, "range": {"loPct": -5, "hiPct": 5}, "order": {}, "refTick": 0,
         "slippagePct": 1, "delaySec": 12, "gasUsdPerM": 2}
    r.update(kw)
    return r


def test_pool_stays_in_the_fee_band():
    p = path()
    for fee in (100, 500, 3000, 10_000):
        _, sw, ts = series(p, fee)
        band = math.sqrt(1 - fee / 1e6)
        # after each swap the pool sits exactly on the edge of the band around the outside price
        ext = np.sqrt(p[np.searchsorted(ts, sw["ts"])])
        sp1 = np.array(sw["sp1"])
        assert np.all((sp1 >= ext * band * (1 - 1e-12)) & (sp1 <= ext / band * (1 + 1e-12))), fee
        # and swaps chain: each starts where the last ended
        assert np.allclose(np.array(sw["sp0"][1:]), sp1[:-1])


def test_fees_are_positive_and_match_the_trade():
    p = path()
    _, sw, _ = series(p, 3000, L=7e14)
    f = 0.003
    for sp0, sp1, fee, per_l, t0 in zip(sw["sp0"], sw["sp1"], sw["fee"], sw["fee_per_l"], sw["t0in"]):
        assert fee > 0 and per_l > 0
        net = (1 / sp1 - 1 / sp0) if t0 else (sp1 - sp0)  # token in per unit of liquidity
        assert math.isclose(per_l, net * f / (1 - f), rel_tol=1e-12)
        assert math.isclose(fee, 7e14 * per_l, rel_tol=1e-12)
        assert (sp1 < sp0) == t0  # token0 in pushes the price down


def test_moves_inside_the_band_do_not_trade():
    p = np.array([1.0, 1.001, 0.999, 1.0005, 1.02, 1.0195]) * 2000e-12
    _, sw, _ = series(p, 10_000)  # 1% band
    assert len(sw["ts"]) == 1  # only the 2% jump trades


def test_fees_do_not_depend_on_the_pool_size():
    p = path()
    a, _, ts = series(p, 3000, L=1e12)
    b, _, _ = series(p, 3000, L=1e18)
    ra = e.run(req(start=float(ts[0])), a)
    rb = e.run(req(start=float(ts[0])), b)
    assert math.isclose(ra["noRules"]["fees"], rb["noRules"]["fees"], rel_tol=1e-9)
    assert ra["noRules"]["fees"] > 0


def test_fees_scale_with_the_deposit():
    p = path()
    s, _, ts = series(p)
    r1 = e.run(req(start=float(ts[0]), depositUsd=1_000), s)
    r2 = e.run(req(start=float(ts[0]), depositUsd=100_000), s)
    assert math.isclose(r2["noRules"]["fees"], 100 * r1["noRules"]["fees"], rel_tol=1e-6)


def test_rules_that_never_fire_change_nothing():
    p = path()
    s, _, ts = series(p, 100)
    # base (WETH) is token0 here: "falls 99%" is the lower side, a level 46,000 ticks below the entry price
    far = order(lower=e.Side(checker=e.CHECK_TICK, value=-46_000, actions=e.ACT_REMOVE | e.ACT_KEEP_FEES, remove_bps=e.BPS))
    r = e.run(req(start=float(ts[0]), order=far), s)
    assert r["deposit"] == 10_000 and r["rules"]["runs"] == 0
    assert math.isclose(r["rules"]["final"], r["noRules"]["final"], rel_tol=1e-9)


def test_quote_usd_scales_values():
    p = path()
    s, _, ts = series(p)
    base = e.run(req(start=float(ts[0])), s)
    s.quote_usd = np.full(len(s.ts), 2.0)  # the quote token is worth $2
    two = e.run(req(start=float(ts[0])), s)
    # the same deposit in USD buys half the liquidity, so the result in USD is the same
    assert math.isclose(base["noRules"]["final"], two["noRules"]["final"], rel_tol=1e-9)
    assert two["quoteUsd"] == 2.0


def test_a_stop_loss_runs_once_on_a_crash():
    p = np.concatenate([np.full(50, 2000e-12) * np.exp(rng.normal(0, 0.001, 50)), np.linspace(2000e-12, 1500e-12, 200)])
    s, _, ts = series(p, L=1e18)  # a pool deep enough that selling the whole position stays within 1%
    # 10% below the entry price, then sell everything into USDC (token1)
    stop = order(lower=e.Side(checker=e.CHECK_TICK, value=-1054, actions=e.ACT_REMOVE | e.ACT_KEEP_FEES | e.ACT_SWAP, remove_bps=e.BPS, swap_to_token1=True))
    r = e.run(req(start=float(ts[0]), days=30, order=stop), s)
    assert r["rules"]["runs"] == 1 and r["rules"]["closed"]
    assert r["rules"]["final"] > r["noRules"]["final"]  # it left before the rest of the fall


def test_a_price_thrown_off_by_one_swap_runs_nothing():
    """As in the contract, where nothing runs while the pool is far from Chainlink: one swap sends the pool 50% down and the
    next one, 12 seconds later, brings it back. Neither a stop nor a trailing stop may act on it."""
    p = np.full(200, 2000e-12) * np.exp(rng.normal(0, 0.0005, 200))
    for checker, value in ((e.CHECK_TICK, -1054), (e.CHECK_TRAIL, 1054)):
        s, _, ts = series(p, fee_pips=100, L=1e18)
        k = len(s.ts) // 2
        low = s.sp1[k] * math.sqrt(0.5)
        at, back = s.ts[k] + 3, s.ts[k] + 15
        put = lambda a, x: np.insert(a, k + 1, x)  # noqa: E731
        s = e.replace(s, ts=put(s.ts, [at, back]), sp0=put(s.sp0, [s.sp1[k], low]), sp1=put(s.sp1, [low, s.sp1[k]]),
                      lpre=put(s.lpre, [1e18] * 2), lpost=put(s.lpost, [1e18] * 2), fee_raw=put(s.fee_raw, [0.0] * 2),
                      t0in=put(s.t0in, [True, False]), fee_per_l=put(s.fee_per_l, [0.0] * 2))
        s.tick = np.floor(2 * np.log(s.sp1) / e.LN).astype(np.int64)
        stop = order(lower=e.Side(checker=checker, value=value, actions=e.ACT_REMOVE | e.ACT_KEEP_FEES, remove_bps=e.BPS))
        r = lambda: e.run(req(start=float(ts[0]), days=8, order=stop, delaySec=0), s)["rules"]["runs"]  # noqa: E731
        assert r() == 1, checker  # without the check it would run at half the price
        s.near = e.near_market(s.ts, s.tick, e.BAND)
        assert r() == 0, checker


def test_a_sale_too_big_for_the_slippage_waits():
    """As in the contract: when selling everything would move a thin pool more than the owner's slippage, the run
    reverts and waits (it is counted as refused) instead of selling part of it."""
    p = np.concatenate([np.full(50, 2000e-12) * np.exp(rng.normal(0, 0.001, 50)), np.linspace(2000e-12, 1500e-12, 200)])
    s, _, ts = series(p, L=1e13)  # far thinner than the position
    stop = order(lower=e.Side(checker=e.CHECK_TICK, value=-1054, actions=e.ACT_REMOVE | e.ACT_KEEP_FEES | e.ACT_SWAP, remove_bps=e.BPS, swap_to_token1=True))
    r = e.run(req(start=float(ts[0]), days=30, order=stop), s)
    assert r["rules"]["runs"] == 0 and r["rules"]["refused"] > 0 and not r["rules"]["closed"]


def test_a_chainlink_level_runs_like_a_price_level_in_the_replay():
    """Without Chainlink history the replay reads a Chainlink level on the pool's price (stated in the caveats)."""
    p = np.concatenate([np.full(50, 2000e-12) * np.exp(rng.normal(0, 0.001, 50)), np.linspace(2000e-12, 1500e-12, 200)])
    s, _, ts = series(p, L=1e18)
    side = dict(actions=e.ACT_REMOVE | e.ACT_KEEP_FEES, remove_bps=e.BPS, value=-1054)
    a = e.run(req(start=float(ts[0]), days=30, order=order(lower=e.Side(checker=e.CHECK_TICK, **side))), s)
    b = e.run(req(start=float(ts[0]), days=30, order=order(lower=e.Side(checker=e.CHECK_LINK, **side))), s)
    assert a["rules"]["runs"] == b["rules"]["runs"] == 1
    assert math.isclose(a["rules"]["final"], b["rules"]["final"], rel_tol=1e-12)


def test_a_stop_loss_runs_the_same_on_a_pool_quoted_the_other_way():
    """The app's words are made for its own pool (here WETH first); a recorded pool may list USDC first. The engine
    mirrors the words: the same stop on the same prices runs at the same swap and ends with the same value."""
    p = np.concatenate([np.full(50, 2000e-12) * np.exp(rng.normal(0, 0.001, 50)), np.linspace(2000e-12, 1500e-12, 200)])
    s, _, ts = series(p, L=1e18)
    # the same pool with token0 and token1 swapped: price inverted (raw units), decimals swapped
    f = e.Series(key="test", dec0=6, dec1=18, fee=s.fee, spacing=s.spacing, token0="USDC", token1="WETH", ts=s.ts,
                 sp0=1 / s.sp0, sp1=1 / s.sp1, lpre=s.lpre, lpost=s.lpost, fee_raw=s.fee_raw, t0in=~s.t0in,
                 tick=np.floor(2 * np.log(1 / s.sp1) / e.LN).astype(np.int64), fee_per_l=s.fee_per_l, source="chainlink")
    assert f.base_is0 is False
    stop = order(lower=e.Side(checker=e.CHECK_TICK, value=-1054, actions=e.ACT_REMOVE | e.ACT_KEEP_FEES | e.ACT_SWAP, remove_bps=e.BPS, swap_to_token1=True))
    a = e.run(req(start=float(ts[0]), days=30, order=stop, baseIs0=True), s)
    b = e.run(req(start=float(ts[0]), days=30, order=stop, baseIs0=True), f)
    assert a["rules"]["runs"] == b["rules"]["runs"] == 1
    assert a["events"][0]["t"] == b["events"][0]["t"]
    assert math.isclose(a["rules"]["final"], b["rules"]["final"], rel_tol=2e-3)
    assert b["sides"]["upper"]["checker"] == e.CHECK_TICK  # base falls = the tick rises in the mirrored pool



def test_rerange_both_ways_follows_the_new_range():
    """Both sides re-centre on leaving the range, repeating. Up and out: the top side re-centres. Then down, out of
    the NEW range but still above the old bottom: the bottom side fires (it reads the range, which moved), the same as
    test/Execution.t.sol test_rerangeBothWaysFollowsTheNewRange on the contract."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))
    from parity_engine import series as synthetic  # noqa: PLC0415

    d = e.Side(checker=e.CHECK_EDGE, value=60, actions=e.ACT_REMOVE | e.ACT_KEEP_FEES | e.ACT_ADD, remove_bps=10_000,
               add_mode=e.ADD_CENTERED, repeat=True, shape=5 | (5 << 11))
    w = str(e.encode_word(d))
    ticks = [0] + list(range(0, 721, 60)) + [720] * 5 + list(range(720, 279, -60)) + [280] * 5
    t0 = 1_780_000_000
    s = synthetic({"ts": [t0 + 120 * i for i in range(len(ticks))], "ticks": ticks})
    r = e.run_series(s, None, {"order": {"lower": w, "upper": w}, "homeIndex": 1, "refTick": 0, "baseIs0": True, "ticks": [-600, 600],
                               "start": float(s.ts[0]), "days": 10_000, "delaySec": 0, "slippagePct": 5})
    row = {float(t): i for i, t in enumerate(s.ts)}
    fired = [(ticks[row[ev["t"]]], ev["side"]) for ev in r["events"]]
    assert [x[1] for x in fired] == ["upper", "lower"], fired
    assert fired[0][0] >= 660  # past the top edge (600) and its margin
    assert -600 < fired[1][0] < 300  # past the new bottom (about 360 - 60), long before the old bottom (-600)


def test_request_limits() -> None:
    """A public request can neither run forever nor give NaN: bad numbers are refused before any work."""
    import backtest

    for bad in ({"mode": "windows", "everyDays": 0}, {"mode": "windows", "everyDays": -1}, {"mode": "windows", "everyDays": 0.5},
                {"days": "nan"}, {"depositUsd": float("inf")}, {"slippagePct": -1}, {"range": {"loPct": -150, "hiPct": 5}},
                {"ticks": [100, 50]}, [1, 2], {"everyDays": True}, {"days": 10 ** 400}, {"range": {"full": "false", "loPct": "NaN"}},
                {"range": {"loPct": 5, "hiPct": -5}}, {"range": {"loPct": 5, "hiPct": 5}}):
        try:
            backtest.check(bad)
        except ValueError:
            continue
        raise AssertionError(f"accepted {bad}")
    backtest.check({"mode": "windows", "windowDays": 30, "everyDays": 7, "days": 90, "range": {"loPct": -5, "hiPct": 5}, "ticks": [-60, 60]})
    wide = backtest.check({"days": None, "range": {"loPct": -99.5, "hiPct": 400}, "depositUsd": "250"})
    assert "days" not in wide and wide["depositUsd"] == 250.0 and wide["range"]["loPct"] == -99.5, wide
    loose = backtest.check({"days": 365, "range": None, "ticks": None})  # a year is shortened later, as before
    assert loose == {"days": 365.0}, loose


def test_a_run_that_never_pays_is_not_tried_at_every_swap() -> None:
    """It used to be: a real history has a million swaps, and the replay never came back."""
    n = 30_000
    s, _, ts = series(2000e-12 * np.where(np.arange(n) % 2 == 0, 1.0, 1.02), 300)
    d = e.Side(checker=e.CHECK_TIME, value=60, actions=e.ACT_REMOVE, remove_bps=2_000, repeat=True)
    s.ts = ts[0] + (s.ts - ts[0]) / 300  # a swap every 12 seconds, for 100 hours
    r = e.run(req(start=float(ts[0]), days=n / 24 / 300, maxCostUsd=1e-6, gasUsdPerM=2, order=order(upper=d)), s)["rules"]
    assert r["runs"] == 0 and r["refused"] == r["unpaid"], r
    assert e.OFTEN < r["refused"] < e.OFTEN + 150, r["refused"]  # then once an hour


def test_expiry_stops_later_runs() -> None:
    # oscillating 2% hourly steps trigger an arbitrage swap every 3600s inside the 5% range (300 = 0.03% fee band)
    p = 2000e-12 * np.where(np.arange(24) % 2 == 0, 1.0, 1.02)
    s, _, ts = series(p, 300)
    # hourly timer repeating partial withdrawal: first execution is at +10800s, subsequent at +21600s+; 15000s expiry allows 1 run only
    d = e.Side(checker=e.CHECK_TIME, value=60, actions=e.ACT_REMOVE, remove_bps=2_000, repeat=True)
    r_open = e.run(req(start=float(ts[0]), days=5, gasUsdPerM=0, order=order(upper=d)), s)
    r_exp = e.run(req(start=float(ts[0]), days=5, gasUsdPerM=0, expirySec=15000, order=order(upper=d)), s)
    assert r_open["rules"]["runs"] >= 3, r_open["rules"]
    assert r_exp["rules"]["runs"] == 1, r_exp["rules"]


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("ok  ", t.__name__)
    print(f"{len(tests)} passed")
