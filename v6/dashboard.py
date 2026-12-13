"""Self-contained report for a paired V4 and V6 research run."""

from html import escape
from math import ceil, floor, isfinite, log10
from pathlib import Path

import pandas as pd


def _text(value):
    return escape(str(value))


def _fmt(value, spec=".2%"):
    if value is None or value == "" or not isfinite(float(value)):
        return "—"
    return format(float(value), spec).replace("-", "−")


def _points(value):
    return "—" if value is None else _fmt(value * 100, "+.2f") + " pp"


def _gap(a, b):
    return _points(a - b) if a is not None and b is not None else "—"


def _table(cols, rows, empty="No observations available."):
    headings = "".join(f'<th scope="col">{_text(c)}</th>' for c in cols)
    body = "".join(
        '<tr><th scope="row">'
        + _text(row[0])
        + "</th>"
        + "".join(f"<td>{_text(x)}</td>" for x in row[1:])
        + "</tr>"
        for row in rows
    )
    if not body:
        return f"<p>{_text(empty)}</p>"
    return f'<div class="scroll" tabindex="0"><table><thead><tr>{headings}</tr></thead><tbody>{body}</tbody></table></div>'


def _metrics(report):
    m, ref = report["v6"], report["v4"]
    cards = [
        (
            "Net return",
            _fmt(m["total_return"]),
            _gap(m["total_return"], m["spy_return"]) + " vs SPY",
        ),
        ("Profitable trades", _fmt(m["win_rate"]), f"{m['trades']:,} closed"),
        ("Max drawdown", _fmt(m["drawdown"]), "V4  " + _fmt(ref["drawdown"])),
        ("Sharpe ratio", _fmt(m["sharpe"], ".2f"), "V4  " + _fmt(ref["sharpe"], ".2f")),
    ]
    return "".join(
        f"<div>{k}<strong>{value}</strong><small>{note}</small></div>"
        for k, value, note in cards
    )


def _comparison(report, frame):
    m, ref = report["v6"], report["v4"]
    dd = None if frame.empty else (frame.spy / frame.spy.cummax() - 1).min()
    grid = _table(
        ["Portfolio", "Net", "Wins", "Drawdown"],
        [
            [
                label,
                _fmt(metrics["total_return"]),
                _fmt(metrics["win_rate"]),
                _fmt(metrics["drawdown"]),
            ]
            for label, metrics in [
                ("V6", m),
                ("V4", ref),
                (
                    "SPY",
                    {"total_return": m["spy_return"], "win_rate": None, "drawdown": dd},
                ),
            ]
        ],
    )
    rows = []
    for name, key, metric in (
        ("Return", "return_gap", "total_return"),
        ("Win rate", "win_gap", "win_rate"),
    ):
        bounds = (report.get("intervals") or {}).get(key) or (None, None)
        interval = (
            "—" if None in bounds else f"{_points(bounds[0])} to {_points(bounds[1])}"
        )
        rows.append([name, _gap(m[metric], ref[metric]), interval])
    uncertainty = _table(["V6 minus V4", "Gap", "95% interval"], rows)
    return f"""<h2>Portfolio comparison</h2>{grid}
    <h3>Paired differences</h3>{uncertainty}
    <p>Gaps use percentage points. We resample 80-session blocks. An interval that includes zero leaves the direction uncertain.</p>"""


