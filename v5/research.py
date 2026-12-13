"""Select on 2022–24 only. Evaluate the chosen policy over later sessions."""

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v5.models import BPS, DEPTHS, ENGINES, H, eligible, walk

START = "2022-01-01"
TEST = "2025-01-01"


def ranking(panel, raw, mix, block, screen=None, defensive=False):
    """One ranking definition for walk-forward prediction and model reloading."""
    # Preserve the original V5 policy for comparisons and saved runs.
    if screen is None:
        mask = panel.eligible[block] & np.isfinite(panel.reports["roa"][block])
    else:
        mask = eligible(panel)[block]
    mask &= np.isfinite(raw)
    rank = pd.DataFrame(raw).where(mask).rank(axis=1, pct=True).to_numpy() * 2 - 1
    score = (1 - mix) * rank + mix * panel.factors["growth"][block]
    if screen is None:
        valid = raw > 0
    else:
        net, win = screen
        if defensive:
            # Reduce the tendency to chase volatile leaders. Higher V4 volatility rank means higher risk.
            score = 0.8 * score - 0.2 * panel.base[block, :, 5]
        floor = 0.55 if defensive else 0.5
        valid = (
            (net[block] > 0)
            & (win[block] >= floor)
            & np.isfinite(net[block])
            & np.isfinite(win[block])
        )
    return score, mask & valid & (score > 0) & np.isfinite(score)


def watchlist(panel, forecast, choice, screen):
    score, valid = ranking(
        panel,
        forecast[None, :],
        choice["mix"],
        slice(-1, None),
        screen,
        choice.get("defensive", False),
    )
    result = pd.DataFrame(
        {
            "ticker": panel.names,
            "sector": panel.sector,
            "forecast": forecast,
            "score": score[0],
            "high_score": score[0] >= choice["cutoff"],
        }
    )
    if screen is not None:
        result["win_estimate"] = screen[1][-1]
        result["net_estimate"] = screen[0][-1]
        result["growth_score"] = panel.factors["growth"][-1]
        result["weight"] = panel.size[-1]
    return result[valid[0]].sort_values("score", ascending=False, kind="stable")


def basket(panel, raw, mix, start, stop, screen=None, defensive=False):
    block = slice(start, stop)
    score, valid = ranking(panel, raw[block], mix, block, screen, defensive)
    rows = []
    last = np.full(len(panel.names), -H)
    for k, indices in enumerate(
        np.argsort(np.where(valid, -score, np.inf), kind="stable")
    ):
        i = start + k
        sectors = set()
        for j in indices:
            if not valid[k, j]:
                break
            if i - last[j] < H // 4 or panel.sector[j] in sectors:
                continue
            sectors.add(panel.sector[j])
            last[j] = i
            rows.append(
                (
                    panel.dates[i],
                    panel.names[j],
                    panel.size[i, j],
                    score[k, j],
                    raw[i, j],
                    screen[1][i, j] if screen is not None else None,
                )
            )
            if len(sectors) == 3:
                break
    return pd.DataFrame(
        rows, columns=["date", "ticker", "weight", "score", "forecast", "win_estimate"]
    )


def evaluate(picks, prices, cutoff=None, fee=BPS):
    result = simulate(picks, prices, H, bps=fee)
    lookup = {(str(t.date.date()), t.ticker): t for t in picks.itertuples()}
    for t in result["trades"]:
        pick = lookup[t["signal_date"], t["ticker"]]
        t.update(score=pick.score, win_estimate=pick.win_estimate)
    if cutoff is None:
        cutoff = (
            float(np.quantile([t["score"] for t in result["trades"]], 0.9))
            if result["trades"]
            else 2.0
        )
    for t in result["trades"]:
        t["exceptional"] = t["score"] >= cutoff
    group = [t for t in result["trades"] if t["exceptional"]]
    result["metrics"].update(
        cutoff=cutoff,
        exceptional_count=len(group),
        exceptional_dates=len({t["signal_date"] for t in group}),
        exceptional_rate=sum(t["pnl"] > 0 for t in group) / len(group)
        if group
        else None,
    )
    return result


def select(rows):
    pool = [
        r
        for r in rows
        if r["trades"] >= 250
        and r["drawdown"] > -0.2
        and not r["halted"]
        and r["total_return"] > 0
    ]
    if not pool:
        raise ValueError("No validation candidate passed the risk and activity gates")
    return max(pool, key=lambda r: (r["objective"], r["id"]))


def forecast(outputs, engine, depth):
    if engine == "ensemble":
        return np.mean([outputs[k, depth] for k in ENGINES], axis=0)
    return outputs[engine, depth]


def search(panel, x, prices, jobs, audit, screen):
    a, b = (panel.dates.searchsorted(day) for day in (START, TEST))
    if (
        a < 500
        or len(panel.dates) - b < 120
        or any((panel.dates.year == y).sum() < 230 for y in (2022, 2023, 2024))
    ):
        raise ValueError(
            "Need 500 prior sessions, 230+ sessions in each validation year and 120 replay sessions"
        )
    outputs = walk(
        panel,
        x,
        a,
        b,
        [(e, d) for e in ENGINES for d in DEPTHS],
        jobs,
        audit,
        universe=eligible(panel),
    )
    val = prices[prices.date.between(START, TEST, inclusive="left")]
    rows = []
    for d in DEPTHS:
        for e in (*ENGINES, "ensemble"):
            pred = forecast(outputs, e, d)
            for mix in (0.5, 0.85):
                for defensive in (False, True):
                    picks = basket(panel, pred, mix, a, b, screen, defensive)
                    r = evaluate(picks, val)
                    m = r["metrics"]
                    nav = pd.Series(
                        [v["value"] for v in r["curve"]],
                        index=pd.to_datetime([v["date"] for v in r["curve"]]),
                    )
                    levels = nav.groupby(nav.index.year).last()
                    yearly = levels / levels.shift(fill_value=nav.iloc[0]) - 1
                    # Keep the V5 return-first objective and add a modest win-rate term.
                    objective = (
                        m["total_return"]
                        + 0.25 * m["sharpe"]
                        + 0.5 * yearly.min()
                        + 0.5 * ((m["win_rate"] or 0) - 0.5)
                    )
                    rows.append(
                        dict(
                            id=f"{e}-{d}-{mix:g}" + ("-def" if defensive else ""),
                            defensive=defensive,
                            engine=e,
                            depth=d,
                            mix=mix,
                            objective=float(objective),
                            worst_year=float(yearly.min()),
                            **m,
                        )
                    )
    return rows, b, outputs
