"""Keep a V6 position unless a same-sector alternative clears a dollar hurdle."""

import numpy as np
import pandas as pd

from v4.__main__ import START
from v4.signals import orders
from v5.models import H
from v6.strategy import adjusted

MIN_NET = 0.005
MIN_EXCESS = 0.0025
SWITCH = 0.005
ALTERNATIVES = 3
ESTIMATES = ("net", "win", "excess", "beat")


def _estimates(f, i, j, prefix=""):
    return {prefix + field: getattr(f, field)[i, j] for field in ESTIMATES}


def screen(panel, anchors, f):
    """Choose at most one stock per original sector. All inputs are as of the close.

    Compare expected dollars above both absolute and benchmark hurdles, using
    the smaller margin. Size a replacement no larger than either stock's budget.
    Only accepted decisions start the candidate strategy's cooldown.
    """
    last = np.full(len(panel.names), -H)
    columns = {name: j for j, name in enumerate(panel.names)}
    growth = panel.factors["growth"]
    log = []
    for day, basket in anchors.groupby("date", sort=True):
        i = panel.dates.get_loc(day)
        valid = (
            panel.eligible[i]
            & np.isfinite(panel.reports["roa"][i])
            & np.isfinite(panel.reports["growth"][i])
            & np.isfinite(growth[i])
            & np.isfinite(panel.size[i])
            & (panel.size[i] > 0)
            & (i - last >= H // 4)
        )
        for key in ESTIMATES:
            valid &= np.isfinite(getattr(f, key)[i])
        viable = (
            valid
            & (f.win[i] >= 0.5)
            & (f.beat[i] >= 0.5)
            & (f.net[i] > MIN_NET)
            & (f.excess[i] > MIN_EXCESS)
        )
        margin = np.minimum(f.net[i] - MIN_NET, f.excess[i] - MIN_EXCESS)
        for anchor in basket.itertuples():
            j = columns[anchor.ticker]
            sector = panel.sector[j]
            candidates = np.flatnonzero(viable & (panel.sector == sector))
            peers = candidates[candidates != j]
            peers = peers[np.argsort(-growth[i, peers], kind="stable")[:ALTERNATIVES]]
            budget = np.minimum(panel.size[i], anchor.weight)
            dollars = budget * margin
            pick = j if viable[j] else None
            reason = "incumbent" if viable[j] else "no qualifying stock"
            if len(peers):
                alt = peers[np.argmax(dollars[peers])]
                if pick is None or dollars[alt] > dollars[j] + SWITCH * anchor.weight:
                    reason = (
                        "higher margin above both hurdles"
                        if viable[j]
                        else "incumbent ineligible"
                    )
                    pick = alt
            row = {
                "date": day,
                "sector": sector,
                "anchor": anchor.ticker,
                "anchor_weight": anchor.weight,
                **_estimates(f, i, j, "anchor_"),
                "anchor_eligible": bool(viable[j]),
                "reason": reason,
            }
            if pick is not None:
                last[pick] = i
                row.update(
                    action="kept" if pick == j else "replaced",
                    ticker=panel.names[pick],
                    weight=budget[pick],
                    **_estimates(f, i, pick),
                )
            else:
                row.update(
                    action="rejected",
                    ticker=None,
                    weight=0.0,
                    **dict.fromkeys(ESTIMATES, np.nan),
                )
            log.append(row)
    if not log:
        raise ValueError("No V6 signals in this snapshot")
    return pd.DataFrame(log)


def decisions(panel, state, f):
    sized = adjusted(panel, "volatility", state)
    anchors = orders(sized, H, "growth", (f.net, f.win), START)
    v7 = screen(sized, anchors, f)
    v6 = v7[
        [
            "date",
            "sector",
            "anchor",
            "anchor_weight",
            *["anchor_" + k for k in ESTIMATES],
        ]
    ].copy()
    v6.columns = ["date", "sector", "ticker", "weight", *ESTIMATES]
    return v6, v7