def _graph(frame, mode):
    levels = frame[["v6", "v4", "spy"]]
    values = levels / (levels.iloc[0] if mode == "return" else levels.cummax()) - 1
    low, high = values.min().min(), values.max().max()
    width = max(high - low, 0.001)
    unit = 10 ** floor(log10(width / 4))
    step = next(m * unit for m in (1, 2, 2.5, 5, 10) if m * unit * 4 >= width)
    bottom, top = floor(low / step), ceil(high / step)
    if bottom == top:
        bottom, top = -1, 1

    def y(v):
        return (top - v / step) / (top - bottom)

    height = 300
    paths = []
    for col in reversed(values.columns):
        points = " ".join(
            f"{1000 * i / (len(values) - 1):.3f},{height * y(v):.3f}"
            for i, v in enumerate(values[col])
        )
        if col == "v6":
            paths.insert(
                0,
                f'<polygon points="0,300 {points} 1000,300" fill="url(#wash-{mode})"/>',
            )
        paths.append(
            f'<polyline class="{col}" points="{points}" vector-effect="non-scaling-stroke"/>'
        )

    tick_format = ".2%" if step < 0.005 else ".1%"
    labels = "".join(
        f'<span style="top:{100 * y(i * step):.2f}%" data-label="{_fmt(i * step, tick_format)}"></span>'
        for i in range(bottom, top + 1)
    )
    dates = pd.to_datetime(frame.date)
    ticks = "".join(
        f"<span>{dates.iloc[round((len(frame) - 1) * i / 4)]:%b %y}</span>"
        for i in range(5)
    )
    title = (
        "Cumulative returns"
        if mode == "return"
        else "Drawdown from each portfolio’s peak"
    )
    return f"""<div class="graph {mode}" role="img" aria-label="{title} over the replay. Portfolio results follow the chart.">
    <div class="grid">{labels}</div>
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="wash-{mode}" x2="0" y2="1"><stop stop-color="#2364d7" stop-opacity=".18"/><stop offset="1" stop-color="#2364d7" stop-opacity=".01"/></linearGradient></defs>
    {"".join(paths)}</svg>
    <div class="ticks">{ticks}</div></div>"""


def _chart(frame):
    if len(frame) < 2:
        return "<h2>Equity curve</h2><p>At least two sessions are needed.</p>"
    return f"""<fieldset><legend>Portfolio history</legend>
    <input type="radio" name="metric" id="ret" checked><label for="ret">Return</label>
    <input type="radio" name="metric" id="dd"><label for="dd">Drawdown</label>
    <div class="key"><span>V6</span><span>V4</span><span>SPY</span></div>
    {_graph(frame, "return")}{_graph(frame, "drawdown")}</fieldset>"""


def _signals(ranks, report):
    events = report.get("events")
    coverage = (
        f"{events['matched_events']:,} events matched across {events['covered_stock_days']:,} stock days."
        if events is not None
        else "No external event data supplied."
    )
    picks = _table(
        [
            "Ticker",
            "Sector",
            "Daily weight",
            "Rank score",
            "Win estimate",
            "Sales growth",
            "ROA",
        ],
        [
            [
                r.ticker,
                r.sector,
                _fmt(r.weight),
                _fmt(r.score, ".3f"),
                _fmt(r.win_estimate),
                _fmt(r.growth),
                _fmt(r.roa),
            ]
            for r in ranks.itertuples()
        ],
        "No qualifying stocks for this close.",
    )
    day = report["end"] if ranks.empty else ranks.iloc[0].signal_date
    return f"""<div class="section-title"><h2>Latest V6 signals</h2><span>{_text(day)}</span></div>
    {picks}<p>Weights refer to one day’s allocation, initially 1/40 of capital. Win estimates are uncalibrated. {coverage}</p>"""


def _cutoff(report):
    alternative = report.get("liquidation_return")
    if not alternative:
        return ""
    spy = report["v6"]["spy_return"]
    headline = (
        "SPY beat both strategies when open positions were sold at the final close."
        if spy > max(alternative["v6"], alternative["v4"])
        else "Alternative replay with open positions sold at the final close"
    )
    return f"""<aside><strong>{headline}</strong>
    The main replay skips trades without 40 sessions left. Including shorter trades gives
    {_fmt(alternative["v6"])} for V6, {_fmt(alternative["v4"])} for V4 and {_fmt(spy)} for SPY.
    <b>V6 vs SPY &nbsp; {_gap(alternative["v6"], spy)}</b></aside>"""


