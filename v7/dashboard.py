"""Portable V7 replay. Native controls keep both charts and all cost scenarios usable offline."""

import json
from math import ceil, floor, isfinite, log10
from pathlib import Path

import pandas as pd

from v6.dashboard import _fmt, _gap, _points, _text

from .gate import LABELS

_NAMES = {"v7": "V7", "v6": "V6", "spy": "SPY"}


def _summary(base):
    new, old = base["v7"], base["v6"]
    net = new["total_return"]
    cards = [
        ("V7 net return", _fmt(net), f"V6 &nbsp; {_fmt(old['total_return'])}"),
        (
            "V7 vs V6",
            _gap(net, old["total_return"]),
            _gap(net, base["spy"]) + " vs SPY",
        ),
        ("Max drawdown", _fmt(new["drawdown"]), f"V6 &nbsp; {_fmt(old['drawdown'])}"),
        (
            "Stock win rate",
            _fmt(new["stock_win_rate"]),
            f"{new['stock_trades']:,} stock trades",
        ),
    ]
    return "".join(
        f"<div>{name}<strong>{value}</strong><small>{note}</small></div>"
        for name, value, note in cards
    )


def _switch(group, key, label, panel, selected):
    return f"""<input type="radio" name="{group}" id="{key}"{" checked" if selected else ""}>
    <label for="{key}">{label}</label><div class="panel">{panel}</div>"""


def _view(nav, dates, mode):
    """Each series uses its own initial value and running peak."""
    is_return = mode == "ret"
    levels = nav / (nav.iloc[0] if is_return else nav.cummax()) - 1
    lo, hi = levels.min().min(), levels.max().max()
    target = max(hi - lo, 0.001) / 5
    unit = 10 ** floor(log10(target))
    step = next(x * unit for x in (1, 2, 2.5, 5, 10) if x * unit >= target)
    top, bottom = ceil(hi / step), floor(lo / step)
    if top == bottom:
        top, bottom = 1, -1

    def y(value):
        return (top - value / step) / (top - bottom)

    lines = []
    for key in reversed(_NAMES):
        pts = " ".join(
            f"{1000 * i / (len(nav) - 1):.2f},{300 * y(value):.2f}"
            for i, value in enumerate(levels[key])
        )
        if key == "v7":
            zero = 300 * y(0)
            lines.insert(
                0,
                f'<polygon points="0,{zero} {pts} 1000,{zero}" fill="url(#wash-{mode})"/>',
            )
        lines.append(
            f'<polyline class="{key}" points="{pts}" vector-effect="non-scaling-stroke"/>'
        )
    axis = "".join(
        f'<span style="top:{100 * y(i * step):.3f}%">{_fmt(i * step, ".2%" if step < 0.005 else ".1%")}</span>'
        for i in range(bottom, top + 1)
    )
    last = len(nav) - 1
    fmt = "%b %y" if (dates[-1] - dates[0]).days > 180 else "%d %b"
    ticks = "".join(
        f"<span>{dates[round(last * i / 4)]:{fmt}}</span>" for i in range(5)
    )
    values = [
        [day.strftime("%Y-%m-%d"), *(_fmt(v) for v in row)]
        for day, row in zip(
            dates, levels.itertuples(index=False, name=None), strict=True
        )
    ]
    legend = "".join(
        f'<span class="{key}">{name} <b>{value}</b></span>'
        for (key, name), value in zip(_NAMES.items(), values[-1][1:], strict=True)
    )
    metric = "Cumulative return" if is_return else "Drawdown from peak"
    panel = f"""<div class="view {mode}" data-values="{_text(json.dumps(values, ensure_ascii=False))}">
    <div class="legend">{legend}</div>
    <div class="plot" role="img" aria-label="{metric} by session for V7, V6 and SPY">
    <div class="axis">{axis}</div>
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="wash-{mode}" x2="0" y2="1"><stop stop-color="#10a98e" stop-opacity=".20"/>
    <stop offset="1" stop-color="#10a98e" stop-opacity=".03"/></linearGradient></defs>
    {"".join(lines)}</svg><div class="cursor"></div><div class="ticks">{ticks}</div></div>
    <div class="readout"><output>{values[-1][0]}</output>
    <input hidden type="range" min="0" max="{last}" value="{last}" aria-label="Inspect {metric.lower()} by date"></div></div>"""
    return _switch(
        "history", mode, "Return" if is_return else "Drawdown", panel, is_return
    )


