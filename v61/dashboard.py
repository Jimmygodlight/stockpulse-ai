"""Local V6.1 replay with a separate view of completed 40-session trades."""

import json
from math import ceil, floor, log10
from pathlib import Path

import pandas as pd

from v6.dashboard import _fmt, _gap, _points, _table, _text

NAMES = {"v61": "V6.1", "v6": "V6", "v4": "V4"}
LINES = {**NAMES, "spy": "SPY"}


def _headline(report):
    new, old = report["v61"], report["v6"]
    cards = [
        (
            "Net return",
            _fmt(new["total_return"]),
            _gap(new["total_return"], new["spy_return"]) + " vs SPY",
        ),
        ("Profitable trades", _fmt(new["win_rate"]), f"{new['trades']:,} trades"),
        ("Max drawdown", _fmt(new["drawdown"]), "V6 &nbsp; " + _fmt(old["drawdown"])),
        (
            "Sharpe ratio",
            _fmt(new["sharpe"], ".2f"),
            "V6 &nbsp; " + _fmt(old["sharpe"], ".2f"),
        ),
    ]
    return "".join(
        f"<div>{name}<strong>{value}</strong><small>{note}</small></div>"
        for name, value, note in cards
    )


def _comparison(report, curve):
    spy_dd = (curve.spy / curve.spy.cummax() - 1).min() if len(curve) else None
    rows = [
        [
            name,
            _fmt(report[k]["total_return"]),
            _fmt(report[k]["drawdown"]),
            _fmt(report[k]["win_rate"]),
        ]
        for k, name in NAMES.items()
    ]
    rows.append(["SPY", _fmt(report["v61"]["spy_return"]), _fmt(spy_dd), "—"])
    table = _table(["Portfolio", "Net return", "Drawdown", "Win rate"], rows)
    paired = []
    for label, key, metric in (
        ("Return", "return_gap", "total_return"),
        ("Win rate", "win_gap", "win_rate"),
    ):
        bounds = (report.get("intervals") or {}).get(key) or (None, None)
        interval = "—" if None in bounds else " to ".join(_points(x) for x in bounds)
        paired.append(
            [label, _gap(report["v61"][metric], report["v6"][metric]), interval]
        )
    gaps = _table(["V6.1 minus V6", "Gap", "95% interval"], paired)
    return f"""<h2>Portfolio comparison</h2>{table}
    <h3>Paired differences</h3>{gaps}
    <p>Gaps are in percentage points. When an interval includes zero, the direction of the difference remains uncertain.</p>"""


def _plot(values, dates, mode):
    """Render all four lines for offline readers even with scripting disabled."""
    low, high = values.min().min(), values.max().max()
    span = max(high - low, 0.001)
    unit = 10 ** floor(log10(span / 4))
    step = next(m * unit for m in (1, 2, 2.5, 5, 10) if m * unit * 4 >= span)
    bottom, top = floor(low / step), ceil(high / step)
    if bottom == top:
        bottom, top = -1, 1

    def y(x):
        return (top - x / step) / (top - bottom)

    paths = []
    for key in reversed(LINES):
        coords = " ".join(
            f"{1000 * i / (len(values) - 1):.2f},{300 * y(v):.2f}"
            for i, v in enumerate(values[key])
        )
        if key == "v61":
            zero = 300 * y(0)
            paths.insert(
                0,
                f'<polygon points="0,{zero} {coords} 1000,{zero}" fill="url(#wash-{mode})"/>',
            )
        paths.append(
            f'<polyline class="{key}" points="{coords}" vector-effect="non-scaling-stroke"/>'
        )
    precision = ".2%" if step < 0.005 else ".1%"
    labels = "".join(
        f'<span style="top:{100 * y(i * step):.2f}%">{_fmt(i * step, precision)}</span>'
        for i in range(bottom, top + 1)
    )
    ticks = "".join(
        f"<span>{dates.iloc[round((len(values) - 1) * i / 4)]:%b %y}</span>"
        for i in range(5)
    )
    name = "Cumulative return" if mode == "ret" else "Drawdown from peak"
    # Each value shown in the legend is the one plotted for that session.
    readings = [
        [d.strftime("%Y-%m-%d"), *(_fmt(v) for v in row)]
        for d, row in zip(dates, values.itertuples(index=False, name=None))
    ]
    legend = "".join(
        f'<span class="{key}">{label} <b>{value}</b></span>'
        for (key, label), value in zip(LINES.items(), readings[-1][1:])
    )
    return f"""<div class="view {mode}" data-series="{_text(json.dumps(readings, ensure_ascii=False))}">
    <div class="legend">{legend}</div>
    <div class="plot" role="img" aria-label="{name} by session. Results follow the chart.">
    <div class="grid">{labels}</div>
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="wash-{mode}" x2="0" y2="1"><stop stop-color="#13a69c" stop-opacity=".17"/><stop offset="1" stop-color="#13a69c" stop-opacity=".02"/></linearGradient></defs>
    {"".join(paths)}</svg><div class="guide"></div><div class="ticks">{ticks}</div></div>
    <div class="inspect"><output>{readings[-1][0]}</output>
    <input hidden type="range" aria-label="Inspect {name.lower()} by date" min="0" max="{len(values) - 1}" value="{len(values) - 1}"></div></div>"""


