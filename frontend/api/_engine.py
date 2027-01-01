"""Alucard backtest engine: replays real Uniswap swaps against a position with rules.

It runs the exact order the app's editor sends to the contract (the packed words of lib/rules.ts encodeRules), the way
src/Autopilot.sol and src/RuleBook.sol run it:
  * every pool condition reads the pool's price after each swap. The contract also requires that price to be near
    Chainlink (except single-shot removal-only exits); recorded pools use a 2-minute market proxy when Chainlink history
    is not loaded. A Chainlink price level (LINK) is replayed on the pool's price too: no Chainlink history is loaded
  * a swap of a step sells everything within the owner's slippage or the run reverts and waits (counted as refused)
  * a hold ("only if it lasts") needs the condition true for the whole time, from the first swap it was true at
    (a keeper pokes it there) to the run
  * TIME counts from the side's last run; FEES and APR from the fees the position earned since they were collected
  * a side runs at most once a minute (MIN_GAP); trailing stops follow the best price (keepers poke it)
  * a keeper executes `delay` seconds after the condition holds, if it still holds then (the contract re-checks)
  * take out -> the run's cost (our fee by kind of run, plus its gas) -> fees kept or paid out -> optional swap (slippage
    past the price before it) -> optional add (same range, or a new range around the price, after swapping to its
    mix) -> side updated. A position whose rule is used up stays open
  * a move takes everything to the other leg: holding a token, or into another pool (counted as the token it goes
    in as; that pool's fees are not modelled), and back into the same range or one centred on the price, after
    swapping to the range's mix

Fees use the validated swap replay of lp_study (lp_sim.swap_shares): each swap pays a unit of liquidity
overlap_fraction / pool_liquidity of its LP fee. Valid while the position is small next to the pool.

Not modelled, stated in the output: the position's own swaps do not move later prices; price manipulation; MEV.

Only numpy. Pure functions, so tests can import this file directly.
"""
from __future__ import annotations

import json
import math
import os
import time
from dataclasses import dataclass, field, replace

import numpy as np

LN = math.log(1.0001)
MIN_TICK, MAX_TICK = -887272, 887272
BPS = 10_000
CHECK_OFF, CHECK_EDGE, CHECK_TICK, CHECK_TIME, CHECK_TRAIL = 0, 1, 2, 3, 4
CHECK_LINK = 5  # the pair's Chainlink price against a level (replayed on the pool's price: see the caveats)
PRICED = (CHECK_EDGE, CHECK_TICK, CHECK_LINK, CHECK_TRAIL)
LEVELS = (CHECK_TICK, CHECK_LINK)  # a price level: a repeating one steps
COMBINE_NONE, COMBINE_AND, COMBINE_OR = 0, 1, 2
BASE_TIME = 1_767_225_600  # OrderState.BASE_TIME: stored times round up to the minute after this
ACT_KEEP_FEES, ACT_REMOVE, ACT_SWAP, ACT_ADD = 1, 2, 4, 8
ADD_SAME, ADD_CENTERED = 0, 1
MAX_RUNS = 5000
OFTEN = 2_000  # refused runs after which a side is tried hourly

QUOTE_RANK = ["USDC", "USDT", "DAI", "WETH", "ETH", "WBTC", "LINK"]
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_data")
_CACHE: dict[str, "Series"] = {}


# ---------------------------------------------------------------- data


@dataclass
class Series:
    key: str
    dec0: int
    dec1: int
    fee: float
    spacing: int
    token0: str
    token1: str
    ts: np.ndarray
    sp0: np.ndarray
    sp1: np.ndarray
    lpre: np.ndarray
    lpost: np.ndarray
    fee_raw: np.ndarray
    t0in: np.ndarray
    tick: np.ndarray  # tick after each swap
    # USD price of the quote token at each swap (None: the quote is USD, as in the recorded mainnet pools)
    quote_usd: np.ndarray | None = None
    # fee in the input token per unit of liquidity the swap crosses (arbitrage-only history; None: share of fee_raw)
    fee_per_l: np.ndarray | None = None
    # with fee_per_l: a row stands for a stretch of many swaps, which paid fees in both tokens (fee_per_l in token0, this in token1)
    fee1_per_l: np.ndarray | None = None
    own_l: np.ndarray | None = None  # the liquidity in lpre that is the position's own (it was really there)
    gas_usd: np.ndarray | None = None  # dollars for a million units of gas at each row (None: the request's one price)
    base0: bool | None = None  # whether token0 is the base (None: worked out from the symbols)
    # the real position's range, the fee growth inside it per unit of liquidity (token0, token1) and its size, row by
    # row: a replay that keeps that range earns from these, exactly, instead of from the estimate of the pool's growth
    inside: tuple | None = None
    use_inside: bool = True
    label: str = ""
    address: str = ""  # the recorded pool's address on Ethereum mainnet
    source: str = "recorded"  # "recorded": real mainnet swaps; "chainlink": one of our pools, see chain_series
    # rows that are swaps (None: all); a path replayed in a test may stay on a price without swapping
    swapped: np.ndarray | None = None
    # rows where the pool is close enough to the market for the contract to act (None: all), see near_market
    near: np.ndarray | None = None

    @property
    def base_is0(self) -> bool:
        """The base is the token people price ("1 WETH = x USDC"); same ranking as the frontend's lib/pools.ts."""
        if self.base0 is not None:
            return self.base0
        rank = lambda t: QUOTE_RANK.index(t) if t in QUOTE_RANK else len(QUOTE_RANK)  # noqa: E731
        return rank(self.token0) > rank(self.token1)

    def price(self, sp):
        """Base price in quote (USDC per WETH for the recorded pools) from a raw sqrt price."""
        t1per0 = np.square(sp) * 10.0 ** (self.dec0 - self.dec1)
        return t1per0 if self.base_is0 else 1.0 / t1per0

    def tick_at_price(self, price: float) -> float:
        t1per0 = price if self.base_is0 else 1.0 / price
        return math.log(t1per0 * 10.0 ** (self.dec1 - self.dec0)) / LN


BAND, STABLE_BAND = 200, 50  # Prices.BAND, STABLE_BAND: the most ticks a pool may be from Chainlink (2%, and 0.5% for two dollars)
DOLLARS = {"USDC", "USDT", "DAI"}
MARKET_LAG = 120  # seconds


def near_market(ts: np.ndarray, tick: np.ndarray, band: int) -> np.ndarray:
    """Stands in for "the pool is near Chainlink" in a record without Chainlink's prices: the pool is within the band of
    its own price two minutes before. One swap can throw a pool far off until the next one brings it back; the contract
    acts on none of those prices."""
    before = np.maximum(np.searchsorted(ts, ts - MARKET_LAG, side="right") - 1, 0)
    return np.abs(tick - tick[before]) <= band


def load(key: str) -> Series:
    if key in _CACHE:
        return _CACHE[key]
    z = np.load(os.path.join(DATA_DIR, f"{key}.npz"))
    m = json.loads(str(z["meta"]))
    sp1 = z["sp1"]
    s = Series(
        key=key, dec0=m["dec0"], dec1=m["dec1"], fee=m["fee"], spacing=m["spacing"], token0=m["token0"], token1=m["token1"],
        ts=z["ts"], sp0=z["sp0"], sp1=sp1, lpre=z["lpre"], lpost=z["lpost"], fee_raw=z["fee"], t0in=z["t0in"].astype(bool),
        tick=np.floor(2.0 * np.log(sp1) / LN).astype(np.int64),
    )
    s.label = POOL_LABELS.get(key, "")
    s.address = m.get("address", "")
    s.near = near_market(s.ts, s.tick, STABLE_BAND if {s.token0, s.token1} <= DOLLARS else BAND)
    quote = s.token1 if s.base_is0 else s.token0
    if quote in ("WETH", "ETH") and key != "eth_usdc_005":
        # values in USD: ETH's price from the ETH/USDC history at the same moments
        e = load("eth_usdc_005")
        s.quote_usd = _ffill(e.ts, e.price(e.sp1), s.ts)
    _CACHE[key] = s
    return s


# Real swaps of Ethereum mainnet Uniswap v3 pools, one or two per pair of our pools (lp_study/export_backtest.py,
# fetch_more.py). The frontend picks the one with the selected pool's tokens.
POOL_LABELS = {
    "eth_usdc_030": "ETH/USDC 0.30% (Ethereum mainnet)",
    "eth_usdc_005": "ETH/USDC 0.05% (Ethereum mainnet)",
    "wbtc_usdc_030": "WBTC/USDC 0.30% (Ethereum mainnet)",
    "wbtc_eth_005": "WBTC/WETH 0.05% (Ethereum mainnet)",
    "usdc_usdt_001": "USDC/USDT 0.01% (Ethereum mainnet)",
    "dai_usdc_001": "DAI/USDC 0.01% (Ethereum mainnet)",
    "link_eth_030": "LINK/WETH 0.30% (Ethereum mainnet)",
}
# a condition that watches another pool reads this pool's history (the same pair at another fee tier)
OTHER_POOL = {"eth_usdc_030": "eth_usdc_005", "eth_usdc_005": "eth_usdc_030"}


def other_series(s: Series, req: dict) -> Series:
    """The history of the pool a condition watches: the recorded pool of that pair (req["otherPool"]). Both pools must be
    mirrored, or neither: "falls" in one would mean "rises" in the other otherwise (see Placement.flip)."""
    key = str(req.get("otherPool") or OTHER_POOL.get(s.key, ""))
    if s.source != "recorded" or key not in POOL_LABELS:
        raise ValueError("This rule watches a pool that has no recorded history, so it cannot be replayed.")
    o = load(OTHER_POOL.get(key, key) if key == s.key else key)
    if (bool(req.get("otherBaseIs0", o.base_is0)) != o.base_is0) != (bool(req.get("baseIs0", s.base_is0)) != s.base_is0):
        raise ValueError("This rule watches a pool quoted the other way round, which the replay cannot follow.")
    return o