def _exceptional(report):
    if not all("exceptional_count" in report[key] for key in ("v4", "v6")):
        return ""
    analysis = _table(
        [
            "Portfolio",
            "Trades",
            "Win rate",
            "Signal dates",
            "First signal",
            "Last signal",
        ],
        [
            [
                key.upper(),
                f"{m['exceptional_count']:,}",
                _fmt(m["exceptional_rate"]),
                f"{m['exceptional_dates']:,}",
                m.get("exceptional_start") or "—",
                m.get("exceptional_end") or "—",
            ]
            for key, m in (("v6", report["v6"]), ("v4", report["v4"]))
        ],
    )
    return f"""<details><summary>High-confidence trades · replay</summary>{analysis}
    <p>Each strategy uses the 90th percentile of its validation win estimates as the cutoff.
    Several trades may share a signal date. Small groups can give misleading win rates.</p></details>"""


def _attribution(report):
    if "contribution" not in report:
        return ""
    metrics = report["contribution"]
    grid = _table(
        ["Completed trades", "Count", "Contribution to V6 minus V4"],
        [
            [label, f"{metrics[key]['trades']:,}", _points(metrics[key]["gap"])]
            for label, key in [
                ("Same stock and signal date", "shared"),
                ("V6 only", "v6_only"),
                ("V4 only", "v4_only"),
            ]
        ],
    )
    return f"""<details><summary>Where the return difference came from</summary>{grid}
    <p>Shared trades reflect changes in position size and reinvested profits. Contributions use profit or loss as a share of starting capital.</p></details>"""


def _research(report):
    costs = _table(
        ["Cost per side", "V6", "V4", "SPY"],
        [
            [f"{r['bps']} bp", *(_fmt(r[k]) for k in ("v6", "v4", "spy"))]
            for r in report["costs"]
        ],
    )
    candidates = _table(
        ["Policy", "Net", "Drawdown", "Sharpe", "Wins", "Trades", "Qualified"],
        [
            [
                r["label"],
                _fmt(r["total_return"]),
                _fmt(r["drawdown"]),
                _fmt(r["sharpe"], ".2f"),
                _fmt(r["win_rate"]),
                f"{r['trades']:,}",
                "Yes" if r["qualified"] else "No",
            ]
            for r in report["candidates"]
        ],
    )
    skipped = ""
    if "skipped" in report["v6"] and "skipped" in report["v4"]:
        skipped = f"""<p>V6 skipped {report["v6"]["skipped"]:,} signals and V4 skipped
        {report["v4"]["skipped"]:,} in the main replay. These totals include signals near
        the end of the sample and any blocked by a drawdown halt.</p>"""
    return f"""{_attribution(report)}{_exceptional(report)}
    <details><summary>Validation results · 2022–24</summary>{candidates}
    <p>Qualification requires at least 250 trades, a positive net return, a drawdown smaller than 20% and no halt.
    V4 is the reference. Only challengers compete for selection.</p></details>
    <details><summary>Trading costs · cumulative replay returns</summary>{costs}{skipped}</details>"""


