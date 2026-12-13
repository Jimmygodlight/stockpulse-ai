"""Select on 2022-24 only. Evaluate the chosen policy over later sessions."""

import numpy as np
import pandas as pd

from v3.portfolio import simulate
from v5.models import H, BPS, ENGINES, DEPTHS, walk


def basket(panel, raw, mix, start, stop):
    # Blend a cross-sectional forecast rank with V4's fundamental momentum rank.
    block = slice(start, stop)
    ok = (
        panel.eligible[block]
        & np.isfinite(raw[block])
        & np.isfinite(panel.reports["roa"][block])
    )
    rank = pd.DataFrame(raw[block]).where(ok).rank(axis=1, pct=True).to_numpy() * 2 - 1
    score = (1 - mix) * rank + mix * panel.factors["growth"][block]
    valid = ok & (raw[block] > 0) & (score > 0)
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
                )
            )
            if len(sectors) == 3:
                break
    return pd.DataFrame(rows, columns=["date", "ticker", "weight", "score", "forecast"])


def evaluate(picks, prices, cutoff=None, fee=BPS):
    result = simulate(picks, prices, H, bps=fee)
    lookup = {(str(t.date.date()), t.ticker): t.score for t in picks.itertuples()}
    for t in result["trades"]:
        t["score"] = lookup[t["signal_date"], t["ticker"]]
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
    eligible = [
        r
        for r in rows
        if r["trades"] >= 250
        and r["drawdown"] > -0.2
        and not r["halted"]
        and r["total_return"] > 0
    ]
    if not eligible:
        raise ValueError("No validation candidate passed the risk and activity gates")
    return max(eligible, key=lambda r: (r["objective"], r["id"]))


def search(panel, x, prices, jobs, audit):
    a, b = (panel.dates.searchsorted(day) for day in ("2022-01-01", "2025-01-01"))
    if (
        len(panel.dates) - b < 120
        or a < 500
        or not {2022, 2023, 2024}.issubset(panel.dates.year[a:b])
    ):
        raise ValueError("Need multi-year history and at least 120 test days")
    outputs = walk(
        panel, x, a, b, [(e, d) for e in ENGINES for d in DEPTHS], jobs, audit
    )
    val = prices[prices.date.between("2022-01-01", "2025-01-01", inclusive="left")]
    rows = []
    for d in DEPTHS:
        for e in (*ENGINES, "ensemble"):
            pred = (
                outputs[e, d]
                if e != "ensemble"
                else np.mean([outputs[k, d] for k in ENGINES], axis=0)
            )
            for mix in (0.0, 0.5):
                picks = basket(panel, pred, mix, a, b)
                r = evaluate(picks, val)
                m = r["metrics"]
                nav = pd.Series(
                    [v["value"] for v in r["curve"]],
                    index=pd.to_datetime([v["date"] for v in r["curve"]]),
                )
                yearly = nav.groupby(nav.index.year).last().pct_change()
                yearly.iloc[0] = (
                    nav.iloc[np.where(nav.index.year == 2022)[0][-1]] / nav.iloc[0] - 1
                )
                objective = m["total_return"] + 0.25 * m["sharpe"] + 0.5 * yearly.min()
                rows.append(
                    dict(
                        id=f"{e}-{d}-{mix:g}",
                        engine=e,
                        depth=d,
                        mix=mix,
                        objective=float(objective),
                        worst_year=float(yearly.min()),
                        **m,
                    )
                )
    return rows, b