CHAIN_PREFIX = "sepolia:"  # "sepolia:<pool index>": one of our pools, history from Chainlink (chain_series)
def arb_swaps(ts, t1per0, L: float, fee_pips: int) -> dict:
    """The swaps that keep a pool on an outside price: after each new price an arbitrageur trades the pool to the edge
    of its fee band (price x (1 - fee) or price / (1 - fee)), the cheapest trade that removes the profit. Liquidity L is
    held constant. Returns the engine's swap fields; a price move that stays inside the band makes no swap."""
    f = fee_pips / 1e6
    band = math.sqrt(1.0 - f)
    out = {k: [] for k in ("ts", "sp0", "sp1", "fee", "fee_per_l", "t0in")}
    sp = math.sqrt(float(t1per0[0]))
    for t, p in zip(ts[1:], t1per0[1:]):
        se = math.sqrt(float(p))
        if se * band > sp:  # outside price above the band: buy token0 (token1 in) up to price x (1 - fee)
            tgt = se * band
            per_l = tgt - sp
            t0 = False
        elif se / band < sp:  # below: sell token0 (token0 in) down to price / (1 - fee)
            tgt = se / band
            per_l = 1.0 / tgt - 1.0 / sp
            t0 = True
        else:
            continue
        out["ts"].append(float(t))
        out["sp0"].append(sp)
        out["sp1"].append(tgt)
        out["fee_per_l"].append(per_l * f / (1.0 - f))
        out["fee"].append(L * per_l * f / (1.0 - f))
        out["t0in"].append(t0)
        sp = tgt
    return out


def _ffill(src_ts: np.ndarray, src_v: np.ndarray, at: np.ndarray) -> np.ndarray:
    i = np.searchsorted(src_ts, at, side="right") - 1
    return src_v[np.clip(i, 0, len(src_v) - 1)]


def chain_series(pool_index: int, since: float) -> Series:
    """One of our Sepolia pools, from the chain only: the pair's price is its two tokens' Chainlink USD prices (every
    round of the feeds, read through Prices, the contract's own token list), the pool's fee tier and tick spacing
    are its own, and its liquidity today sets the price impact of your own swaps. The pool itself has almost no swaps
    on a testnet, so the swaps are the arbitrage trades that would have kept it on the Chainlink price (arb_swaps):
    fees are only those trades' fees, a lower bound for a pool that also has ordinary traders. Every unit of liquidity
    in range earns the same fee per price move, so fees do not depend on how much the testnet pool holds."""
    import _chain  # noqa: PLC0415  (only needed for these pools)

    dep = _chain.deployment()
    core = dep["core"]
    pools = [(k, v) for k, v in dep["pools"].items() if int(v.get("poolIndex", -1)) == pool_index]
    if not pools:
        raise ValueError(f"unknown pool index {pool_index}")
    name, pk = pools[0]
    sym = {a.lower(): s for s, a in dep["tokens"].items()}
    sym["0x0000000000000000000000000000000000000000"] = "ETH"
    t0, t1 = pk["currency0"], pk["currency1"]
    s0, s1 = sym.get(t0.lower(), t0), sym.get(t1.lower(), t1)

    def usd_series(token: str):
        agg, fdec, tdec = _chain.feed_of(core["prices"], token)
        h = _chain.feed_history(agg, since)
        if not h:
            raise ValueError(f"no Chainlink price for {sym.get(token.lower(), token)}")
        if len(h) == 1:  # a feed that never changed (the testnet USDT feed is a fixed $1): flat since `since`
            h = [(int(min(since, h[0][0])), h[0][1]), (int(time.time()), h[0][1])]
        return np.array([x[0] for x in h], dtype=np.float64), np.array([x[1] for x in h], dtype=np.float64) / 10**fdec, tdec

    ts0, p0, dec0 = usd_series(t0)
    ts1, p1, dec1 = usd_series(t1)
    start = max(ts0[0], ts1[0])
    ts = np.unique(np.concatenate([ts0, ts1]))
    ts = ts[ts >= start]
    u0, u1 = _ffill(ts0, p0, ts), _ffill(ts1, p1, ts)
    t1per0 = u0 / u1 * 10.0 ** (dec1 - dec0)  # raw units, like the pool's price

    L = float(_chain.pool_liquidity(core["ruleBook"], pool_index))
    sw = arb_swaps(ts, t1per0, L, int(pk["fee"]))
    if len(sw["ts"]) < 2:
        raise ValueError("the Chainlink price of this pair has not moved enough to trade")
    sts = np.array(sw["ts"])
    sp1 = np.array(sw["sp1"])
    s = Series(
        key=f"{CHAIN_PREFIX}{pool_index}", dec0=dec0, dec1=dec1, fee=int(pk["fee"]) / 1e6, spacing=int(pk["tickSpacing"]),
        token0=s0, token1=s1, ts=sts, sp0=np.array(sw["sp0"]), sp1=sp1, lpre=np.full(len(sts), L),
        lpost=np.full(len(sts), L), fee_raw=np.array(sw["fee"]), t0in=np.array(sw["t0in"], dtype=bool),
        fee_per_l=np.array(sw["fee_per_l"]),
        tick=np.floor(2.0 * np.log(sp1) / LN).astype(np.int64),
        source="chainlink",
    )
    base, quote = (s0, s1) if s.base_is0 else (s1, s0)
    s.label = f"{base}/{quote} {int(pk['fee']) / 1e4:g}% (our {'Unichain Sepolia' if dep.get('chainId') == 1301 else 'Sepolia'} pool, Chainlink prices)"
    q_ts, q_p = (ts1, p1) if s.base_is0 else (ts0, p0)
    s.quote_usd = _ffill(q_ts, q_p, sts)
    return s


def series_for(req: dict, since: float | None = None) -> Series:
    key = str(req.get("pool", "eth_usdc_030"))
    if key.startswith(CHAIN_PREFIX):
        import _chain  # noqa: PLC0415

        _chain.use(req.get("chainId"))
        days = float(req.get("days", 30))
        start = float(req.get("start", 0)) or (time.time() - days * 86400)
        return chain_series(int(key[len(CHAIN_PREFIX):]), since if since is not None else start - 86400)
    if key not in POOL_LABELS:
        raise ValueError(f"unknown pool {key}")
    return load(key)


# ---------------------------------------------------------------- Uniswap math (raw units, as in lp_study/univ3.py)


def sqrt_at(tick) -> float:
    return 1.0001 ** (tick / 2.0)


def amounts(L: float, sp: float, sa: float, sb: float) -> tuple[float, float]:
    spc = min(max(sp, sa), sb)
    return L * (1.0 / spc - 1.0 / sb), L * (spc - sa)


def liquidity_for(sp: float, sa: float, sb: float, a0: float, a1: float) -> float:
    if sp <= sa:
        return a0 / (1 / sa - 1 / sb)
    if sp >= sb:
        return a1 / (sb - sa)
    return min(a0 / (1 / sp - 1 / sb), a1 / (sp - sa))


def overlap_frac(sp0, sp1, sa, sb):
    lo_p, hi_p = np.minimum(sp0, sp1), np.maximum(sp0, sp1)
    lo, hi = np.maximum(lo_p, sa), np.minimum(hi_p, sb)
    up = sp1 > sp0
    ok = (hi > lo) & (hi_p > lo_p)
    with np.errstate(divide="ignore", invalid="ignore"):
        num = np.where(up, hi - lo, 1.0 / lo - 1.0 / hi)
        den = np.where(up, hi_p - lo_p, 1.0 / lo_p - 1.0 / hi_p)
        return np.clip(np.where(ok, num / den, 0.0), 0.0, 1.0)


def floor_to(t: float, s: int) -> int:
    return int(math.floor(t / s) * s)


def min_usable(s: int) -> int:
    return math.ceil(MIN_TICK / s) * s


def max_usable(s: int) -> int:
    return math.floor(MAX_TICK / s) * s


def stored_time(t: float) -> float:
    """A time as the contract stores it: minutes after BASE_TIME, rounded up."""
    if t <= BASE_TIME:
        return t
    return BASE_TIME + math.ceil((t - BASE_TIME) / 60) * 60


# ---------------------------------------------------------------- the order: packed words (src/libraries/OrderState.sol)
#
# The engine runs the exact words the editor sends to the contract (lib/rules.ts encodeRules), so the editor's encoding
# is written once. Absolute price levels are moved to the backtest window: a level x ticks from today's price is set
# x ticks from the window's first price (a log-price shift, so "5% below today" stays "5% below the window's start").

CHECK_FEES, CHECK_APR = 6, 7
CHECK_EXTERNAL = 8  # a "when" card (a contract): it cannot be replayed on history, so it never fires here
ACT_MOVE = 16
LEG_IDLE, LEG_RANGE, LEG_CENTERED = 1, 2, 3
MIN_GAP = 60  # Autopilot.MIN_GAP: a side runs at most once in this many seconds after its last run
MIN_APR_TIME = 3600  # Rules.MIN_APR_TIME


def _s24(x: int) -> int:
    x &= 0xFFFFFF
    return x - 0x1000000 if x >= 0x800000 else x


