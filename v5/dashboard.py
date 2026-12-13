"""Render the research dashboard without scripts, external fonts or network calls."""

from html import escape
from math import ceil, floor, isfinite, log10

import pandas as pd


def _text(value):
    return escape(str(value))


def _number(value, spec=".3f"):
    if value is None or not isfinite(float(value)):
        return "—"
    return format(value, spec).replace("-", "−")


def _pct(value):
    return _number(value, ".2%")


def _delta(a, b):
    if a is None or b is None:
        return "—"
    return _number(100 * (a - b), "+.2f") + " pp"


def _table(headings, rows):
    head = "".join(f'<th scope="col">{_text(h)}</th>' for h in headings)
    body = "".join(
        "<tr>" + "".join(f"<td>{_text(value)}</td>" for value in row) + "</tr>"
        for row in rows
    )
    if not body:
        return '<p class="sub">No observations available.</p>'
    return f'<div class="scroll" tabindex="0"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>'


_SERIES = {"value": "V5.1", "v5": "V5", "v4": "V4", "spy": "SPY"}


def _plot(frame, mode):
    """HTML axes keep the labels legible even on narrow screens."""
    prices = frame[list(_SERIES)]
    values = prices / (prices.iloc[0] if mode == "return" else prices.cummax()) - 1
    low, high = values.min().min(), values.max().max()
    power = 10 ** floor(log10(max((high - low) / 4, 0.001)))
    step = next(k * power for k in (1, 2, 2.5, 5, 10) if 4 * k * power >= high - low)
    bottom = min(-1, floor(low / step)) if high == 0 else floor(low / step)
    top = ceil(high / step)

    def y(n):
        return 100 * (top - n / step) / (top - bottom)

    grid = "".join(
        f'<span style="top:{y(i * step):.2f}%">{i * step:.1%}</span>'
        for i in range(bottom, top + 1)
    )
    dates = pd.to_datetime(frame.date)
    ticks = "".join(
        f"<span>{dates.iloc[round((len(frame) - 1) * i / 4)]:%b %y}</span>"
        for i in range(5)
    )
    paths = []
    for key in reversed(_SERIES):
        points = " ".join(
            f"{1000 * i / (len(frame) - 1):.2f},{3 * y(v):.2f}"
            for i, v in enumerate(values[key])
        )
        paths.append(
            f'<polyline class="{key}" vector-effect="non-scaling-stroke" points="{points}"/>'
        )
    title = (
        "Cumulative net returns"
        if mode == "return"
        else "Declines from each portfolio’s peak"
    )
    return f"""<div class="graph {mode}" role="img" aria-label="{title} by trading session. See the comparison table for figures.">
    <div class="grid">{grid}</div>
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">{"".join(paths)}</svg>
    <div class="axis">{ticks}</div></div>"""


def _chart(frame, series):
    if len(frame) < 2:
        return "<p>At least two sessions are needed to plot performance.</p>"
    legend = "".join(f'<span class="{k}">{v}</span>' for k, v in series.items())
    return f"""<fieldset><legend>Portfolio history</legend>
    <input type="radio" id="ret" name="chart" checked><label for="ret">Return</label>
    <input type="radio" id="dd" name="chart"><label for="dd">Drawdown</label>
    <div class="key">{legend}</div>{_plot(frame, "return")}{_plot(frame, "drawdown")}</fieldset>"""