def _history(curve):
    if len(curve) < 2:
        return "<p>At least two sessions are required to plot returns.</p>"
    frame = pd.DataFrame(curve)
    dates = pd.DatetimeIndex(frame.date)
    nav = frame[list(_NAMES)]
    if not ((nav > 0) & (nav < float("inf"))).all().all():
        raise ValueError("Expected positive, finite portfolio values")
    return "".join(_view(nav, dates, mode) for mode in ("ret", "dd"))


def _review(report):
    decision = _text(report["gate"]["decision"])
    reasons = "".join(f"<li>{_text(note)}</li>" for note in report["gate"]["reasons"])
    qualified = "Passed" if report["selection"]["qualified"] else "Did not pass"
    counts = report["decisions"]
    total = sum(counts.values())
    blocks = "".join(
        f'<i class="{k}" style="flex:{int(counts[k])}"></i>'
        for k in ("kept", "replaced", "rejected")
    )
    stats = "".join(
        f'<div class="{k}">{k.capitalize()}<strong>{counts[k]:,}</strong></div>'
        for k in ("kept", "replaced", "rejected")
    )
    changes = (
        f'<div class="bar" aria-hidden="true">{blocks}</div><div class="counts">{stats}</div>'
        if total
        else "<p>No V6 signals to review.</p>"
    )
    return f"""<div><h2>Model decision</h2><strong class="verdict">{decision}</strong>
    <p>V7 validation &nbsp;·&nbsp; <b>{qualified}</b></p>
    <ul>{reasons}</ul></div>
    <div class="changes"><h3>How the V7 challenger treated V6 picks</h3>{changes}</div>"""


def _table(title, labels, rows):
    heading = "".join(f'<th scope="col">{_text(x)}</th>' for x in labels)
    table = []
    for name, *cells in rows:
        body = "".join(
            f'<td data-label="{_text(label)}">{"<b>Halted</b>" if value == "Halted" else _text(value)}</td>'
            for label, value in zip(labels[1:], cells, strict=True)
        )
        table.append(f'<tr><th scope="row">{_text(name)}</th>{body}</tr>')
    return f"""<table aria-label="{_text(title)}">
      <thead><tr>{heading}</tr></thead><tbody>{"".join(table)}</tbody></table>"""


def _details(report):
    parts = []
    if report.get("completed"):
        labels = [
            "Stocks",
            "Trades",
            "Beat SPY",
            "Matched gap",
            "High confidence",
            "Signal dates",
            "Win rate",
            "Gap vs SPY",
        ]
        rows = []
        for key in ("v7", "v6"):
            m = report["completed"][key]
            rows.append(
                [
                    _NAMES[key],
                    f"{m['trades']:,}",
                    _fmt(m["beat_rate"]),
                    _points(m["matched_spy_gap"]),
                    f"{m['exceptional_trades']:,}",
                    f"{m['exceptional_dates']:,}",
                    _fmt(m["exceptional_rate"]),
                    _points(m["exceptional_gap"]),
                ]
            )
        title = "Complete 40-session stock trades"
        parts.append(f"""<details><summary>{title}</summary>{_table(title, labels, rows)}
        <p>Matched gaps compare the same dollars in stocks and SPY on the same dates, with 5 bp per side.
        The final four columns cover only trades at or above the validation confidence cutoff.</p></details>""")
    if report.get("diagnostics"):
        labels = [
            "Alternative",
            "Net return",
            "Max drawdown",
            "Stock trades",
            "Stock win rate",
            "Entries",
        ]
        names = {
            **LABELS,
            "fixed_50": "50% of unused cash in SPY",
            "fixed_100": "100% of unused cash in SPY",
        }
        rows = [
            [
                names.get(k, k),
                _fmt(m["total_return"]),
                _fmt(m["drawdown"]),
                f"{m['stock_trades']:,}",
                _fmt(m["stock_win_rate"]),
                "Halted" if m["halted"] else "No halt",
            ]
            for k, m in report["diagnostics"].items()
        ]
        title = "Alternative stock and cash rules"
        parts.append(f"""<details class="alternatives"><summary>{title}</summary>{_table(title, labels, rows)}
        <p>These additional tests at 5 bp per side have no effect on the model decision.
        Fixed percentages apply to the unused daily budget when V6 picks stocks.</p></details>""")
    if report.get("fixed_half_costs"):
        benchmark = {r["bps"]: r["spy"] for r in report["costs"]}
        labels = [
            "Cost per side",
            "Net return",
            "SPY",
            "vs SPY",
            "Max drawdown",
            "Entries",
        ]
        rows = []
        for m in report["fixed_half_costs"]:
            fee = m["bps"]
            spy = benchmark[fee]
            rows.append(
                [
                    f"{fee} bp",
                    _fmt(m["total_return"]),
                    _fmt(spy),
                    _gap(m["total_return"], spy),
                    _fmt(m["drawdown"]),
                    "Halted" if m["halted"] else "No halt",
                ]
            )
        title = "Fixed 50% allocation under higher costs"
        parts.append(f"""<details class="alternatives"><summary>{title}</summary>{_table(title, labels, rows)}
        <p>This separate test invests half the unused daily budget in SPY whenever V6 picks stocks.</p></details>""")
    return "".join(parts)