@dataclass
class Side:
    edge: int = 0
    checker: int = 0
    value: int = 0
    check_pool: str = "own"  # "own": the leg's pool, "home": the position's pool, "other": the other recorded pool
    actions: int = 0
    remove_bps: int = 0
    swap_to_token1: bool = False
    add_mode: int = 0
    repeat: bool = False
    shape: int = 0
    last_run: float = 0.0
    checker2: int = 0
    value2: int = 0
    check_pool2: str = "own"
    combine: int = 0
    hold_min: int = 0
    best: int = 0  # TRAIL: the best tick seen
    runs_left: int = 0
    armed: float = 0.0  # a side with a hold: when its condition was first seen true (0 = not now)

    def conds(self):
        """(checker, value, pool) of condition A and, if any, condition B."""
        out = [(self.checker, self.value, self.check_pool)]
        if self.combine != COMBINE_NONE and self.checker2 != CHECK_OFF:
            out.append((self.checker2, self.value2, self.check_pool2))
        return out

    def trail_pool(self) -> str | None:
        return next((p for c, _, p in self.conds() if c == CHECK_TRAIL), None)



def decode_word(w: int, home_index: int) -> Side:
    """OrderState.decodeSide, with pool indexes named by role."""
    def pool(i: int) -> str:
        return "own" if i == 0 else "home" if i == home_index else "other"
    m = (w >> 150) & 0xFFFFFF
    return Side(
        edge=_s24(w), checker=(w >> 24) & 0x3F, value=_s24(w >> 30), check_pool=pool((w >> 54) & 0xFFFFFF),
        checker2=(w >> 78) & 0x3F, value2=_s24(w >> 84), check_pool2=pool((w >> 108) & 0xFFFFFF), combine=(w >> 132) & 3,
        hold_min=(w >> 134) & 0xFFFF, last_run=0.0 if m == 0 else BASE_TIME + m * 60.0, best=_s24(w >> 174),
        actions=(w >> 198) & 0x1F, remove_bps=(w >> 206) & 0x3FFF, swap_to_token1=bool((w >> 220) & 1),
        add_mode=(w >> 221) & 7, repeat=bool((w >> 224) & 1), runs_left=(w >> 225) & 0x7F, shape=(w >> 232) & 0x3FFFFF,
    )


def encode_word(d: Side, home_index: int = 0, other_index: int = 2) -> int:
    """OrderState.encodeSide, for tests (the app sends words made by lib/rules.ts)."""
    def pool(p: str) -> int:
        return 0 if p == "own" else home_index if p == "home" else other_index
    def u24(x: int) -> int:
        return x & 0xFFFFFF
    m = 0 if d.last_run == 0 else max(1, math.ceil((d.last_run - BASE_TIME) / 60))
    return (u24(d.edge) | (d.checker << 24) | (u24(d.value) << 30) | (pool(d.check_pool) << 54) | (d.checker2 << 78)
            | (u24(d.value2) << 84) | (pool(d.check_pool2) << 108) | (d.combine << 132) | (d.hold_min << 134) | (m << 150)
            | (u24(d.best) << 174) | (d.actions << 198) | (d.remove_bps << 206) | (int(d.swap_to_token1) << 220)
            | (d.add_mode << 221) | (int(d.repeat) << 224) | (d.runs_left << 225) | (d.shape << 232))


@dataclass
class Placement:
    """How the words' absolute ticks map onto the series: tick = entry + sign x (word tick - ref)."""
    flip: bool  # the series lists the pair's tokens the other way round
    own_ref: int
    own_entry: int
    other_ref: int = 0
    other_entry: int = 0
    spacing_ratio: float = 1.0  # tick spacing of the pool the words were made for / the series' spacing

    def level(self, v: int, pool: str) -> int:
        ref, entry = (self.other_ref, self.other_entry) if pool == "other" else (self.own_ref, self.own_entry)
        if not self.flip:
            return entry + (v - ref)
        # Mirrored: a tick is the price rounded down, so the series' entry tick is -(entry the other way) - 1. The level
        # the other way is (-entry - 1) + (v - ref), and "under L" there is "at or over -L" here (likewise "at or over U"
        # is "under -U"): so -((-entry - 1) + (v - ref)), not one tick off.
        return entry + 1 - (v - ref)


def place_side(d: Side, pl: Placement) -> Side:
    """A side made for today's pool, moved to the series: price levels shifted (and mirrored if the series quotes the
    pair the other way round: ticks change sign, a swap goes to the other token, a one-sided range's widths swap)."""
    e = replace(d)
    if e.checker in LEVELS:
        e.value = pl.level(e.value, e.check_pool)
    if e.combine != COMBINE_NONE and e.checker2 in LEVELS:
        e.value2 = pl.level(e.value2, e.check_pool2)
    if e.actions & ACT_ADD and e.add_mode == ADD_CENTERED and pl.spacing_ratio != 1.0:
        # widths are counted in tick spacings: keep the same width in price on a pool of another spacing
        def scale(w: int) -> int:
            return min(2047, max(1, round(w * pl.spacing_ratio))) if w else 0
        e.shape = scale(e.shape & 2047) | (scale((e.shape >> 11) & 2047) << 11)
    if pl.flip:
        if e.actions & ACT_SWAP:
            e.swap_to_token1 = not e.swap_to_token1
        if e.actions & ACT_ADD and e.add_mode == ADD_CENTERED:
            e.shape = ((e.shape & 2047) << 11) | ((e.shape >> 11) & 2047)
    return e


# ---------------------------------------------------------------- simulation


@dataclass
class Params:
    gas_usd_per_m: float = 0.0  # what a million units of gas cost, in dollars
    slippage_steps: int = 10  # x10 ticks, like Order.maxSlippage
    delay_s: float = 12.0
    max_cost_usd: float = 0.0  # the most a run may pay for its gas (Autopilot.Config.maxCostCents); 0 = no limit given
    poke_s: float = 0.0  # how often someone notes a new best price for a trailing side (0 = at every swap)
    expiry_s: float = 0.0  # relative seconds after start when the rule expires (0 = no expiry)


MOVE_FEE, EXIT_FEE, FEES_FEE = 0.0005, 0.0015, 0.02  # Autopilot.FEE_BPS, EXIT_FEE_BPS, FEES_FEE_BPS
FEE_CAP_USD = 100.0  # Autopilot.FEE_CAP
GAS_MARGIN = 1.2  # Prices.GAS_MARGIN_BPS: the keeper's reward
MAX_COST = 0.10  # Autopilot.MAX_COST_BPS: gas is never more of what a run moves
FEES_COST = 0.02  # Autopilot.FEES_COST_BPS: fees are moved only when that costs at most this much of them


def gas_units(d: Side, waits: bool = False) -> float:
    """Prices.runGas, in millions."""
    if waits:
        return 0.7
    if d.actions & ACT_MOVE or (d.actions & ACT_ADD and d.add_mode == ADD_CENTERED):
        return 1.25
    if d.actions & ACT_ADD:
        return 0.75
    return 0.62 if d.actions & ACT_SWAP else 0.48


@dataclass
class Plan:
    """The second leg: where the money waits (held tokens) and how it comes back."""
    home_kind: int  # LEG_RANGE or LEG_CENTERED
    home_a: int
    home_b: int
    away_kind: int  # LEG_IDLE, or a range in another pool (parked: modelled as holding the shared token)
    shared: str | None  # "token0" / "token1" / "both": the token of this pool the parking pool also has


@dataclass
class State:
    L: float = 0.0
    tl: int = 0
    tu: int = 0
    f0: float = 0.0  # uncollected fees of the position, raw
    f1: float = 0.0
    w0: float = 0.0  # owner's wallet (everything paid out), raw
    w1: float = 0.0
    sides: dict = field(default_factory=dict)  # the live leg's sides
    open: bool = True
    keeper_usd: float = 0.0
    fees_usd: float = 0.0  # fees earned, valued when collected
    runs: int = 0
    in_range_s: float = 0.0
    live_s: float = 0.0
    home: bool = True  # the live leg is the position
    other_sides: dict = field(default_factory=dict)  # the other leg's sides, kept for the way back
    held0: float = 0.0  # held while away, raw
    held1: float = 0.0
    moves: int = 0
    row: int = 0  # the swap row up to which f0 and f1 are counted


def _copy(st: State) -> State:
    return replace(st, sides={n: replace(x) for n, x in st.sides.items()}, other_sides={n: replace(x) for n, x in st.other_sides.items()})