def _comparison(report, frame, series):
    test, prior, d = report["test"], report["v5"], report["diagnostics"]
    spy_dd = None if frame.empty else (frame.spy / frame.spy.cummax() - 1).min()
    body = _table(
        ["Strategy", "Net", "Drawdown", "Wins"],
        [
            [
                series["value"],
                _pct(test["total_return"]),
                _pct(test["drawdown"]),
                _pct(test["win_rate"]),
            ],
            [
                series["v5"],
                _pct(prior["total_return"]),
                _pct(prior["drawdown"]),
                _pct(prior["win_rate"]),
            ],
            [
                "V4",
                _pct(report["v4_return"]),
                _pct(report["v4_drawdown"]),
                _pct(report["v4_win"]),
            ],
            ["SPY", _pct(test["spy_return"]), _pct(spy_dd), "—"],
        ],
    )
    matched = next(
        (c["same_weights_spy"] for c in report["costs"] if c["bps"] == 5), None
    )
    return f"""<h2>Benchmark results</h2>{body}
    <dl><dt>SPY at strategy weights</dt><dd>{_pct(matched)}</dd>
    <dt>{series["value"]} with final liquidation</dt><dd>{_pct(d["liquidation_return"])}</dd></dl>
    <p class="sub">The main replay skips trades that cannot finish. Final liquidation includes late entries and closes them on the last day.</p>"""


def _diagnostics(report, choice, series):
    m, d = report["test"], report["diagnostics"]

    def coverage(row):
        return _pct(row["exceptional_count"] / row["trades"] if row["trades"] else None)

    subset = _table(
        ["Period", "High scores", "Share", "Wins", "Lift vs all"],
        [
            [
                name,
                f"{row['exceptional_count']:,}",
                coverage(row),
                _pct(row["exceptional_rate"]),
                _delta(row["exceptional_rate"], row["win_rate"]),
            ]
            for name, row in (("Validation", choice), ("Replay", m))
        ],
    )
    bounds = _table(
        ["95% interval", "Low", "High"],
        [
            [
                label,
                *[
                    _number(v * 100, ".2f") + " pp"
                    if key == "excess_return" and v is not None
                    else _pct(v)
                    for v in report["intervals"][key]
                ],
            ]
            for key, label in [
                ("win_rate", "Trade wins"),
                ("exceptional_rate", "High-score wins"),
                ("excess_return", "Edge vs SPY"),
            ]
        ],
    )
    gaps = report.get("paired_vs_v5", {})
    extra = (
        _table(
            [f"{series['value']} minus {series['v5']} · 95%", "Low", "High"],
            [
                [
                    label,
                    *[
                        _number(v * 100, ".2f") + " pp" if v is not None else "—"
                        for v in gaps[key]
                    ],
                ]
                for key, label in [
                    ("return_gap", "Net return"),
                    ("win_gap", "Win rate"),
                ]
                if key in gaps
            ],
        )
        if gaps
        else ""
    )
    return f"""<section><h2>High-score trades</h2>
    {subset}<p class="sub">Scores rank stocks. The cutoff comes from the top 10% of validation trades and carries no probability guarantee. Lift measures the win-rate difference in percentage points.</p></section>
    <section><h2>Forecast quality</h2>
    <dl><dt>Mean rank correlation</dt><dd>{_number(d["rank_ic"])}</dd>
    <dt>Top minus bottom fifth · 40 sessions</dt><dd>{_pct(d["spread"])}</dd>
    <dt>Brier score / baseline</dt><dd>{_number(d["brier"], ".4f")} / {_number(d["base_brier"], ".4f")}</dd>
    <dt>Scored trades</dt><dd>{d["scored_trades"]:,}</dd></dl>
    <p class="sub">Positive correlation favors higher ranks. Lower Brier scores mean smaller errors. The baseline always predicts the validation win rate.</p></section>
    <section><h2>Uncertainty</h2>{bounds}{extra}
    <p class="sub">The bootstrap resamples blocks of 80 sessions because positions overlap. Sparse intervals are omitted.</p></section>"""