def _costs(row):
    labels = [
        "Portfolio",
        "Net return",
        "vs SPY",
        "Max drawdown",
        "Stock win rate",
        "Stock trades",
        "Entries",
    ]
    rows = []
    for key, name in _NAMES.items():
        if key == "spy":
            cells = [_fmt(row["spy"]), "—", _fmt(row["spy_drawdown"]), "—", "—", "—"]
        else:
            m = row[key]
            cells = [
                _fmt(m["total_return"]),
                _gap(m["total_return"], row["spy"]),
                _fmt(m["drawdown"]),
                _fmt(m["stock_win_rate"]),
                f"{m['stock_trades']:,}",
                "Halted" if m["halted"] else "No halt",
            ]
        rows.append([name, *cells])
    bps = row["bps"]
    content = _table(
        f"Portfolio comparison at {bps} basis points per side", labels, rows
    )
    return _switch("fee", f"fee-{bps}", f"{bps} bp", content, bps == 5)


def dashboard(folder, report, curve):
    """Render a fixed five-basis-point history and separate fee comparisons."""
    costs = sorted(report["costs"], key=lambda item: item["bps"])
    fees = [c["bps"] for c in costs]
    if (
        5 not in fees
        or len(set(fees)) != len(fees)
        or not all(isfinite(x) and x >= 0 for x in fees)
    ):
        raise ValueError("Need unique nonnegative cost scenarios including 5 bps")
    base = costs[fees.index(5)]
    membership = (
        "Historical membership" if report["historical"] else "Snapshot membership"
    )
    halted = " and ".join(_NAMES[k] for k in ("v7", "v6") if base[k]["halted"])
    notice = (
        f"<aside>Halted new entries for {halted} at 5 bp per side.</aside>"
        if halted
        else ""
    )
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StockPulse V7 · Portfolio replay</title><style>{_STYLE}</style></head>
<body><header><div class="wrap">
<div class="brand"><svg aria-hidden="true" viewBox="0 0 34 28"><path d="M1 18H9L14 5L20 23L25 10H33" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>StockPulse <b>V7</b></div>
<span>Historical replay</span></div></header>
<main class="wrap"><div class="title"><div><h1>V7 vs V6 and SPY</h1>
<p>Challenger &nbsp;·&nbsp; <b>{_text(report["challenger"])}</b></p></div>
<div class="period">{_text(report["start"])} to {_text(report["end"])}
<p>{report["equities"]:,} stocks &nbsp;·&nbsp; {membership}</p></div></div>
<div class="summary">{_summary(base)}</div>
<p class="note">Returns and portfolio history include 5 bp per side and the cost of selling open holdings at the final close.</p>{notice}
<div class="columns"><section class="switch" aria-labelledby="history-title">
<h2 id="history-title">Portfolio history</h2>{_history(curve)}</section>
<section class="review">{_review(report)}</section></div>
<section class="costs"><div class="switch" role="group" aria-labelledby="cost-title">
<h2 id="cost-title">Cost comparison</h2>{"".join(_costs(row) for row in costs)}</div>
<p>Choose a cost per side for this table. One basis point (bp) is 0.01%. Gaps use percentage points (pp).
Stock counts and win rates exclude SPY allocations.</p></section>
{_details(report)}
<footer>Historical simulation only. Previously studied dates and incomplete constituent histories can distort results. New paper trades provide a separate test.</footer>
</main><script>{_SCRIPT}</script></body></html>"""
    (Path(folder) / "dashboard.html").write_text(page, encoding="utf-8")


_SCRIPT = """
for (const view of document.querySelectorAll('.view')) {
  const rows = JSON.parse(view.dataset.values);
  const plot = view.querySelector('.plot');
  const slider = view.querySelector('input');
  const date = view.querySelector('output');
  const cursor = view.querySelector('.cursor');
  const values = view.querySelectorAll('.legend b');
  function inspect(i) {
    const [day, ...numbers] = rows[i];
    date.textContent = day;
    values.forEach((node, n) => node.textContent = numbers[n]);
    slider.value = i;
    slider.setAttribute('aria-valuetext', day + ', ' + Array.from(values, n => n.parentNode.textContent).join(', '));
    cursor.style.left = 100 * i / (rows.length-1) + '%';
  }
  function point(event) {
    const rect = plot.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left)/rect.width));
    inspect(Math.round(x * (rows.length-1)));
  }
  slider.hidden = false;
  slider.addEventListener('input', () => inspect(slider.valueAsNumber));
  plot.addEventListener('pointermove', point);
  plot.addEventListener('pointerdown', point);
  inspect(rows.length-1);
}
"""

_STYLE = """
:root{--ink:#102c40;--muted:#50687a;--line:#dbe5ea;--teal:#007a72}
*{box-sizing:border-box}
body{margin:0;background:#f2f6f8;color:var(--ink);font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.wrap{max-width:1360px;margin:auto;padding:0 36px}
header{background:#0d2539;color:white}
header .wrap,.brand,.title,.readout,.counts{display:flex;align-items:center;justify-content:space-between;gap:10px}
header .wrap{height:60px}
.brand{font-size:20px;font-weight:700;letter-spacing:-.6px}
.brand svg{width:31px;color:#65e6cb}
.brand b,header span{font-size:11px;font-weight:650;letter-spacing:1.3px;text-transform:uppercase}
header span{color:#cbdeea}
.brand b{border-radius:4px;background:#78e6cf;color:#042739;padding:2px 6px}
.title{padding:22px 0 18px;flex-wrap:wrap}
.period{text-align:right;font-weight:600}
h1,h2,h3{margin:0;line-height:1.3;letter-spacing:-.45px;font-weight:650}
h1{font-size:clamp(24px,2.4vw,32px);letter-spacing:-1px}
h2{font-size:18px}
h3{font-size:14px;letter-spacing:-.2px}
p,footer,ul{font-size:13px;color:var(--muted);font-weight:410;margin:12px 0 0}
.title p,.review p{margin:4px 0 0;overflow-wrap:anywhere}
b{font-weight:620}
.note{margin:11px 0 15px}
aside{padding:10px 16px;margin-bottom:14px;border-radius:9px;background:#ffe9cf;color:#7a3e08;font-weight:600}
.summary{display:grid;grid-template-columns:repeat(4,1fr);padding:19px 0;background:linear-gradient(113deg,#0d2a42,#133c50);color:#d0e0ed;border-radius:14px}
.summary div{padding-left:10%;font-weight:530}
.summary div+div{border-left:1px solid #ffffff30}
.summary strong{display:block;font-size:clamp(26px,2.55vw,35px);letter-spacing:-.95px;margin:4px 0;line-height:1.2;color:white;font-weight:650}
.summary div:first-child strong{color:#7af3d5}
.summary small{font-size:13px;font-weight:410}
.columns{display:grid;grid-template-columns:minmax(0,1.85fr) minmax(346px,1fr);gap:16px;margin-bottom:16px}
details{margin-top:12px}
summary{font-size:15px;font-weight:620;cursor:pointer}
summary::marker{color:var(--teal)}
.alternatives tbody tr:first-child{background:white;color:inherit}
.alternatives tbody tr:first-child td{font-weight:460}
section,details{padding:20px 22px;background:white;border:1px solid var(--line);border-radius:14px;min-width:0}
.switch{display:flex;gap:5px;flex-wrap:wrap;align-items:center;align-content:start;min-width:0}
.switch h2{margin-right:auto}
input[type=radio]{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
label{cursor:pointer;padding:6px 12px;border-radius:7px;font-size:13px;font-weight:600;background:#eaf1f5;color:#334d65}
label:hover{background:#d8e6ed}
input:checked+label{background:#173e54;color:white}
input:focus-visible+label{outline:3px solid #69cbc2;outline-offset:2px}
.panel{display:none;order:1;flex:1 0 100%;min-width:0}
input:checked+label+.panel{display:block}
.legend{display:flex;align-items:center;gap:20px;color:var(--muted);font-size:13px;margin:11px 0 25px}
.legend span{display:flex;align-items:center;gap:6px;font-weight:530}
.legend b{min-width:55px;color:var(--ink)}
.spy,.rejected{--color:#bf671a}
.v6,.replaced{--color:#6565c9}
.v7,.kept{--color:var(--teal)}
.legend span::before{content:"";width:18px;border-top:3px solid var(--color)}
.legend .v6::before{border-top-style:dashed}
.plot{position:relative;height:218px;margin:0 15px 39px 57px;cursor:crosshair}
.plot svg,.axis{position:absolute;inset:0;width:100%;height:100%}
.axis span{position:absolute;left:0;width:100%;border-top:1px solid #dbe6eb;color:var(--muted);font-size:12px;line-height:0;text-indent:-56px}
.ticks{display:flex;justify-content:space-between;position:absolute;top:100%;left:0;right:0;padding-top:9px;color:var(--muted);font-size:12px}
polyline{fill:none;stroke:var(--color);stroke-width:1.8;stroke-linejoin:round}
polyline.v7{stroke-width:2.4}
polyline.v6{stroke-dasharray:6 3}
.cursor{position:absolute;top:0;bottom:0;left:100%;border-left:1px solid #15394a6b;pointer-events:none}
.readout{gap:15px;justify-content:start;font-size:13px;font-weight:600}
.readout input{flex:1;min-width:0;accent-color:var(--teal);margin:0;cursor:pointer}
.review{display:flex;flex-direction:column;justify-content:space-between;gap:18px;overflow-wrap:anywhere}
.verdict{display:block;color:#14475a;font-size:25px;font-weight:650;letter-spacing:-.85px;line-height:1.2;margin:13px 0 7px}
ul{padding:0;list-style:none}
li{padding:0 0 4px 15px;position:relative}
li::before{position:absolute;left:0;top:.61em;content:"";width:6px;height:6px;border-radius:50%;background:#c48535}
.changes{padding-top:17px;border-top:1px solid var(--line)}
.bar{display:flex;overflow:hidden;height:9px;border-radius:8px;margin:12px 0 10px}
.bar i,.counts div::before{background:var(--color)}
.counts div{font-size:12px;color:var(--muted)}
.counts div::before{content:"";display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px}
.counts strong{display:block;color:var(--ink);font-size:20px;font-weight:630;letter-spacing:-.4px}
table{width:100%;border-collapse:collapse;text-align:right;margin-top:10px}
th,td{border-bottom:1px solid var(--line);padding:8px;font-weight:460}
th{text-align:left;font-weight:630}
thead th{font-size:12px;color:var(--muted);text-align:right}
thead th:first-child{text-align:left}
tbody tr:first-child{background:#e0f6f2;color:#055f59}
tbody tr:first-child td{font-weight:600}
td b{color:#814400}
footer{padding:0 2px 22px}
@media(max-width:1050px){
.wrap{padding:0 20px}
.columns{grid-template-columns:minmax(0,1.5fr) minmax(312px,1fr)}
section,details{padding:17px}
.legend{gap:10px}
}
@media(max-width:850px){
.columns{grid-template-columns:100%}
.summary{grid-template-columns:1fr 1fr;gap:14px 0;padding:15px 0}
.summary div:nth-child(3){border:0}
.summary div{padding-left:8%}
table{font-size:13px}
th,td{padding:8px 5px}
label{padding:6px 9px}
}
@media(max-width:680px){
.wrap{padding:0 14px}
header .wrap{height:53px}
.brand{font-size:17px;gap:6px}
.brand svg{width:25px}
.brand b,header span{font-size:10px;letter-spacing:.65px}
.title{padding:17px 0;gap:9px}
.period{text-align:left;font-size:13px}
.summary small,.note{font-size:12px}
.summary{font-size:13px}
section,details{padding:15px}
.costs h2{flex-basis:100%;margin-bottom:7px}
table,tbody,tr,th{display:block}
thead{position:absolute;clip-path:inset(50%);height:1px;overflow:hidden}
tr{padding:10px;border-bottom:1px solid var(--line)}
th,td{border:0;padding:2px 0}
td{display:flex;justify-content:space-between;gap:5px}
td::before{content:attr(data-label);color:var(--muted);font-size:12px;font-weight:450}
th{font-size:15px;padding-bottom:4px}
}
@media(max-width:490px){
.switch h2{flex-basis:100%;margin-bottom:6px}
.legend{justify-content:space-between;gap:5px;font-size:12px;margin-bottom:21px}
.legend span{display:block}
.legend span::before{display:inline-block;width:13px;vertical-align:middle;margin-right:4px}
.legend b{display:block;min-width:0}
.plot{height:190px;margin-left:53px}
.ticks span:nth-child(even){display:none}
.axis span{font-size:11px;text-indent:-52px}
label{font-size:12px;padding:6px 8px}
.summary strong{font-size:23px}
}
"""