class Sim:
    def __init__(self, s: Series, i0: int, i1: int, p: Params, other: Series | None, plan: Plan | None = None):
        self.s, self.i0, self.i1, self.p, self.other, self.plan = s, i0, i1, p, other, plan
        self.events: list[dict] = []
        self.samples: dict[int, float] = {}
        self.ranges: dict[int, tuple[float, float]] = {}
        # the other pool's row at each of our swaps
        if other is not None:
            self.other_row = np.clip(np.searchsorted(other.ts, s.ts, side="right") - 1, 0, len(other.ts) - 1)
        self._avg_cache: dict[tuple, tuple] = {}
        self.failed = 0
        self.unpaid = 0  # of those, the runs whose gas the owner's limit (or 10% of the money) would not cover
        self.waited_s = 0.0  # how long due steps waited in all

    def usd(self, a0: float, a1: float, sp: float, k: int | None = None) -> float:
        """Value in USD at swap row k: the quote token's USD price of that moment (the window's start when k is None)."""
        s = self.s
        price = float(s.price(sp))
        h0, h1 = a0 / 10**s.dec0, a1 / 10**s.dec1
        v = h0 + h1 * price if not s.base_is0 else h0 * price + h1  # in quote units
        q = s.quote_usd
        return v * (1.0 if q is None else float(q[self.i0 if k is None else k]))

    @property
    def quote_usd(self) -> float:
        q = self.s.quote_usd
        return 1.0 if q is None else float(q[self.i0])

    # ---- prices
    def px(self, pool: str, i: int, j: int) -> tuple[np.ndarray, np.ndarray]:
        """RuleBook.tickOf right after each of our rows i..j-1: the pool's tick, and whether it is near the market."""
        if pool == "other":
            if self.other is None:
                raise ValueError("a condition reads another pool, but no other pool's history is loaded")
            rows, s = self.other_row[i:j], self.other
        else:
            rows, s = slice(i, j), self.s
        t = s.tick[rows].astype(np.int64)
        return np.ones(j - i, dtype=bool) if s.near is None else s.near[rows], t

    def _market(self, pool: str, k: int) -> int:
        """Where a trailing side starts (RuleBook._startTrail): the pool's tick, or the market's while the pool is off it."""
        pool = "other" if pool == "other" else "own"
        ok, t = self.px(pool, k, k + 1)
        while not ok[0] and k > 0:
            k -= 1
            ok, t = self.px(pool, k, k + 1)
        return int(t[0])

    def _pool_of(self, st: State, pool: str) -> str:
        """A condition's pool by role: the leg's own pool is the position's pool, unless the money is parked elsewhere."""
        if pool == "own" and not st.home and self.plan and self.plan.away_kind != LEG_IDLE:
            raise ValueError("a condition reads the parking pool's price, which this backtest does not have")
        return "other" if pool == "other" else "own"

    # ---- fees of the live position, for FEES and APR (Rules.feeBps)
    def _earned(self, st: State, i: int, j: int) -> tuple[np.ndarray, np.ndarray]:
        """Fees of the position at rows i..j-1: what it holds at st.row plus what every swap after that adds."""
        s = self.s
        n = j - i
        if st.L <= 0 or n <= 0:
            return np.full(n, st.f0), np.full(n, st.f1)
        since = min(st.row, i)
        sl = slice(since + 1, j)
        sa, sb = sqrt_at(st.tl), sqrt_at(st.tu)
        frac = overlap_frac(s.sp0[sl], s.sp1[sl], sa, sb)
        if s.inside is not None and s.use_inside and (st.tl, st.tu) == s.inside[:2]:
            # the same range as the real position: the pool's own counter for it. More money than the position had there
            # shares the same fees with everyone in range (none flow when the price is out of it)
            tl_, tu_, g0_, g1_, own = s.inside
            prev = np.concatenate([[0.0], own[:-1]])[sl]
            part = st.L * s.lpre[sl] / np.maximum(s.lpre[sl] + np.maximum(st.L - prev, 0.0), 1.0)
            c0, c1 = (np.concatenate([[0.0], np.cumsum(part * x[sl])]) for x in (g0_, g1_))
            return (st.f0 + c0)[i - since :], (st.f1 + c1)[i - since :]
        if s.fee1_per_l is not None:
            # a row here is many swaps: a price back where it was still traded, and earned for a range that holds it
            same = s.sp0[sl] == s.sp1[sl]
            frac = np.where(same, (s.sp1[sl] >= sa) & (s.sp1[sl] < sb), frac)
            # more money in the range than the position really had there shares the same fees with everyone else in it
            extra = np.maximum(st.L - (0.0 if s.own_l is None else s.own_l[sl]), 0.0)
            part = st.L * frac * s.lpre[sl] / np.maximum(s.lpre[sl] + extra, 1.0)
            c0, c1 = (np.concatenate([[0.0], np.cumsum(part * x[sl])]) for x in (s.fee_per_l, s.fee1_per_l))
            return (st.f0 + c0)[i - since :], (st.f1 + c1)[i - since :]
        if s.fee_per_l is not None:
            earned = st.L * frac * s.fee_per_l[sl]
        else:
            start_in = (s.sp0[sl] >= sa) & (s.sp0[sl] <= sb)
            earned = st.L * frac / (np.where(start_in, s.lpre[sl], s.lpost[sl]) + st.L) * s.fee_raw[sl]
        t0 = s.t0in[sl]
        c0 = np.concatenate([[0.0], np.cumsum(np.where(t0, earned, 0.0))])
        c1 = np.concatenate([[0.0], np.cumsum(np.where(t0, 0.0, earned))])
        return (st.f0 + c0)[i - since :], (st.f1 + c1)[i - since :]

    def fee_bps(self, st: State, i: int, j: int) -> tuple[np.ndarray, np.ndarray]:
        n = j - i
        if st.L <= 0 or not st.home:
            return np.zeros(n, dtype=bool), np.zeros(n)
        ok, a = self.px("own", i, j)
        f0, f1 = self._earned(st, i, j)
        sp = np.power(1.0001, a / 2.0)
        sa, sb = sqrt_at(st.tl), sqrt_at(st.tu)
        spc = np.clip(sp, sa, sb)
        p0, p1 = st.L * (1.0 / spc - 1.0 / sb), st.L * (spc - sa)
        base = p0 * sp * sp + p1
        val = f0 * sp * sp + f1
        with np.errstate(divide="ignore", invalid="ignore"):
            bps = np.where(base > 0, val * BPS / base, 0.0)  # exact, like Rules (no rounding to whole bps)
        return ok & (base > 0), bps

    # ---- conditions
    def _cond_mask(self, st: State, slot: str, d: Side, cond: tuple, i: int, j: int, best: np.ndarray | None) -> np.ndarray:
        checker, value, pool = cond
        ts = self.s.ts[i:j]
        if checker == CHECK_TIME:
            return ts >= d.last_run + value * 60
        if checker == CHECK_EXTERNAL:
            return np.zeros(j - i, dtype=bool)
        if checker in (CHECK_FEES, CHECK_APR):
            ok, bps = self.fee_bps(st, i, j)
            if checker == CHECK_FEES:
                return ok & (bps >= value)
            clock = max(x.last_run for x in st.sides.values())
            elapsed = ts - clock
            with np.errstate(divide="ignore", invalid="ignore"):
                rate = np.where(elapsed > 0, bps * 365 * 86400 / np.maximum(elapsed, 1), 0.0)
            return ok & (elapsed >= MIN_APR_TIME) & (rate < value)
        ok, t = self.px(self._pool_of(st, pool), i, j)
        if checker == CHECK_EDGE:
            return ok & ((t >= st.tu + value) if slot == "upper" else (t < st.tl - value))
        if checker in (CHECK_TICK, CHECK_LINK):
            return ok & ((t >= value) if slot == "upper" else (t < value))
        if checker == CHECK_TRAIL:
            b = best if best is not None else np.full(j - i, d.best)
            return ok & ((t >= b + value) if slot == "upper" else (t < b - value))
        return np.zeros(j - i, dtype=bool)

    def _best(self, st: State, slot: str, d: Side, i: int, j: int) -> np.ndarray | None:
        """A trailing side's best tick at rows i..j-1: someone pokes each new best (the keeper does)."""
        pool = d.trail_pool()
        if pool is None:
            return None
        ok, t = self.px(self._pool_of(st, pool), i, j)
        if self.p.poke_s:
            # someone looks only now and then: a new best counts from the first swap of each stretch of `poke_s`
            turn = np.floor(self.s.ts[max(i - 1, 0) : j] / self.p.poke_s)
            first = np.diff(turn) > 0 if i > 0 else np.concatenate([[True], np.diff(turn) > 0])
            ok = ok & first
        if slot == "upper":
            return np.minimum(d.best, np.minimum.accumulate(np.where(ok, t, d.best)))
        return np.maximum(d.best, np.maximum.accumulate(np.where(ok, t, d.best)))

    def met(self, st: State, slot: str, d: Side, i: int, j: int) -> np.ndarray:
        """Rules.met at rows i..j-1: the side's conditions (no hold, no MIN_GAP)."""
        return self._met(st, slot, d, i, j)[0]

    def _met(self, st: State, slot: str, d: Side, i: int, j: int) -> tuple[np.ndarray, list[np.ndarray]]:
        best = self._best(st, slot, d, i, j)
        cs = d.conds()
        masks = [self._cond_mask(st, slot, d, c, i, j, best) for c in cs]
        m = masks[0]
        if len(cs) == 2:
            m = (m & masks[1]) if d.combine == COMBINE_AND else (m | masks[1])
        return m, masks

    def _surely_not(self, st: State, d: Side, m: np.ndarray, masks: list[np.ndarray], i: int, j: int) -> np.ndarray:
        """RuleBook._surelyNot at rows i..j-1: false whatever a condition that cannot be judged yet (a fee rate in its first
        hour, a price while its pool is off the market) would say. Only then is a hold forgotten."""
        clock = max(x.last_run for x in st.sides.values())
        young = self.s.ts[i:j] - clock < MIN_APR_TIME
        far = lambda c, pool: c in PRICED and ~self.px(self._pool_of(st, pool), i, j)[0]  # noqa: E731
        no = [~x & ~(young & (c == CHECK_APR)) & ~np.bool_(far(c, pool)) for x, (c, _, pool) in zip(masks, d.conds())]
        if len(no) == 1:
            return no[0]
        return (no[0] | no[1]) if d.combine == COMBINE_AND else (no[0] & no[1])

    def _armed(self, st: State, slot: str, d: Side, i: int, j: int) -> tuple[np.ndarray, np.ndarray]:
        """(met, armed) at rows i..j-1: a hold begins at the first row its conditions are true (poke notes it there) and is
        kept until one where they surely are not. A hold that began before row i carries d.armed; 0 = none."""
        m, masks = self._met(st, slot, d, i, j)
        ts = self.s.ts[i:j]
        n = len(m)
        at = np.arange(n)
        cleared = np.maximum.accumulate(np.where(self._surely_not(st, d, m, masks, i, j), at, -1))
        # the first true row after the last one that cleared it
        nxt = np.full(n + 1, n)
        nxt[:n] = np.minimum.accumulate(np.where(m, at, n)[::-1])[::-1]
        first = nxt[cleared + 1]
        armed = np.where(first <= at, ts[np.minimum(first, n - 1)], 0.0)
        if d.armed > 0:
            armed = np.where(cleared < 0, d.armed, armed)
        return m, armed

    def mask(self, st: State, slot: str, d: Side, i: int, j: int) -> np.ndarray:
        ts = self.s.ts[i:j]
        if d.hold_min:
            m, armed = self._armed(st, slot, d, i, j)
            m = m & (ts >= armed + d.hold_min * 60)
        else:
            m = self.met(st, slot, d, i, j)
        # Steps.priced: nothing runs while the pool is off the market. Autopilot.MIN_GAP: at most once a minute after the
        # side's last run (kept to the minute)
        return m & self.px("own", i, j)[0] & (ts >= d.last_run + MIN_GAP)

    def cond_at(self, st: State, slot: str, d: Side, k: int) -> bool:
        return bool(self.mask(st, slot, d, k, k + 1)[0])

    def _carry(self, st: State, slot: str, d: Side, i: int, j: int) -> None:
        """What pokes at rows i..j-1 leave in a side: the best price of a trailing side, the arming of a hold."""
        if j <= i:
            return
        if d.hold_min:
            d.armed = float(self._armed(st, slot, d, i, j)[1][-1])
        b = self._best(st, slot, d, i, j)
        if b is not None:
            d.best = int(b[-1])

    def move_best(self, st: State, i: int, k: int) -> None:
        """Keepers poke every side at each swap of rows i+1..k."""
        for slot, d in st.sides.items():
            if d.checker != CHECK_OFF:
                self._carry(st, slot, d, i + 1, k + 1)

    def rearm(self, st: State, k: int, ran: str | None) -> None:
        """After a run at row k the keeper pokes again: a hold whose condition is still true stays armed (the side
        that ran, or sides that just entered play, from now), one that is false is forgotten."""
        for slot, d in st.sides.items():
            if d.checker == CHECK_OFF or not d.hold_min:
                continue
            if slot == ran:
                d.armed = 0.0
            d.armed = float(self._armed(st, slot, d, k, k + 1)[1][0])

    def first_true(self, st: State, slot: str, d: Side, i: int) -> int | None:
        """First row >= i where the side can run (searches in growing chunks)."""
        end = self.i1
        step = 4096
        d = replace(d)  # trailing best moves while scanning; keep the side itself unchanged
        while i < end:
            j = min(end, i + step)
            hit = np.flatnonzero(self.mask(st, slot, d, i, j))
            if len(hit):
                return i + int(hit[0])
            self._carry(st, slot, d, i, j)
            i = j
            step *= 4
        return None

    def _after_delay(self, j: int) -> int:
        k = int(np.searchsorted(self.s.ts, self.s.ts[j] + self.p.delay_s, side="left"))
        return max(k, j)

    def next_event(self, st: State, slot: str, d: Side, start: int) -> int | None:
        j = self.first_true(st, slot, d, start)
        return None if j is None else self._after_delay(j)

    # ---- fees and time in range for swaps (i, k]
    def accrue(self, st: State, i: int, k: int) -> None:
        if k <= i:
            return
        s = self.s
        if st.L > 0:
            f0, f1 = self._earned(st, i, k + 1)
            sa, sb = sqrt_at(st.tl), sqrt_at(st.tu)
            for idx in [x for x in self.samples_wanted if i < x <= k]:
                r = idx - i
                a0, a1 = amounts(st.L, s.sp1[idx], sa, sb)
                self.samples[idx] = self.usd(st.w0 + a0 + f0[r], st.w1 + a1 + f1[r], s.sp1[idx], idx)
                self.ranges[idx] = (st.tl, st.tu)
            st.f0, st.f1, st.row = float(f0[-1]), float(f1[-1]), k
            dur = np.diff(s.ts[i : k + 1])
            inr = (s.sp1[i + 1 : k + 1] >= sa) & (s.sp1[i + 1 : k + 1] <= sb)
            st.in_range_s += float(np.sum(dur * inr))
            st.live_s += float(np.sum(dur))
        else:
            st.row = k
            for idx in [x for x in self.samples_wanted if i < x <= k]:
                self.samples[idx] = self.usd(st.w0 + st.held0, st.w1 + st.held1, s.sp1[idx], idx)

    # ---- swaps
    def swap(self, w0: float, w1: float, zero_for_one: bool, k: int, stop: float | None = None):
        """Sell all of one token at the pool's liquidity at that moment, within maxSlippage of the price before it, or
        stop earlier at `stop` (a sqrt price: the mix a range needs). As in the contract, a swap the slippage limit would
        cut short makes the whole run revert and wait: None."""
        s, p = self.s, self.p
        amount_in = w0 if zero_for_one else w1
        if amount_in <= 0:
            return w0, w1, ""
        ref = int(s.tick[k])
        slip = p.slippage_steps * 10
        sl = sqrt_at(max(MIN_TICK + 1, min(MAX_TICK - 1, ref - slip if zero_for_one else ref + slip)))
        to_mix = stop is not None and (stop > sl if zero_for_one else stop < sl)
        if to_mix:
            sl = stop
        sp = float(s.sp1[k])
        if (zero_for_one and sl >= sp) or (not zero_for_one and sl <= sp):
            return (w0, w1, "") if to_mix else None
        L = float(s.lpost[k])
        net = amount_in * (1 - s.fee)
        used = min(net, L * (1 / sl - 1 / sp)) if zero_for_one else min(net, L * (sl - sp))
        if used < net and not to_mix:
            return None  # SlippageLimit: the run waits
        if zero_for_one:  # token0 in, price falls
            sp_new = L * sp / (L + used * sp)
            return w0 - used / (1 - s.fee), w1 + L * (sp - sp_new), f"swapped to {s.token1.replace('WETH', 'ETH')}"
        sp_new = sp + used / L
        return w0 + L * (1 / sp - 1 / sp_new), w1 - used / (1 - s.fee), f"swapped to {s.token0.replace('WETH', 'ETH')}"

    def zap(self, w0: float, w1: float, tl: int, tu: int, k: int):
        """MixPlanner.plan + Autopilot's swap: sell towards the range's mix, stopping where what is left fits it. The
        contract walks the pool's liquidity tick by tick; the backtest has one liquidity per moment, so it plans with
        that. Both count the swap fee on what goes in."""
        s = self.s
        sp, sa, sb, L = float(s.sp1[k]), sqrt_at(tl), sqrt_at(tu), float(s.lpost[k])
        if sp <= sa:
            return self.swap(w0, w1, False, k) if w1 > 0 else (w0, w1, "")
        if sp >= sb:
            return self.swap(w0, w1, True, k) if w0 > 0 else (w0, w1, "")
        n0, n1 = amounts(1.0, sp, sa, sb)
        want1 = (w0 * sp * sp + w1) * n1 / (n0 * sp * sp + n1)
        if abs(w1 - want1) < 1e-12 * max(w1, 1.0):
            return w0, w1, ""
        zero_for_one = w1 < want1

        def too_much1(q: float) -> bool:
            h0, h1 = w0, w1
            if q >= sp:
                spent = L * (q - sp) / (1 - s.fee)
                if spent > h1:
                    return False
                h1, h0 = h1 - spent, h0 + L * (1 / sp - 1 / q)
            else:
                spent = L * (1 / q - 1 / sp) / (1 - s.fee)
                if spent > h0:
                    return True
                h0, h1 = h0 - spent, h1 + L * (sp - q)
            m0, m1 = amounts(1.0, q, sa, sb)
            return h1 * m0 > h0 * m1

        lo, hi = (sa, sp) if zero_for_one else (sp, sb)
        for _ in range(60):
            q = (lo + hi) / 2
            if too_much1(q):
                lo = q
            else:
                hi = q
        return self.swap(w0, w1, zero_for_one, k, stop=hi if zero_for_one else lo)

    # ---- taking tokens out (shared by runs and moves)
    def _take(self, st: State, d: Side, k: int):
        """Take out what the side says, then the run's cost (Autopilot._takeOut and _charge), then sell. Returns (new
        state, w0, w1, pay0, pay1, note): what is carried on, and the fees sent to the owner. None: the run waits."""
        s, p = self.s, self.p
        sp = float(s.sp1[k])
        new = _copy(st)
        if new.home:
            sa, sb = sqrt_at(st.tl), sqrt_at(st.tu)
            remove_l = (new.L if d.remove_bps >= BPS else new.L * d.remove_bps / BPS) if d.actions & ACT_REMOVE else 0.0
            a0, a1 = amounts(remove_l, sp, sa, sb)
            f0, f1 = new.f0, new.f1  # every modifyLiquidity collects all fees
            new.fees_usd += self.usd(f0, f1, sp, k)
            w0, w1 = a0 + f0, a1 + f1
            new.L -= remove_l
            new.f0 = new.f1 = 0.0
        else:  # leaving a waiting leg: the held tokens
            w0, w1, f0, f1 = new.held0, new.held1, 0.0, 0.0
            new.held0 = new.held1 = 0.0
        value = self.usd(w0, w1, sp, k)
        if value <= 0:
            return None  # NothingToMove
        # going out to plain tokens has its own price; coming back is a move
        waits = bool(d.actions & ACT_MOVE) and st.home and self.plan is not None and self.plan.away_kind == LEG_IDLE
        gas = gas_units(d, waits) * (p.gas_usd_per_m if s.gas_usd is None else float(s.gas_usd[k]))
        cost = gas * GAS_MARGIN
        offer = min(cost, value * MAX_COST, p.max_cost_usd or math.inf)
        if offer < gas:
            self.unpaid += 1
            return None  # the run would not repay its gas: no keeper sends it
        only_fees = not d.actions & ACT_MOVE and (not d.actions & ACT_REMOVE or d.remove_bps == 0)
        if only_fees and cost > value * FEES_COST:
            return None  # NotWorthIt: wait for more fees
        # into plain tokens is leaving, like an exit; into another range or pool is a move
        waits = st.home and self.plan is not None and self.plan.away_kind == LEG_IDLE
        rate = FEES_FEE if only_fees else MOVE_FEE if d.actions & (ACT_MOVE | ACT_ADD) and not waits else EXIT_FEE
        fee = min(value * rate, FEE_CAP_USD)
        paid = fee + offer
        new.keeper_usd += paid
        left = 1.0 - paid / value
        w0, w1 = w0 * left, w1 * left
        pay0 = pay1 = 0.0
        if st.home and not d.actions & ACT_KEEP_FEES:  # fees sent to the owner
            pay0, pay1 = min(f0 * left, w0), min(f1 * left, w1)
            w0, w1 = w0 - pay0, w1 - pay1
        note = []
        if st.home and d.actions & ACT_REMOVE and d.remove_bps and not d.actions & (ACT_ADD | ACT_MOVE):
            note.append("took out " + ("everything" if d.remove_bps >= BPS else f"{d.remove_bps / 100:g}%"))
        elif only_fees and not d.actions & ACT_ADD:
            note.append("sent the fees to the wallet")
        # a parked leg's swap (into the shared token) is in the parking pool: the money is already counted as that token
        if d.actions & ACT_SWAP and st.home:
            r = self.swap(w0, w1, d.swap_to_token1, k)
            if r is None:
                return None
            w0, w1, said = r
            note.append(said)
        return new, w0, w1, pay0, pay1, note

    def _start_side(self, d: Side, k: int) -> Side:
        """A side entering play at row k: it starts its clock now, and a trailing side its best price."""
        e = replace(d)
        e.last_run = stored_time(float(self.s.ts[k]))
        e.armed = 0.0
        if e.trail_pool() is not None:
            e.best = self._market(e.trail_pool(), k)
        return e

    def _close(self, new: State, sp: float, note: list) -> None:
        nsa, nsb = sqrt_at(new.tl), sqrt_at(new.tu)
        r0, r1 = amounts(new.L, sp, nsa, nsb) if new.L > 0 else (0.0, 0.0)
        new.w0 += r0 + new.held0
        new.w1 += r1 + new.held1
        new.L = new.held0 = new.held1 = 0.0
        new.open = False
        note.append("position closed")

    # ---- one run of one side at row k (None: the contract would revert, a keeper tries again later)
    def execute(self, st: State, slot: str, k: int) -> State | None:
        d = st.sides[slot]
        if d.actions & ACT_MOVE:
            return self.move(st, slot, k)
        s = self.s
        sp = float(s.sp1[k])
        taken = self._take(st, d, k)
        if taken is None:
            return None
        new, w0, w1, pay0, pay1, note = taken
        nd = new.sides[slot]
        if d.actions & ACT_ADD:
            s_ = s.spacing
            if d.add_mode == ADD_CENTERED:
                # RuleBook.centeredRange around the price, then Autopilot swaps to that range's mix (like a move)
                mid = floor_to(int(s.tick[k]), s_)
                ntl = max(min_usable(s_), mid - (d.shape & 2047) * s_)
                ntu = min(max_usable(s_), mid + ((d.shape >> 11) & 2047) * s_)
                z = self.zap(w0, w1, ntl, ntu, k)
                if z is None:
                    return None
                w0, w1, _ = z
                nsa, nsb = sqrt_at(ntl), sqrt_at(ntu)
                la = liquidity_for(sp, nsa, nsb, max(w0, 0.0), max(w1, 0.0))
                if la > 0:
                    c0, c1 = amounts(la, sp, nsa, nsb)
                    w0, w1 = w0 - c0, w1 - c1
                    new.L, new.tl, new.tu = new.L + la, ntl, ntu
                    lo_, hi_ = sorted((float(s.price(nsa)), float(s.price(nsb))))
                    note.append(f"new range {fmt(lo_)}-{fmt(hi_)}")
            else:
                z = self.zap(w0, w1, st.tl, st.tu, k)
                if z is None:
                    return None
                w0, w1, _ = z
                sa, sb = sqrt_at(st.tl), sqrt_at(st.tu)
                la = liquidity_for(sp, sa, sb, max(w0, 0.0), max(w1, 0.0))
                if la <= 0:
                    return None
                c0, c1 = amounts(la, sp, sa, sb)
                w0, w1 = w0 - c0, w1 - c1
                new.L += la
                note.append(f"put back ${fmt(self.usd(c0, c1, sp, k))}")

        nd.last_run = stored_time(float(s.ts[k]))
        again = d.repeat
        if again and d.runs_left:
            nd.runs_left = d.runs_left - 1  # a limited side switches off after its last run
            again = nd.runs_left != 0
        if again:
            if nd.trail_pool() is not None:
                nd.best = self._market(nd.trail_pool(), k)  # starts again from the price after the run
            if not (d.actions & ACT_ADD and d.add_mode == ADD_CENTERED):
                step = d.shape if slot == "upper" else -d.shape
                if d.checker in LEVELS:
                    nd.value = d.value + step
                if d.combine != COMBINE_NONE and d.checker2 in LEVELS:
                    nd.value2 = d.value2 + step
        else:
            new.sides[slot] = Side(edge=d.edge, last_run=nd.last_run)  # cleared: the run time stays (the fee clock)

        new.w0 += w0 + pay0
        new.w1 += w1 + pay1
        new.runs += 1
        if new.L <= 0:
            self._close(new, sp, note)  # nothing left in the position
        elif all(x.checker == CHECK_OFF for x in new.sides.values()):
            note.append("the plan is finished")  # the position stays the owner's and keeps earning
        self.events.append({"t": float(s.ts[k]), "price": float(s.price(sp)), "side": slot, "note": note})
        return new

    def move(self, st: State, slot: str, k: int) -> State | None:
        """Autopilot._move: everything out of the live leg (swapping first if the side says so) and into the
        other one, which becomes the live leg; the leg that is left keeps its sides for the way back."""
        s, plan = self.s, self.plan
        sp = float(s.sp1[k])
        d = st.sides[slot]
        taken = self._take(st, d, k)
        if taken is None:
            return None
        new, w0, w1, pay0, pay1, note = taken
        nd = new.sides[slot]
        nd.last_run = stored_time(float(s.ts[k]))
        if nd.runs_left:
            nd.runs_left -= 1
            if nd.runs_left == 0:
                new.sides[slot] = Side(edge=d.edge, last_run=nd.last_run)
        left_sides, next_sides = new.sides, new.other_sides
        to_home = not new.home
        if to_home:
            ref = int(s.tick[k])
            if plan.home_kind == LEG_RANGE:
                tl, tu = plan.home_a, plan.home_b
            else:
                mid = floor_to(ref, s.spacing)
                tl = max(min_usable(s.spacing), mid - plan.home_a)
                tu = min(max_usable(s.spacing), mid + plan.home_b)
            z = self.zap(w0, w1, tl, tu, k)
            if z is None:
                return None
            w0, w1, said = z
            sa, sb = sqrt_at(tl), sqrt_at(tu)
            la = liquidity_for(sp, sa, sb, max(w0, 0.0), max(w1, 0.0))
            if la <= 0:
                return None  # NothingToEnter: the move waits
            c0, c1 = amounts(la, sp, sa, sb)
            w0, w1 = w0 - c0, w1 - c1
            new.L, new.tl, new.tu = la, tl, tu
            lo_, hi_ = sorted((float(s.price(sa)), float(s.price(sb))))
            note.append(f"back in the range {fmt(lo_)}-{fmt(hi_)}")
            edges = (tl, tu)
        else:
            # waiting (or parked: modelled as holding the token the parking pool shares)
            if plan.away_kind != LEG_IDLE and plan.shared in ("token0", "token1"):
                if plan.shared == "token0":
                    new.held0, w0 = w0, 0.0
                else:
                    new.held1, w1 = w1, 0.0
                note.append("moved into the other pool")
            else:
                new.held0, new.held1, w0, w1 = w0, w1, 0.0, 0.0
                note.append("waiting outside the pool")
            new.tl = new.tu = 0
            edges = (0, 0)
        new.home = to_home
        new.other_sides = left_sides
        new.sides = {n: self._start_side(replace(x, edge=edges[0] if n == "lower" else edges[1]), k) for n, x in next_sides.items()}
        new.w0 += w0 + pay0
        new.w1 += w1 + pay1
        new.runs += 1
        new.moves += 1
        if to_home and any(x.actions & ACT_MOVE and self.met(new, n, x, k, k + 1)[0] for n, x in new.sides.items()):
            return None  # WouldLeaveAgain (Steps.checkStays): a way out is still true, so the move back waits
        if all(x.checker == CHECK_OFF for x in new.sides.values()):
            note.append("the plan is finished")  # the money stays where it is
            if not new.home:
                self._close(new, sp, note)
        self.events.append({"t": float(s.ts[k]), "price": float(s.price(sp)), "side": slot, "note": note})
        return new

    # ---- whole run
    def run(self, st: State, sample_idx: list[int]) -> State:
        """Like a keeper that looks after every swap: at each swap, every side that can run does, lower side first.
        A run the contract would refuse is tried again at the next swaps."""
        self.samples_wanted = sample_idx
        s_ts = self.s.ts
        i = self.i0
        expiry_ts = (float(s_ts[self.i0]) + self.p.expiry_s) if self.p.expiry_s > 0 else 0.0
        done: set[str] = {"lower", "upper"}  # nothing at the first row: the order was just created there
        refused: dict[str, int] = {}  # per side, for the whole replay
        later: dict[str, int] = {}  # side: the row it is tried again from, once it was refused very often
        guard = 4 * (self.i1 - self.i0) + 10_000
        while st.open and st.runs < MAX_RUNS and guard > 0:
            guard -= 1
            best = None
            for slot, d in st.sides.items():
                if d.checker == CHECK_OFF:
                    continue
                k = self.next_event(st, slot, d, max(i + (1 if slot in done else 0), later.get(slot, 0)))
                if k is not None and (best is None or k < best[0]):
                    best = (k, slot)
            if best is None:
                break
            k, slot = best
            if k >= self.i1:
                break
            if expiry_ts and float(s_ts[k]) > expiry_ts:
                exp_i = min(self.i1 - 1, int(np.searchsorted(s_ts, expiry_ts, side="right")) - 1)
                if exp_i > i:
                    self.accrue(st, i, exp_i)
                    i = exp_i
                break
            if k != i:
                done = set()
            self.accrue(st, i, k)
            self.move_best(st, i, k)
            i = k
            done.add(slot)
            d = st.sides[slot]
            if not self.cond_at(st, slot, d, k):
                continue  # the price moved back before the keeper's transaction
            nxt = self.execute(st, slot, k)
            if nxt is None:
                self.failed += 1  # the contract reverts; the keeper tries again later
                refused[slot] = refused.get(slot, 0) + 1
                again = k + 1
                if refused[slot] >= OFTEN:  # a run that never fits or never pays: try hourly, not at each of a million swaps
                    again = later[slot] = max(again, int(np.searchsorted(s_ts, s_ts[k] + 3600)))
                self.waited_s += float(s_ts[min(again, self.i1 - 1)] - s_ts[k])
                continue
            st = nxt
            self.rearm(st, k, slot)
        self.accrue(st, i, self.i1 - 1)
        return st