def _details(report, trials, ranks, series):
    expanded = " open" if "expansion" in report else ""
    costs = _table(
        [
            "Per side",
            series["value"],
            "SPY",
            "SPY at same weights",
            f"{series['value']} drawdown",
            "Win rate",
        ],
        [
            [
                f"{r['bps']} bp",
                *(
                    _pct(r[k])
                    for k in (
                        "total_return",
                        "spy_return",
                        "same_weights_spy",
                        "drawdown",
                        "win_rate",
                    )
                ),
            ]
            for r in report["costs"]
        ],
    )
    watch = _table(
        [
            "Ticker",
            "Sector",
            "Score",
            "High score",
            "Win estimate",
            "Net estimate",
            "Growth score",
            "Weight",
        ],
        [
            [
                r.ticker,
                r.sector,
                _number(r.score),
                "Yes" if r.high_score else "No",
                _pct(r.win_estimate),
                _pct(r.net_estimate),
                _number(r.growth_score),
                _pct(r.weight),
            ]
            for r in ranks.head(10).itertuples()
        ],
    )
    board = _table(
        ["Candidate", "Objective", "Net", "Drawdown", "Win rate", "Trades"],
        [
            [
                r.id,
                _number(r.objective),
                _pct(r.total_return),
                _pct(r.drawdown),
                _pct(r.win_rate),
                f"{r.trades:,}",
            ]
            for r in trials.sort_values("objective", ascending=False).itertuples()
        ],
    )
    dates = _table(
        ["First signal", "Tree fit cutoff", "Last label exit", "Examples"],
        [
            [
                r["first_signal"],
                r["training_through"],
                r.get("last_exit", "—"),
                f"{r['examples']:,}",
            ]
            for r in report["folds"]
        ],
    )
    return f"""<details><summary>Latest research watchlist</summary>
    <p>Up to ten ranked stocks before portfolio constraints. The linear model's win estimates are uncalibrated. Weights are fractions of a daily allocation.</p>{watch}</details>
    <details><summary>Trading cost sensitivity</summary>{costs}</details>
    <details{expanded}><summary>Validation candidates · 2022–24</summary>{board}</details>
    <details><summary>Training windows</summary>{dates}</details>"""


def _training(data):
    examples, prior = data["final_examples"], data["baseline_examples"]
    comparison = (
        f"{examples / prior:.1f}× V5.1 ({prior:,})" if prior else "No baseline sample"
    )
    return f"""<section class="training"><h2>Training data · {_text(data["recipe"])}</h2>
    <div class="sample">
    <div>Final training examples<strong>{examples:,}</strong>{comparison}</div>
    <div>Distinct training sessions<strong>{data["sessions"]:,}</strong>{_text(data["first_signal"])} to {_text(data["last_exit"])} · first signal to last exit</div>
    <div>Model features<strong>{data["features"]:,}</strong>{data["equities"]:,} equities + SPY</div>
    <div>Stock and SPY bars<strong>{data["bars"]:,}</strong>From {_text(data["first_date"])} · {data["context_bars"]:,} ETF bars evaluated</div>
    </div><p class="sub">Training examples share market dates and overlapping 40-session returns. The sample size overstates the number of independent observations.</p></section>
    """