def _chart(curve):
    if len(curve) < 2:
        return "<h2>Portfolio history</h2><p>At least two sessions are needed.</p>"
    nav = curve[list(LINES)]
    dates = pd.to_datetime(curve.date)
    return f"""<fieldset><legend>Portfolio history</legend>
    <input type="radio" name="metric" id="ret" checked><label for="ret">Return</label>
    <input type="radio" name="metric" id="dd"><label for="dd">Drawdown</label>
    {_plot(nav / nav.iloc[0] - 1, dates, "ret")}
    {_plot(nav / nav.cummax() - 1, dates, "dd")}</fieldset>"""


def _latest(report, ranks):
    table = _table(
        [
            "Ticker",
            "Sector",
            "Allocation",
            "Rank score",
            "Raw probability",
            "Calibrated",
        ],
        [
            [
                r.ticker,
                r.sector,
                _fmt(r.weight),
                _fmt(r.score, ".3f"),
                _fmt(r.probability),
                _fmt(r.calibrated),
            ]
            for r in ranks.itertuples()
        ],
        "No qualifying stocks for this close.",
    )
    day = report["end"] if ranks.empty else ranks.iloc[0].signal_date
    return f"""<div class="heading"><h2>Latest V6.1 signals</h2><span>{_text(day)}</span></div>
    {table}<p>Allocation is a share of one day’s budget. Both probabilities estimate a profit after 40 sessions. These are research signals.</p>"""


def _horizon(report):
    rows = []
    for key, name in NAMES.items():
        m = report["full"][key]
        high = report[key]
        rows.append(
            [
                name,
                _fmt(m["total_return"]),
                f"{m['trades']:,}",
                _fmt(m["win_rate"]),
                f"{high['exceptional_count']:,}",
                f"{high['exceptional_dates']:,}",
                _fmt(high["exceptional_rate"]),
            ]
        )
    holdings = _table(
        [
            "Portfolio",
            "Return",
            "Trades",
            "Win rate",
            "High confidence",
            "Dates",
            "Group win rate",
        ],
        rows,
    )
    cal = report.get("calibration") or {}
    raw = _fmt(cal.get("raw_brier"), ".4f")
    calibrated = _fmt(cal.get("brier"), ".4f")
    return f"""<section><h2>Complete 40-session trades</h2>{holdings}
    <p>This comparison excludes positions without 40 sessions left. The last three columns cover high-confidence trades, their distinct signal dates and their win rate. Positions opened together can share a market move.</p></section>
    <section><h2>V6.1 calibration</h2><h3>Brier score · 40 sessions</h3>
    <div class="calibration"><span>Raw<strong>{raw}</strong></span><span>Calibrated<strong>{calibrated}</strong></span></div>
    <p>A lower score means the probability estimates were closer to actual win and loss outcomes.</p></section>"""