def fmt(x: float) -> str:
    return f"{x:,.0f}" if abs(x) >= 100 else f"{x:,.4g}"


# ---------------------------------------------------------------- entry point


def _reads_other(order: dict) -> bool:
    home = int(order.get("homeIndex", 0))
    for k in ("lower", "upper", "awayLower", "awayUpper"):
        d = decode_word(int(order.get(k, "0") or 0), home)
        if any(p == "other" for c, _, p in d.conds() if c != CHECK_OFF):
            return True
    return False


def _asks_contract(order: dict) -> bool:
    words = [decode_word(int(order.get(k, "0") or 0), 0) for k in ("lower", "upper", "awayLower", "awayUpper")]
    return any(c == CHECK_EXTERNAL for d in words for c, _, _ in d.conds())


def price_path(s: Series, i0: int, i1: int, tl: int, tu: int) -> str:
    """Where the price went, seen from the range it began in: it ended "above" or "below" it, stayed "inside", or left
    and "returned"."""
    t = s.tick[i0:i1]
    if t[-1] < tl or t[-1] >= tu:
        return "above" if (t[-1] >= tu) == s.base_is0 else "below"
    return "returned" if (t < tl).any() or (t >= tu).any() else "inside"


def coverage(s: Series, sides: list[Side], plan: Plan | None) -> list[str]:
    """What this replay approximates compared with on-chain execution."""
    cs = [c for d in sides for c in d.conds()]
    out = []
    if s.source != "recorded":
        out.append("This pool has no history of its own, so its swaps are worked out from Chainlink's prices.")
    if any(p == "other" for _, _, p in cs):
        out.append("Conditions on another pool read its recorded swaps at the nearest time before each swap here.")
    if any(c == CHECK_LINK for c, _, _ in cs):
        out.append("Chainlink's price is taken from the pool's. The real one updates less often.")
    if any(c == CHECK_TRAIL for c, _, _ in cs):
        out.append("A trailing stop needs someone to note each new high. Here that happens at every swap.")
    if plan is not None and plan.away_kind != LEG_IDLE:
        out.append("Fees earned in the other pool are not counted.")
    return out