def dashboard(folder, report, choice):
    expanded = "expansion" in report
    series = _SERIES | {"value": "V5.1+", "v5": "V5.1"} if expanded else _SERIES
    training = _training(report["expansion"]) if expanded else ""
    frame = pd.read_csv(folder / "curve.csv")
    trials = pd.read_csv(folder / "validation.csv")
    ranks = pd.read_csv(folder / "watchlist.csv", keep_default_na=False)
    m = report["test"]
    cards = "".join(
        f"<article>{label}<strong>{_pct(v)}</strong><small>{note}</small></article>"
        for label, v, note in [
            (
                "Net return",
                m["total_return"],
                _delta(m["total_return"], m["spy_return"]) + " vs SPY",
            ),
            ("Profitable trades", m["win_rate"], f"{m['trades']:,} closed trades"),
            (
                "High-score win rate",
                m["exceptional_rate"],
                f"{m['exceptional_count']:,} ranked trades",
            ),
            ("Max drawdown", m["drawdown"], "20% halt threshold"),
        ]
    )
    alert = (
        f'<p role="alert">New entries halted on {_text(m["halt_date"])}.</p>'
        if m.get("halted")
        else ""
    )
    if expanded:
        gap = _delta(m["total_return"], report["v5"]["total_return"])
        win_gap = _delta(m["win_rate"], report["v5"]["win_rate"])
        alert += f'<p class="review"><b>Research comparison only.</b> V5.1+ vs V5.1 · net return {gap} · profitable trades {win_gap}. The saved V5.1 remains available.</p>'
    page = f"""<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>StockPulse {series["value"]} · Historical replay</title>
    <style>{_STYLE}{_TRAINING_STYLE if expanded else ""}</style>
    <header><div><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M2 17H9L14 5L19 27L23 14H30" fill="none" stroke="#76e2b3" stroke-width="3" stroke-linejoin="round"/></svg>
    <b>StockPulse</b><span>Research</span><small>Historical replay</small></div></header>
    <main><div class="title"><h1>Strategy comparison</h1><b>{series["value"]}</b></div>
    <p class="meta">{_text(report["start"])} — {_text(report["end"])} &nbsp; · &nbsp; 5 bp per side &nbsp; · &nbsp; {_text(choice["id"])}</p>
    {alert}<div class="cards">{cards}</div>
    <div class="row"><section>{_chart(frame, series)}</section><section class="compare">{_comparison(report, frame, series)}</section></div>
    {training}<div class="analysis">{_diagnostics(report, choice, series)}</div>
    {_details(report, trials, ranks, series)}
    <footer>Research only. Current index members introduce survivorship bias. Earlier experiments used these dates. Past returns do not establish future performance.</footer>
    </main></html>"""
    (folder / "dashboard.html").write_text(page, encoding="utf-8")