def dashboard(folder, report):
    """Build dashboard.html from local run outputs, with no external assets."""
    folder = Path(folder)
    frame = pd.read_csv(folder / "curve.csv")
    try:
        ranks = pd.read_csv(folder / "latest.csv", keep_default_na=False)
    except pd.errors.EmptyDataError:
        ranks = pd.DataFrame()
    halted = " and ".join(k.upper() for k in ("v6", "v4") if report[k]["halted"])
    warning = (
        f'<div class="halt" role="alert">Drawdown halt · {halted} stopped opening positions during the replay.</div>'
        if halted
        else ""
    )
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StockPulse V6 · Strategy research</title><style>{_STYLE}</style></head>
<body><header><div class="wrap">
<div class="nav"><div class="brand"><svg viewBox="0 0 34 28" aria-hidden="true"><path d="M1 18H9L14 5L20 23L25 10H33" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>StockPulse <b>V6</b></div>
<span>Research only</span></div>
<div class="title"><div><div class="eyebrow">Historical replay · Reused dates</div>
<h1>{_text(report["policy"])}</h1>
<div>{_text(report["start"])} — {_text(report["end"])} · 5 bp per side</div></div>
<div class="regime"><small>Latest market regime</small><strong>{_text(report["regime"])}</strong></div></div>
<div class="metrics">{_metrics(report)}</div></div></header>
<main class="wrap">{warning}{_cutoff(report)}<div class="primary">
<section>{_chart(frame)}</section><section>{_comparison(report, frame)}</section></div>
<section class="signals">{_signals(ranks, report)}</section>
{_research(report)}
<footer>Historical simulation only. Current constituents introduce survivorship bias. Earlier experiments used the same replay dates. Evaluate both strategies on new paper trades before drawing conclusions.</footer></main></body></html>"""
    (folder / "dashboard.html").write_text(page, encoding="utf-8")


_STYLE = """
*{box-sizing:border-box}
body{margin:0;background:#f2f5f8;color:#142b43;font:14px/1.48 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.wrap{max-width:1340px;margin:auto;padding:0 34px}
header{background:linear-gradient(104deg,#0d2037 27%,#11344d);color:#c9d8eb}
.nav,.brand,.title,.section-title{display:flex;align-items:center;justify-content:space-between;gap:10px}
.nav{border-bottom:1px solid #ffffff29;height:62px;color:white}
.brand{font-size:20px;font-weight:700;letter-spacing:-.6px}
.brand svg{width:32px;color:#53ebca}
.brand b,.nav span,.eyebrow,.regime small{font-weight:640;font-size:11px;letter-spacing:1.35px;text-transform:uppercase}
.brand b{background:#7df1d8;color:#0b2a39;border-radius:4px;padding:2px 6px}
.nav span{color:#c3d6e3}
.title{padding:22px 0 25px}
.eyebrow{color:#7df1d8}
h1{margin:3px 0 5px;font-size:clamp(22px,2.6vw,34px);color:white;letter-spacing:-.04em;line-height:1.22;overflow-wrap:anywhere}
.regime{text-align:right;max-width:40%;overflow-wrap:anywhere}
.regime strong{display:block;font-size:18px;color:white;margin-top:5px}
.metrics{display:grid;grid-template-columns:repeat(4,1fr);padding-bottom:25px}
.metrics div{font-size:14px;font-weight:510}
.metrics div+div{border-left:1px solid #ffffff38;padding-left:12%}
.metrics strong{display:block;color:white;font-size:clamp(25px,2.4vw,34px);letter-spacing:-.035em}
.metrics div:first-child strong{color:#7df1d8}
.metrics small{font-size:13px;font-weight:400}
main.wrap{padding-top:20px;padding-bottom:26px}
.primary{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(445px,1fr);gap:16px;margin-bottom:16px}
section,details{border:1px solid #dae2eb;background:white;border-radius:12px;min-width:0;padding:20px;box-shadow:0 2px 3px #173e6605}
.signals{margin-bottom:16px}
h2,legend,summary{font-size:18px;letter-spacing:-.4px;font-weight:650;line-height:1.35;margin:0}
h3{font-size:15px;letter-spacing:-.2px;margin:18px 0 0}
details{padding:14px 20px;margin-bottom:10px}
summary{font-size:15px;cursor:pointer}
summary::marker{color:#275eae}
footer,p,.section-title span{color:#516479;font-size:13px}
p{margin:12px 0 0;line-height:1.6}
footer{padding:10px 0}
aside{background:#fff8e9;border:1px solid #efd9b5;border-left:4px solid #b86d17;color:#653f15;padding:12px 16px;border-radius:9px;margin-bottom:16px;font-size:13px}
aside strong{font-size:14px;display:block;margin:0 0 3px}
aside b{display:inline-block;margin-left:10px}
.halt{color:#873f0d;background:#fff1d2;border-radius:10px;padding:12px 16px;margin-bottom:16px}
.scroll{overflow:auto;margin-top:8px}
table{border-collapse:collapse;width:100%;text-align:right;white-space:nowrap}
th,td{border-bottom:1px solid #e1e7ed;padding:8px 6px}
thead{font-size:12px;color:#52677c}
th{font-weight:600}
th:first-child{padding-left:0;text-align:left}
td:last-child,th:last-child{padding-right:0}
.primary table:first-child tbody tr:first-child{background:#ebf3ff;color:#15488d}
.primary table:first-child th:first-child{padding-left:7px}
.primary table:first-child td:last-child{padding-right:7px}
.primary h3+.scroll tbody tr:first-child{background:transparent;color:inherit}
.signals td:nth-child(2),.signals th:nth-child(2){text-align:left}
.signals tbody th{color:#16559d}
fieldset{min-width:0;border:0;padding:0;margin:0;position:relative;text-align:right}
legend{position:absolute;top:4px;left:0;padding:0}
input{position:absolute;width:1px;height:1px;opacity:0}
label{display:inline-block;font-size:13px;font-weight:620;cursor:pointer;background:#edf2f7;padding:7px 11px;color:#294359;border-radius:6px}
input:focus-visible+label{outline:3px solid #85a8e3;outline-offset:2px}
input:checked+label{background:#143657;color:white}
.key{display:flex;gap:22px;color:#43576e;font-weight:600;font-size:12px;margin:6px 0 22px}
.key span:before{content:"";display:inline-block;width:19px;vertical-align:middle;border-top:3px solid #185fc9;margin-right:7px}
.key span:nth-child(2):before{border-top:3px dashed #098469}
.key span:nth-child(3):before{border-color:#c16614}
.graph{position:relative;display:none;height:254px;margin:0 14px 35px 58px}
#ret:checked~.return,#dd:checked~.drawdown{display:block}
.graph svg,.grid{position:absolute;inset:0;height:100%;width:100%}
.grid span{position:absolute;display:block;width:100%;border-top:1px solid #dbe3ed}
.grid span:after{content:attr(data-label);font-size:12px;position:absolute;right:100%;margin-right:8px;top:-10px;color:#4d6379}
.ticks{position:absolute;top:100%;left:0;right:0;margin-top:11px;display:flex;justify-content:space-between;font-size:12px;color:#4d6379}
polyline{fill:none;stroke-width:1.9;stroke-linejoin:round}
.v6{stroke:#185fc9;stroke-width:2.5}
.v4{stroke:#098469;stroke-dasharray:6 4}
.spy{stroke:#c16614}
@media(max-width:990px){.primary{grid-template-columns:100%}}
@media(max-width:680px){
.wrap{padding:0 16px}.nav{height:54px}.brand{font-size:18px;gap:6px}.nav span{font-size:10px;letter-spacing:.6px}
.title,.section-title{align-items:flex-start;flex-direction:column}
.regime{max-width:100%;text-align:left}.regime strong{font-size:14px;display:inline;margin-left:8px}
.metrics{grid-template-columns:1fr 1fr;gap:15px 0}.metrics div:nth-child(3){padding:0;border:none}
.metrics small{font-size:12px}.metrics div{font-size:13px}
aside b{margin:5px 0 0;display:block}
.signals th:first-child,details th:first-child{position:sticky;left:0;background:white;white-space:normal;min-width:60px}
.primary h3+.scroll td:last-child{white-space:normal}
section,details{padding:14px}body{font-size:13px}.primary{gap:12px}
.graph{height:187px;margin-right:8px}fieldset{padding-top:34px;text-align:left}
.key{margin:15px 0 22px}.ticks span:nth-child(even){display:none}h2,legend{font-size:17px}
}
"""