def run(req: dict, s: Series | None = None) -> dict:
    s = s if s is not None else series_for(req)
    order = req.get("order") or {}
    reads = _reads_other({**order, "homeIndex": req.get("homeIndex", 0)})
    if _asks_contract(order):
        raise ValueError("This rule asks your own contract. A replay cannot run its code on past prices, so it cannot be replayed.")
    other = other_series(s, req) if reads else None
    return run_series(s, other, req)


def side_fields(d: Side) -> dict:
    return {"checker": d.checker, "value": d.value, "checkPool": d.check_pool, "actions": d.actions, "removeBps": d.remove_bps,
            "swapToToken1": d.swap_to_token1, "addMode": d.add_mode, "repeat": d.repeat, "shape": d.shape, "checker2": d.checker2,
            "value2": d.value2, "checkPool2": d.check_pool2, "combine": d.combine, "holdMinutes": d.hold_min, "runsLeft": d.runs_left}


def run_series(s: Series, other: Series | None, req: dict) -> dict:
    """The backtest on a loaded (or synthetic) swap series.

    req["order"]: the words the editor would send ({lower, upper, home: {kind, a, b}, away: {kind, a, b, shared},
    awayLower, awayUpper}, words as decimal strings), made at today's price: req["refTick"] (this pool's tick then),
    req["otherRefTick"] (a watched other pool's), req["homeIndex"] (this pool's index in the pool table) and
    req["baseIs0"] (whether this pool's token0 is the base token, to mirror the words onto a series quoted the other
    way round)."""
    key = s.key
    t_first, t_last = float(s.ts[0]), float(s.ts[-1])
    days = float(req.get("days", 30))
    start = float(req.get("start", t_first))
    start = min(max(start, t_first), t_last - 86400) if t_last - t_first > 86400 else t_first
    end = min(start + days * 86400, t_last)
    i0 = int(np.searchsorted(s.ts, start))
    i1 = int(np.searchsorted(s.ts, end, side="right"))
    if i1 - i0 < 10:
        raise ValueError("window too short")

    p = Params(
        gas_usd_per_m=float(req.get("gasUsdPerM", 0)),
        slippage_steps=max(1, round(float(req.get("slippagePct", 1)) * 10)),
        delay_s=float(req.get("delaySec", 12)),
        max_cost_usd=max(0.0, float(req.get("maxCostUsd", 0) or 0)),
        poke_s=max(0.0, float(req.get("pokeSec", 0) or 0)),
        expiry_s=max(0.0, float(req.get("expirySec", 0) or 0)),
    )
    deposit = float(req.get("depositUsd", 10_000))

    # entry: range around the price before the first swap of the window
    sp_in = float(s.sp0[i0])
    entry = float(s.price(sp_in))
    entry_tick = int(math.floor(2.0 * math.log(sp_in) / LN))
    rng = req.get("range") or {"loPct": -5, "hiPct": 5}
    spc = s.spacing
    if req.get("ticks"):
        tl, tu = int(req["ticks"][0]), int(req["ticks"][1])
    elif rng.get("full"):
        tl, tu = min_usable(spc), max_usable(spc)
    else:
        a = s.tick_at_price(entry * (1 + rng["loPct"] / 100))
        b = s.tick_at_price(entry * (1 + rng["hiPct"] / 100))
        tl, tu = max(min_usable(spc), floor_to(min(a, b), spc)), min(max_usable(spc), floor_to(max(a, b), spc) + spc)
    sa, sb = sqrt_at(tl), sqrt_at(tu)

    # the order: the editor's words, placed on this series
    order = req.get("order") or {}
    home_index = int(req.get("homeIndex", 0))
    flip = bool(req.get("baseIs0", s.base_is0)) != s.base_is0
    other_entry = int(other.tick[max(0, int(np.searchsorted(other.ts, start)) - 1)]) if other is not None else 0
    pl = Placement(flip=flip, own_ref=int(req.get("refTick", entry_tick)), own_entry=entry_tick,
                   other_ref=int(req.get("otherRefTick", other_entry)), other_entry=other_entry,
                   spacing_ratio=float(req.get("spacing", s.spacing)) / s.spacing)

    def sides_of(lo_key: str, up_key: str) -> dict:
        lo = place_side(decode_word(int(order.get(lo_key, "0") or 0), home_index), pl)
        up = place_side(decode_word(int(order.get(up_key, "0") or 0), home_index), pl)
        return {"lower": up, "upper": lo} if flip else {"lower": lo, "upper": up}

    home_sides = sides_of("lower", "upper")
    away = order.get("away") or {}
    plan = None
    if int(away.get("kind", 0)):
        home = order.get("home") or {}
        shared = away.get("shared")
        if flip and shared in ("token0", "token1"):
            shared = "token1" if shared == "token0" else "token0"
        ha, hb = int(home.get("a", 0)), int(home.get("b", 0))
        if int(home.get("kind", 0)) == LEG_RANGE:
            ha, hb = tl, tu  # "the same range": this backtest's range
        elif flip:
            ha, hb = hb, ha
        plan = Plan(home_kind=int(home.get("kind", LEG_RANGE)), home_a=ha, home_b=hb, away_kind=int(away["kind"]), shared=shared)

    def start_state() -> State:
        st = State(tl=tl, tu=tu, row=i0)
        unit0, unit1 = amounts(1.0, sp_in, sa, sb)
        st.L = deposit / Sim(s, i0, i1, p, None).usd(unit0, unit1, sp_in)
        if req.get("liquidity"):  # an exact position size (scripts/parity_engine.py: the contract test's order)
            st.L = float(req["liquidity"])
        return st

    n_samples = 240
    sample_idx = sorted(set(np.linspace(i0 + 1, i1 - 1, n_samples).astype(int).tolist()))

    st = start_state()
    a0_in, a1_in = amounts(st.L, sp_in, sa, sb)
    sim = Sim(s, i0, i1, p, other, plan)
    sides = {n: sim._start_side(replace(d, edge=tl if n == "lower" else tu), i0) if d.checker != CHECK_OFF else Side(edge=tl if n == "lower" else tu, last_run=stored_time(float(s.ts[i0])))
             for n, d in home_sides.items()}
    st.sides = sides
    if plan:
        st.other_sides = sides_of("awayLower", "awayUpper")
    created = {n: replace(d) for n, d in sides.items()}
    final = sim.run(st, sample_idx)

    # the same position without rules
    base = start_state()
    base.sides = {"lower": Side(edge=tl), "upper": Side(edge=tu)}
    plain = Sim(s, i0, i1, p, None)
    plain_final = plain.run(base, sample_idx)

    sp_end = float(s.sp1[i1 - 1])
    end_price = float(s.price(sp_end))

    def value(st_: State, sim_: Sim) -> float:
        a0, a1 = amounts(st_.L, sp_end, sqrt_at(st_.tl), sqrt_at(st_.tu)) if st_.L > 0 else (0.0, 0.0)
        return sim_.usd(st_.w0 + a0 + st_.f0 + st_.held0, st_.w1 + a1 + st_.f1 + st_.held1, sp_end, i1 - 1)

    # every value is in USD of its own moment (an ETH-quoted pair at that moment's ETH price)
    v_rules, v_plain = value(final, sim), value(plain_final, plain)
    v_hold = sim.usd(a0_in, a1_in, sp_end, i1 - 1)
    fees_rules = final.fees_usd + sim.usd(final.f0, final.f1, sp_end, i1 - 1)
    fees_plain = plain_final.fees_usd + plain.usd(plain_final.f0, plain_final.f1, sp_end, i1 - 1)

    slow = None
    if not p.poke_s and any(d.trail_pool() for d in [*created.values(), *(sides_of("awayLower", "awayUpper").values() if plan else [])]):
        sim2 = Sim(s, i0, i1, replace(p, poke_s=3600.0), other, plan)
        st2 = start_state()
        st2.sides = {n: replace(d) for n, d in created.items()}
        if plan:
            st2.other_sides = sides_of("awayLower", "awayUpper")
        slow = {"everySec": 3600, "final": value(sim2.run(st2, []), sim2)}

    t, price, strat, pl_, hold, lo, hi = [], [], [], [], [], [], []
    for idx in sample_idx:
        spx = float(s.sp1[idx])
        t.append(float(s.ts[idx]))
        price.append(float(s.price(spx)))
        strat.append(sim.samples.get(idx, None))
        pl_.append(plain.samples.get(idx, None))
        hold.append(sim.usd(a0_in, a1_in, spx, idx))
        r = sim.ranges.get(idx)
        if r:
            x, y = sorted((float(s.price(sqrt_at(r[0]))), float(s.price(sqrt_at(r[1])))))
            lo.append(x)
            hi.append(y)
        else:
            lo.append(None)
            hi.append(None)
    for arr in (strat, pl_):
        last = deposit
        for n, v in enumerate(arr):
            if v is None:
                arr[n] = last
            else:
                last = v

    lo_p, hi_p = sorted((float(s.price(sa)), float(s.price(sb))))
    parked = plan is not None and plan.away_kind != LEG_IDLE
    return {
        "pool": key,
        "poolLabel": s.label or POOL_LABELS.get(key, key),
        "source": s.source,
        "base": (s.token0 if s.base_is0 else s.token1).replace("WETH", "ETH"),
        "quote": (s.token1 if s.base_is0 else s.token0).replace("WETH", "ETH"),
        "address": s.address or None,
        "quoteUsd": sim.quote_usd,
        "ticks": [tl, tu],
        "sides": {n: side_fields(d) for n, d in created.items()},
        "start": float(s.ts[i0]),
        "end": float(s.ts[i1 - 1]),
        "dataFrom": t_first,
        "dataTo": t_last,
        "swaps": i1 - i0,
        "entryPrice": entry,
        "endPrice": end_price,
        "deposit": deposit,
        "range": {"lo": lo_p, "hi": hi_p, "full": bool(rng.get("full"))},
        "rules": {
            "final": v_rules,
            "fees": fees_rules,
            "keeperPaid": final.keeper_usd,
            "runs": final.runs,
            "moves": final.moves,
            "refused": sim.failed,
            "unpaid": sim.unpaid,
            "waitedSec": sim.waited_s,
            "timeInRange": final.in_range_s / max(plain_final.live_s, 1.0),
            "closed": not final.open,
            "away": not final.home,
        },
        "path": price_path(s, i0, i1, tl, tu),
        "approximated": coverage(s, [*created.values(), *(sides_of("awayLower", "awayUpper").values() if plan else [])], plan),
        # with a trailing side: the same if its high (or low) is noted once an hour only
        "slowPokes": slow,
        # how much of the pool's liquidity at the start the position is
        "poolShare": st.L / (st.L + float(s.lpost[i0])),
        "noRules": {"final": v_plain, "fees": fees_plain, "timeInRange": plain_final.in_range_s / max(plain_final.live_s, 1.0)},
        "hold": {"final": v_hold},
        "usdc": {"final": deposit},
        "series": {"t": t, "price": price, "rules": strat, "noRules": pl_, "hold": hold, "lo": lo, "hi": hi},
        "events": sim.events[:500],
        "assumptions": {
            "keeperDelaySec": p.delay_s,
            "gasUsdPerM": p.gas_usd_per_m,
            "slippagePct": p.slippage_steps / 10,
        },
        "caveats": ([
            "Prices: every round of the two tokens' Chainlink USD feeds on Sepolia, read from the chain.",
            "Swaps: only the arbitrage trades that keep the pool on the Chainlink price (to the edge of its fee band). "
            "Real pools also have ordinary traders, so fees here are a lower bound.",
        ] if s.source == "chainlink" else []) + ([
            "Values are in USD at each moment's price of the quote token (an ETH-quoted pair at that moment's ETH price).",
        ] if s.quote_usd is not None else []) + [
            "Real swaps from the recorded window; past results do not predict future ones." if s.source == "recorded"
            else "Past results do not predict future ones.",
            "Conditions read the pool's price after each swap. On chain nothing runs while that price is more than about 2% from Chainlink's (0.5% for two dollar tokens). "
            "The record has no Chainlink prices, so here nothing runs while the pool is that far from its own price two minutes before.",
            "A step whose swap cannot sell everything within your slippage waits and is tried again (the result says how often, and for how long): "
            "if that happens often, your position is large next to the pool, so raise the slippage.",
            "Your own swaps do not move later prices in the replay, and they use the pool's liquidity at that moment.",
            "Fees assume your position is small next to the pool.",
        ] + ([
            f"Each run pays our fee (0.15% of an exit or a move to plain tokens, 0.05% of a re-range or a move into a range, 2% of reinvested fees; $100 at most) and its gas at ${p.gas_usd_per_m:.2f} per million units (1 gwei with ETH at $2,000). "
            "Gas changes all the time: less on a layer 2, more on a busy day.",
        ] if p.gas_usd_per_m else []) + [
            "A keeper runs each rule a fixed delay after its condition is met; price manipulation and MEV are not modelled.",
            "Trailing stops: the best price is updated at every swap (it assumes someone pokes each new best, as the keeper does).",
            "Chainlink price levels are tested against this pool's price: no Chainlink history is loaded for them, and the real feed updates less often."
            if s.source == "recorded" else
            "Chainlink price levels are tested against the pool's price, which stays within its fee band of Chainlink here.",
        ] + (["Moves into another pool: that pool's fees are not modelled; while moved, the money is counted as the token it holds there (moved = held)."] if parked else []),
    }


