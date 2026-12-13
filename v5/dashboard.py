"""Offline, self-contained run summary."""

from html import escape
import pandas as pd


def dashboard(folder, report, choice):
    frame = pd.read_csv(folder / "curve.csv")
    trials = pd.read_csv(folder / "validation.csv").sort_values(
        "objective", ascending=False
    )
    ranks = pd.read_csv(folder / "watchlist.csv", keep_default_na=False).head(10)
    m = report["test"]
    lines = frame[["value", "v4", "spy"]] / frame.iloc[0]["value"] - 1
    lo, hi = lines.min().min(), lines.max().max()

    def y(n):
        return 205 - 180 * (n - lo) / max(hi - lo, 1e-8)

    colors = ["#07836c", "#6454ca", "#b35b13"]
    chart = ""
    for value in [hi, 0, lo]:
        chart += f'<path stroke="#dae4e7" d="M65 {y(value)}h830"/><text x="0" y="{y(value) + 5}">{value:.0%}</text>'
    for col, color in reversed(list(zip(lines, colors))):
        points = " ".join(
            f"{65 + 830 * i / (len(lines) - 1):.1f},{y(n):.1f}"
            for i, n in enumerate(lines[col])
        )
        chart += f'<polyline fill="none" stroke="{color}" stroke-width="2.5" points="{points}"/>'
    cards = "".join(
        f"<div>{label}<strong>{value}</strong></div>"
        for label, value in [
            ("V5 net", f"{m['total_return']:.2%}"),
            ("V4 net", f"{report['v4_return']:.2%}"),
            ("SPY net", f"{m['spy_return']:.2%}"),
            ("Worst drawdown", f"{m['drawdown']:.2%}"),
            ("Profitable trades", f"{m['win_rate']:.2%}"),
        ]
    )
    costs = "".join(
        f"<tr><td>{r['bps']} bp</td><td>{r['total_return']:.2%}</td><td>{r['spy_return']:.2%}</td><td>{r['drawdown']:.2%}</td></tr>"
        for r in report["costs"]
    )
    high = m["exceptional_rate"]
    rate = "n/a" if high is None else f"{high:.2%}"
    page = f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StockPulse V5 | Research</title>
<style>
body{{background:#eff4f5;color:#153248;font:16px/1.55 system-ui;margin:4% auto;padding:0 4%;max-width:1050px}}
header,section,details{{border-radius:16px;padding:24px;background:white;margin:14px 0;overflow:auto}}
header{{background:#102b3d;color:white}} small{{color:#82ebcd;letter-spacing:2px}}
h1,h2{{margin:4px 0}} article{{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:10px}}
div{{padding:16px;background:white;border-radius:14px;font-size:14px}} strong{{display:block;font-size:26px}}
summary{{cursor:pointer;font-weight:700}} table{{width:100%;text-align:left;border-collapse:collapse}}
td,th{{padding:8px;border-bottom:1px solid #dae4e7}}svg{{width:100%;display:block}}
</style><header><small>STOCKPULSE / V5 &nbsp; • &nbsp; PAPER RESEARCH</small>
<h1>Historical performance</h1>{report["start"]} — {report["end"]} &nbsp; · &nbsp; {escape(choice["id"])} &nbsp; · &nbsp; 5 bp per side</header>
<article>{cards}</article><section><h2>Cumulative return</h2>
<b style="color:{colors[0]}">● V5</b>　<b style="color:{colors[1]}">● V4</b>　<b style="color:{colors[2]}">● SPY</b>
<svg viewBox="0 0 900 225" role="img" aria-label="Cumulative returns by session">{chart}</svg>
{m["trades"]:,} closed trades. High scores won {rate} across {m["exceptional_count"]} trades on {m["exceptional_dates"]} signal dates.
Scores are ranks, not probabilities. Positions overlap. Current constituents introduce survivorship bias. Previously studied dates.</section>
<details open><summary>Cost sensitivity per side</summary><table><tr><th>Fee</th><th>V5</th><th>SPY</th><th>V5 drawdown</th></tr>{costs}</table></details>
<details><summary>Latest research watchlist · before portfolio rules</summary>{ranks.to_html(index=False, border=0)}</details>
<details><summary>Validation leaderboard · 2022–24 · decimal returns</summary>{trials[["id", "objective", "total_return", "drawdown", "trades"]].to_html(index=False, border=0)}</details>
<details><summary>Training windows</summary>{pd.DataFrame(report["folds"]).to_html(index=False, border=0)}</details></html>"""
    (folder / "dashboard.html").write_text(page, encoding="utf-8")