def _coverage(report):
    audit = report.get("membership")
    if not audit:
        return ""
    snapshots = {s["date"]: s for s in audit["snapshots"]}
    last = audit["latest"]
    if last:
        snapshots[last["date"]] = last
    rows = [
        [day, s["members"], s["covered"], _fmt(s["coverage"])]
        for day, s in snapshots.items()
    ]
    table = _table(["Session", "Index members", "Tickers present", "Coverage"], rows)
    missing = audit["missing_count"]
    note = (
        "One distinct ticker was"
        if missing == 1
        else f"{missing:,} distinct tickers were"
    )
    warning = " The membership history is stale." if audit["stale"] else ""
    return f"""<details><summary>Index membership · {_text(report["membership_mode"])}</summary>
    {table}<p>{note} missing across the audited period. Coverage checks for names in the input data. It cannot establish whether a stock had usable quotes on a given date.{warning}</p></details>"""


def _research(report):
    fees = _table(
        ["Cost per side", *LINES.values()],
        [
            [f"{row['bps']} bp", *(_fmt(row[k]) for k in LINES)]
            for row in report["costs"]
        ],
    )
    candidates = _table(
        ["Policy", "Net", "Drawdown", "Sharpe", "Win rate", "Trades", "Qualified"],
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
    events = report.get("events")
    coverage = (
        f"{events['matched_events']:,} external events matched across {events['covered_stock_days']:,} stock days."
        if events
        else "No external event scores supplied."
    )
    return f"""<details><summary>Validation results</summary>{candidates}<p>{coverage}</p></details>
    <details><summary>Trading costs and net returns</summary>{fees}
    <p>Each row includes the cost of closing outstanding positions on the last day. One basis point is 0.01%.</p></details>"""


def dashboard(folder, report):
    """Write the self-contained study alongside the paired replay exports."""
    folder = Path(folder)
    curve = pd.read_csv(folder / "curve.csv")
    try:
        ranks = pd.read_csv(folder / "latest.csv", keep_default_na=False)
    except pd.errors.EmptyDataError:
        ranks = pd.DataFrame()
    halted = ", ".join(name for k, name in NAMES.items() if report[k]["halted"])
    alert = (
        f'<aside role="alert">{halted} stopped opening new positions after reaching the drawdown threshold.</aside>'
        if halted
        else ""
    )
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StockPulse V6.1 · Historical research</title><style>{_STYLE}</style></head>
<body><header><div class="wrap">
<div class="brand"><svg viewBox="0 0 34 28" aria-hidden="true"><path d="M1 18H9L14 5L20 23L25 10H33" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>StockPulse <b>V6.1</b></div>
<span>Historical replay</span></div></header>
<main class="wrap">
<div class="heading title"><h1>{_text(report["policy"])}</h1>
<span>{_text(report["start"])} — {_text(report["end"])} &nbsp; · &nbsp; 5 bp per side</span></div>
<div class="summary">{_headline(report)}</div>
<div class="note">Includes open positions sold at the final close. {_text(report["status"])}</div>
{alert}
<div class="split"><section>{_chart(curve)}</section><section class="comparison">{_comparison(report, curve)}</section></div>
<section class="signals">{_latest(report, ranks)}</section>
<div class="split horizon">{_horizon(report)}</div>
{_research(report)}{_coverage(report)}
<footer>Historical simulation only. Reusing dates and excluding former constituents can distort results. New paper observations provide a separate test.</footer>
</main><script>{_INSPECT}</script></body></html>"""
    (folder / "dashboard.html").write_text(page, encoding="utf-8")


_INSPECT = r"""
for (const table of document.querySelectorAll('.signals table, .horizon table, details table')) {
  const headings = table.tHead.rows[0].cells;
  for (const cell of table.querySelectorAll('td')) {
    cell.dataset.label = headings[cell.cellIndex].textContent;
  }
  table.classList.add('adapt');
}
for (const view of document.querySelectorAll('.view')) {
  const series = JSON.parse(view.dataset.series);
  const plot = view.querySelector('.plot');
  const values = view.querySelectorAll('.legend b');
  const slider = view.querySelector('input');
  const guide = view.querySelector('.guide');
  const date = view.querySelector('output');
  function inspect(index) {
    const [day, ...numbers] = series[index];
    date.textContent = day;
    values.forEach((node, i) => node.textContent = numbers[i]);
    slider.value = index;
    slider.setAttribute('aria-valuetext', day + ', ' + Array.from(values, item => item.parentElement.textContent).join(', '));
    guide.style.left = 100 * index / (series.length - 1) + '%';
  }
  slider.hidden = false;
  slider.addEventListener('input', () => inspect(slider.valueAsNumber));
  plot.addEventListener('pointermove', event => {
    const rect = plot.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    inspect(Math.round(fraction * (series.length - 1)));
  });
  inspect(series.length - 1);
}
"""

_STYLE = """
:root{--ink:#10283d;--muted:#516779;--accent:#00746d;--edge:#dbe5eb;--night:#0c2539}
*{box-sizing:border-box}
body{margin:0;background:#f1f5f7;color:var(--ink);font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.wrap{max-width:1392px;padding:0 36px;margin:auto}
header{background:var(--night);color:white}
header .wrap,.heading,.brand,.inspect{display:flex;align-items:center;justify-content:space-between;gap:10px}
header .wrap{height:62px}
.brand{font-size:20px;letter-spacing:-.6px;font-weight:700}
.brand svg{width:31px;color:#57dec5}
.brand b,header span{font-size:11px;font-weight:650;letter-spacing:1.25px;text-transform:uppercase}
.brand b{padding:2px 6px;border-radius:4px;color:#032d34;background:#7aebd9}
header span{color:#c7d9e3}
h1,h2,h3,legend,summary{font-weight:650;letter-spacing:-.45px;line-height:1.3;margin:0}
h1{font-size:clamp(24px,2.2vw,32px);letter-spacing:-.85px;overflow-wrap:anywhere}
h2,legend{font-size:18px}
h3,summary{font-size:15px;letter-spacing:-.25px}
h3{margin-top:20px}
.title{padding:21px 0 17px}
.heading{flex-wrap:wrap}
.heading span,p,footer,.note,.calibration span,.inspect{font-size:13px;color:var(--muted)}
p{margin:12px 0 0;line-height:1.55}
.summary,.split{display:grid;gap:16px}
.summary{grid-template-columns:repeat(4,minmax(0,1fr));gap:0;padding:19px 0 20px;color:#c4dae7;font-weight:510;background:linear-gradient(110deg,#0c2b43 10%,#123a4e 98%);border-radius:14px}
.summary div{padding-left:10%}
.summary div+div{border-left:1px solid #ffffff30}
.summary strong{font-size:clamp(26px,2.45vw,35px);font-weight:650;line-height:1.25;letter-spacing:-1px;color:white;display:block;margin:4px 0}
.summary div:first-child strong{color:#79f2d9}
.summary small{font-size:13px;font-weight:400}
.note{padding:13px 2px 16px}
aside{background:#ffedd0;color:#6a350d;font-weight:600;padding:12px 16px;border-radius:10px;margin-bottom:16px}
.split{grid-template-columns:minmax(0,1.65fr) minmax(450px,1fr);margin-bottom:16px}
section,details{min-width:0;background:white;border:1px solid var(--edge);border-radius:13px;padding:20px;box-shadow:0 2px 6px #233e5404}
.signals{margin-bottom:16px}
.horizon{grid-template-columns:minmax(0,2fr) minmax(300px,1fr)}
.calibration{display:flex;gap:20%;margin:12px 0}
.calibration strong{display:block;font-weight:620;font-size:22px;letter-spacing:-.3px;color:var(--ink)}
details{margin-bottom:10px;padding:15px 20px}
summary{cursor:pointer}
summary::marker{color:var(--accent)}
footer{padding:12px 0 28px}
.scroll{overflow:auto;margin-top:9px}
table{border-collapse:collapse;width:100%;white-space:nowrap;text-align:right}
th,td{border-bottom:1px solid #e0e8ee;padding:8px}
th{font-weight:600}
thead{color:var(--muted);font-size:12px}
th:first-child,.signals tr :nth-child(2){text-align:left}
.comparison h2+.scroll tbody tr:first-child,.horizon tr:first-child:has(td){background:#e1f6f3;color:#075e5d}
.signals tbody th{color:var(--accent)}
.signals td:last-child{font-weight:600}
fieldset{min-width:0;border:0;position:relative;padding:0;margin:0;text-align:right}
legend{position:absolute;left:0;top:4px;padding:0}
input[type=radio]{opacity:0;position:absolute;width:1px;height:1px}
input:focus-visible+label{outline:3px solid #8dd7d4;outline-offset:2px}
label{font-size:13px;font-weight:620;cursor:pointer;display:inline-block;padding:6px 12px;background:#edf3f6;color:#334d65;border-radius:7px}
input:checked+label{background:#173e54;color:white}
.view{display:none}
#ret:checked~.ret,#dd:checked~.dd{display:block}
.legend{display:flex;gap:15px;flex-wrap:wrap;text-align:left;font-size:12px;color:var(--muted);margin:12px 0 24px}
.legend span{display:flex;align-items:center;gap:5px;font-weight:550}
.legend b{color:var(--ink);font-weight:600;min-width:52px}
.legend span::before{content:"";width:17px;display:inline-block;border-top:3px solid var(--line)}
.v61{--line:#007a71}
.v6{--line:#5263ce;stroke-dasharray:6 4}
.v4{--line:#69829b;stroke-dasharray:2 3}
.spy{--line:#c16c12}
.legend .v6::before{border-top-style:dashed}
.legend .v4::before{border-top-style:dotted}
.plot{height:245px;position:relative;margin:0 14px 42px 64px;cursor:crosshair}
.plot svg,.grid{position:absolute;inset:0;height:100%;width:100%}
.grid span{position:absolute;left:0;width:100%;border-top:1px solid #dce4ea;color:var(--muted);line-height:0;font-size:12px;text-align:left;text-indent:-61px}
.ticks{position:absolute;left:0;right:0;top:100%;padding-top:12px;display:flex;justify-content:space-between;color:var(--muted);font-size:12px}
polyline{stroke:var(--line);stroke-width:1.8;stroke-linejoin:round;fill:none}
polyline.v61{stroke-width:2.4}
.guide{position:absolute;top:0;bottom:0;left:100%;border-left:1px solid #173e5466;pointer-events:none}
.inspect{gap:16px;padding:4px 3px 0;font-weight:600}
.inspect input{accent-color:var(--accent);min-width:0;flex-grow:1;margin:0;cursor:pointer}
@media(max-width:1010px){
.split{grid-template-columns:100%}
.calibration{gap:14%}
}
@media(max-width:740px){
.wrap{padding:0 16px}
header .wrap{height:54px}
.brand{font-size:17px;gap:6px}
.brand svg{width:24px}
header span,.brand b{font-size:10px;letter-spacing:.6px}
.title{padding:16px 0;gap:6px}
.summary{grid-template-columns:1fr 1fr;gap:15px 0;padding:15px 0;font-size:13px}
.summary div{padding-left:8%}
.summary div:nth-child(3){border:0}
.summary small{font-size:12px}
section,details{padding:14px}
table{font-size:13px}
th,td{padding:8px 6px}
th:first-child{position:sticky;left:0;background:white;max-width:130px;white-space:normal}
.comparison h2+.scroll tbody tr:first-child th,.horizon tbody tr:first-child th{background:#e1f6f3}
.comparison h3+.scroll td:last-child{white-space:normal}
}
@media(max-width:640px) {
table.adapt,table.adapt tbody,table.adapt tr,table.adapt th{display:block}
table.adapt thead{position:absolute;clip-path:inset(50%);height:1px;overflow:hidden}
table.adapt tbody tr{border-top:1px solid var(--edge);padding:7px;margin-bottom:6px}
table.adapt th:first-child{max-width:100%;position:static;font-size:14px;border:0;padding:2px 0 4px}
table.adapt td{display:flex;justify-content:space-between;gap:6px;padding:3px 0;border:0;white-space:normal;text-align:right}
table.adapt td::before{content:attr(data-label);color:var(--muted);font-size:12px;font-weight:500;text-align:left}
}
@media(max-width:375px) {
.comparison th,.comparison td{padding:7px 3px;font-size:12px}
.comparison th{white-space:normal;font-size:11px}
}
@media(max-width:580px){
h2,legend{font-size:17px}
fieldset{padding-top:34px;text-align:left}
.legend{display:grid;grid-template-columns:1fr 1fr;gap:7px 10px;margin:16px 0 21px}
.plot{height:190px;margin-left:55px}
.grid span{font-size:11px;text-indent:-54px}
.ticks span:nth-child(even){display:none}
}
"""