def run_windows(req: dict, window_days: int = 30, every_days: int = 7) -> dict:
    """The same rules over every window_days-long window starting every every_days."""
    s = series_for(req, since=time.time() - 200 * 86400)
    t0, t1 = float(s.ts[0]), float(s.ts[-1])
    out = []
    start = t0
    caveats: list[str] = []
    while start + window_days * 86400 <= t1:
        r = run({**req, "start": start, "days": window_days}, s)
        caveats = r.get("caveats", caveats)
        out.append({"start": r["start"], "rules": r["rules"]["final"], "noRules": r["noRules"]["final"], "hold": r["hold"]["final"], "runs": r["rules"]["runs"], "path": r["path"]})
        start += every_days * 86400
    beat_plain = sum(1 for x in out if x["rules"] > x["noRules"])
    # a window where no step ran is a tie, not a loss: say how often it acted, and how it did when it did
    fired = [x for x in out if x["runs"] > 0]
    fired_diffs = [x["rules"] - x["noRules"] for x in fired]
    beat_hold = sum(1 for x in out if x["rules"] > x["hold"])
    diffs = sorted(x["rules"] - x["noRules"] for x in out)
    paths = []
    for path in ("above", "inside", "returned", "below"):
        g = [x for x in out if x["path"] == path]
        if g:
            paths.append({"path": path, "count": len(g), **{k: sum(x[k] for x in g) / len(g) for k in ("rules", "noRules", "hold")}})
    return {
        "paths": paths,  # the average end value, by where the price went
        "approximated": r["approximated"] if out else [],
        "deposit": r["deposit"] if out else 0.0,
        "windows": out,
        "count": len(out),
        "beatNoRules": beat_plain,
        "beatHold": beat_hold,
        "medianVsNoRules": diffs[len(diffs) // 2] if diffs else 0.0,
        "worstVsNoRules": diffs[0] if diffs else 0.0,
        "bestVsNoRules": diffs[-1] if diffs else 0.0,
        "fired": len(fired),
        "firedBeatNoRules": sum(1 for d in fired_diffs if d > 0),
        "firedBeatHold": sum(1 for x in fired if x["rules"] > x["hold"]),
        "firedMeanVsNoRules": sum(fired_diffs) / len(fired_diffs) if fired_diffs else 0.0,
        "windowDays": window_days,
        "everyDays": every_days,
        # windows start every few days, so they overlap: this many share no days
        "independent": max(1, int((t1 - t0) // (window_days * 86400))),
        "caveats": caveats,
    }