_STYLE = """
*{box-sizing:border-box}
body{margin:0;background:#f2f5f8;color:#102941;font:14px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
header{background:#112c40;color:white}
header>div,main{max-width:1296px;padding:0 28px;margin:auto}
header>div,.title{display:flex;align-items:center;gap:10px}
header>div{height:60px}
header svg{width:32px}
header b{font-size:20px;letter-spacing:-.6px}
header span{color:#b4c6d6;border-left:1px solid #516779;padding-left:14px;margin-left:4px}
header small{margin-left:auto;color:#dcebe6;font-size:12px}
header small:before{content:"";display:inline-block;background:#76e2b3;width:7px;height:7px;border-radius:50%;margin-right:8px}
main{padding-top:24px}
h1{font-size:clamp(22px,3vw,31px);letter-spacing:-.04em;margin:0}
.title b{border:1px solid #9dd2bf;background:#e3f5ed;color:#145f49;padding:2px 7px;border-radius:6px;font-size:13px}
.meta,.sub,footer{color:#526779;font-size:13px}
.meta{margin:4px 0 22px;overflow-wrap:anywhere}
[role=alert]{background:#fff2de;color:#803e00;padding:12px}
.cards,.row,.analysis{display:grid;gap:16px;margin-bottom:16px}
.cards{grid-template-columns:repeat(4,1fr)}
.row{grid-template-columns:minmax(0,1.7fr) minmax(400px,1fr)}
.analysis{grid-template-columns:repeat(3,1fr)}
section,details,article{background:white;border:1px solid #d9e1e7;border-radius:14px;padding:20px;min-width:0;box-shadow:0 2px 3px #18375404}
article{font-weight:550;color:#4b6074;padding:16px 20px}
article strong{display:block;color:#112a40;font-size:30px;letter-spacing:-.04em;padding:3px 0}
article small{font-size:13px;font-weight:400}
article:first-child{background:#12344a;border-color:#12344a;color:#d4e3ed}
article:first-child strong{color:#91eed0}
h2,legend,summary{font-size:17px;font-weight:650;letter-spacing:-.02em;margin:0}
fieldset{position:relative;min-width:0;border:none;padding:0;margin:0;text-align:right}
legend{position:absolute;top:3px;left:0;padding:0}
input{position:absolute;opacity:0;width:1px;height:1px}
label{cursor:pointer;display:inline-block;font-weight:600;font-size:13px;background:#eef2f5;border-radius:6px;color:#4b6074;padding:7px 12px}
input:checked+label{background:#12344a;color:white}
input:focus-visible+label,summary:focus-visible,.scroll:focus-visible{outline:3px solid #1272be;outline-offset:3px}
.key,.axis{display:flex;font-size:12px;color:#43586a}
.key{gap:20px;margin:14px 0 25px;font-weight:600}
.key span:before{content:"";display:inline-block;vertical-align:middle;width:15px;border-top:3px solid var(--color);margin-right:6px}
.value{--color:#007d63}.spy{--color:#bc5a15}.v4{--color:#6663bc}.v5{--color:#4a7697}
.graph{height:225px;position:relative;margin:0 4px 35px 52px}
.graph svg,.grid{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
polyline{stroke:var(--color);fill:none;stroke-width:1.6;stroke-linejoin:round}
polyline.value{stroke-width:2.6}
polyline.v5{stroke-dasharray:5 3}
.key .v5:before{border-top-style:dashed}
.axis{position:absolute;top:calc(100% + 14px);width:100%;justify-content:space-between}
.grid span{position:absolute;left:-52px;width:calc(100% + 52px);font-size:12px;color:#526779;transform:translateY(-50%);display:flex;align-items:center;justify-content:space-between}
.grid span:after{content:"";width:calc(100% - 52px);border-top:1px solid #e0e7ee}
#ret:checked ~ .drawdown,#dd:checked ~ .return{display:none}
.scroll{overflow-x:auto;margin-top:12px}
table{width:100%;border-spacing:0;text-align:right;white-space:nowrap;font-size:13px}
th,td{padding:10px 5px;border-bottom:1px solid #e3e9ed}
th{color:#506477;font-size:12px;font-weight:550}
th:first-child,td:first-child{text-align:left}
.compare tbody tr:first-child{background:#eaf7f3;color:#09644f;font-weight:700}
dl{display:grid;grid-template-columns:1fr auto;gap:9px;margin:16px 0;font-size:13px}
dt{color:#456074}dd{margin:0;font-weight:650;text-align:right}
.sub{margin:12px 0 0;line-height:1.55}
details{margin-bottom:8px;padding:14px 20px}
summary{cursor:pointer;font-size:15px}
footer{padding:18px 0 28px;line-height:1.6}
@media(max-width:1150px){.analysis{grid-template-columns:1fr 1fr}.analysis section:last-child{grid-column:1/-1}}
@media(max-width:950px){.row,.analysis{grid-template-columns:100%}.cards{grid-template-columns:repeat(2,1fr)}}
@media(max-width:620px){
header>div,main{padding:0 14px}header span{display:none}main{padding-top:18px}
section,article,details{padding:14px}.cards,.row,.analysis{gap:10px;margin-bottom:10px}
article{font-size:12px}article strong{font-size:24px}article small{font-size:11px}
fieldset{text-align:left;padding-top:36px}.key{justify-content:space-between;gap:5px}
.graph{height:180px}.axis span:nth-child(even){display:none}
th,td{padding:9px 4px;font-size:12px}h2,legend{font-size:16px}
}
"""

_TRAINING_STYLE = """
.review{background:#fff4da;color:#72400e;padding:12px 16px;border-radius:10px}
.training{margin-bottom:16px;overflow-wrap:anywhere}
.sample{margin:12px 0;display:grid;grid-template-columns:1fr 1.5fr 1fr 1.5fr;gap:12px;font-size:13px;color:#526779}
.sample strong{display:block;color:#12344a;font-size:22px}
@media(max-width:1000px){.sample{grid-template-columns:repeat(2,1fr)}}
@media(max-width:500px){.sample{grid-template-columns:1fr}}
"""
