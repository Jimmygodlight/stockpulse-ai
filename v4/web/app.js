"use strict";
const $ = (id) => document.getElementById(id);
const text = (s) =>
  String(s ?? "—")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const pct = (x, n = 2) =>
  Number.isFinite(x) ? (100 * x).toFixed(n) + "%" : "—";
const num = (x) => (Number.isFinite(x) ? x.toLocaleString("en-US") : "—");
const tone = (x) => (x > 0 ? "positive" : x < 0 ? "negative" : "");
const delta = (x) =>
  Number.isFinite(x) ? (x > 0 ? "+" : "") + (100 * x).toFixed(2) + " pp" : "—";
const table = (heads, rows) =>
  `<div class="table"><table><thead><tr>${heads.map((t) => "<th>" + t + "</th>").join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const row = (values, selected = false) =>
  `<tr class="${selected ? "selected" : ""}">${values.map((v) => "<td>" + v + "</td>").join("")}</tr>`;
let data,
  chosen,
  m,
  series,
  mode = "return",
  range = 0;
function interval(key) {
  const [a, b] = data.intervals?.[key] ?? [];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "Insufficient data";
  return key === "excess_return"
    ? [a, b].map(delta).join(" to ")
    : [a, b].map((v) => pct(v, 1)).join(" to ");
}
function buildCurve(curve) {
  const first = curve[0];
  let v = first.value,
    b = first.spy;
  return curve.map((p) => {
    v = Math.max(v, p.value);
    b = Math.max(b, p.spy);
    return {
      date: p.date,
      return: [p.value / first.value - 1, p.spy / first.spy - 1],
      drawdown: [p.value / v - 1, p.spy / b - 1],
    };
  });
}
function chart() {
  const el = $("chart");
  if (!el || !series.length) return;
  const p = series.slice(-range),
    w = el.clientWidth,
    h = el.clientHeight;
  const values = p.flatMap((d) => d[mode]);
  const hi = Math.max(0, ...values) + 0.005,
    lo = Math.min(0, ...values) - 0.005;
  const x = (i) => (i * (w - 54)) / Math.max(1, p.length - 1),
    y = (n) => 12 + ((hi - n) / (hi - lo)) * (h - 44);
  const line = (k) =>
    p
      .map(
        (d, i) =>
          (i ? "L" : "M") + x(i).toFixed(1) + " " + y(d[mode][k]).toFixed(1),
      )
      .join("");
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const n = lo + (hi - lo) * t;
      return `<path d="M0 ${y(n)}H${w - 51}" stroke="#243444"/><text x="${w - 45}" y="${y(n) + 4}">${pct(n, 1)}</text>`;
    })
    .join("");
  const ticks = (w < 460 ? [0, 1] : [0, 0.25, 0.5, 0.75, 1])
    .map((t) => {
      const i = Math.round(t * (p.length - 1));
      return `<text x="${x(i)}" y="${h - 5}" text-anchor="${t === 0 ? "start" : t === 1 ? "end" : "middle"}">${text(p[i].date.slice(0, 7))}</text>`;
    })
    .join("");
  el.innerHTML = `<svg width="100%" height="100%" fill="#a7b6cb" font-size="11"><defs><linearGradient id="aqua" x2="0" y2="1"><stop stop-color="#63e5ce" stop-opacity=".24"/><stop offset="1" stop-color="#63e5ce" stop-opacity="0"/></linearGradient></defs>${grid}${ticks}
    <path d="M0 ${y(0)}H${w - 54}" stroke="#4f5e73" stroke-dasharray="3 5"/>
    <path d="${line(0)} L${w - 54} ${h - 32} H0Z" fill="url(#aqua)"/>
    <path d="${line(1)}" fill="none" stroke="#96afff" stroke-width="1.7"/>
    <path d="${line(0)}" fill="none" stroke="#63e5ce" stroke-width="2"/>
    <path id="cursor" stroke="#98a5ba" stroke-dasharray="3 3"/>
    </svg><div hidden id="tip"></div>`;
  $("legend").innerHTML =
    `<span><i></i>V4 <b>${pct(p.at(-1)[mode][0])}</b></span><span><i class="spy"></i>SPY <b>${pct(p.at(-1)[mode][1])}</b></span>`;
  function point(i) {
    const item = p[i],
      tip = $("tip");
    tip.hidden = false;
    tip.innerHTML = `<b>${text(item.date)}</b><br>V4 · ${pct(item[mode][0])}<br>SPY · ${pct(item[mode][1])}`;
    tip.style.left =
      Math.max(0, Math.min(w - tip.offsetWidth, x(i) + 8)) + "px";
    $("cursor").setAttribute("d", `M${x(i)} 0V${h - 32}`);
  }
  const hide = () => {
    $("tip").hidden = true;
    $("cursor").removeAttribute("d");
  };
  let i = p.length - 1;
  el.onpointermove = (e) => {
    i = Math.max(
      0,
      Math.min(
        p.length - 1,
        Math.round((e.clientX - el.getBoundingClientRect().left) / x(1)),
      ),
    );
    point(i);
  };
  el.onpointerleave = hide;
  el.onfocus = () => point(i);
  el.onblur = hide;
  el.onkeydown = (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      i = Math.max(
        0,
        Math.min(p.length - 1, i + (e.key === "ArrowLeft" ? -1 : 1)),
      );
      point(i);
    }
    if (e.key === "Escape") hide();
  };
}
const card = (title, value, ok, detail, sub) =>
  `<section class="card metric"><div class="between"><h3>${title}</h3><span class="chip ${ok === null ? "" : ok ? "passed" : "missed"}">${ok === null ? "Limited data" : ok ? "Met" : "Below target"}</span></div><strong>${value}</strong><div class="muted">${sub}</div><div class="detail">${detail}</div></section>`;
function goals() {
  const ex = m.exceptional_count || 0;
  const spread = m.total_return - m.spy_return;
  return `<div class="cards">
  ${card("Trade win rate", pct(m.win_rate), m.trades ? m.win_rate >= 0.58 : null, num(m.trades) + " closed trades", "Goal 58% · stretch 65%")}
  ${card("High confidence", pct(m.exceptional_rate), ex >= 50 && data.intervals.exceptional_rate[0] != null ? m.exceptional_rate >= 0.7 : null, num(ex) + " trades · " + num(m.exceptional_dates) + " dates", "Goal 70% profitable")}
  ${card("Net return", pct(m.total_return), spread > 0, `<span class="${tone(spread)}">${delta(spread)}</span> vs SPY`, "Beat SPY · " + pct(m.spy_return))}
  ${card("Max drawdown", pct(m.drawdown), m.drawdown > -0.2, m.halted ? "New orders halted" : "No drawdown halt", "Stay below 20% loss")}
  </div>`;
}
function coverage() {
  const bars = [
    ["All trades", m.win_rate, 0.58, "all"],
    ["High confidence", m.exceptional_rate, 0.7, ""],
  ];
  return `<section class="card pad"><h2>Confidence check</h2><p class="sub">Win rates · white marks show targets</p>
    <div class="bars">${bars.map(([label, rate, goal, css]) => `<div class="pair"><span>${label}</span><b>${pct(rate, 1)}</b></div><div class="barline"><span class="${css}" style="width:${(rate || 0) * 100}%"></span><i style="left:${goal * 100}%"></i></div>`).join("")}</div>
    <div class="key"><div><strong>${pct(m.trades ? m.exceptional_count / m.trades : null, 1)}</strong><span class="muted">Trade coverage</span></div><div><strong>${pct(data.threshold, 1)}</strong><span class="muted">Score cutoff</span></div></div>
    <p class="detail">Validation win rate for this group was ${pct(chosen.validation.exceptional_rate)}. ${m.exceptional_count ? "Test signals span " + text(m.exceptional_start) + " to " + text(m.exceptional_end) + "." : "No test trades cleared the cutoff."} Overlapping trades can share one market move.</p></section>`;
}
const segment = (name, buttons, active) =>
  `<div class="switch">${buttons.map(([value, label]) => `<button type="button" data-${name}="${value}" aria-pressed="${active === value}">${label}</button>`).join("")}</div>`;
function exposure() {
  const fixed = data.sensitivities.find(
    (x) => x.spy_residual && !x.final_close,
  );
  const rows = [
    { ...m, stock_wins: m.win_rate, spy_residual: false, final_close: false },
    ...data.sensitivities,
  ];
  return `<section class="card"><div class="head"><h2>What changed when spare cash went into SPY?</h2>
  <p class="sub">Exploratory comparison added after viewing the primary test. SPY fills unused capacity in each active daily allocation.</p></div>
  ${table(
    [
      "Allocation",
      "Exit policy",
      "Net return",
      "All wins",
      "Stock wins",
      "Drawdown",
      "Trades",
    ],
    rows.map((r) =>
      row(
        [
          r.spy_residual ? "Stocks + SPY" : "Stocks + cash",
          r.final_close
            ? "Sell remaining on final day"
            : "Full holding periods",
          pct(r.total_return),
          pct(r.win_rate),
          pct(r.stock_wins),
          pct(r.drawdown),
          num(r.trades),
        ],
        !r.spy_residual && !r.final_close,
      ),
    ),
  )}
  <div class="foot">The full-period SPY variant includes ${fixed.spy_wins} profitable SPY trades out of ${fixed.spy_count}. Counting these changes the win rate. The underlying stock picks stay the same. Closing unfinished trades on the final day tests the effect of the end date.</div></section>`;
}
function overview() {
  const v = chosen.validation;
  const comparisons = [...data.runs]
    .sort((a, b) => Number(b.id === chosen.id) - Number(a.id === chosen.id))
    .map((r) =>
      row(
        [
          `<b>${text(r.model)}</b> ${r.id === chosen.id ? ' <span class="chip passed">Selected</span>' : ""}`,
          text(r.horizon),
          pct(r.validation.total_return),
          pct(r.validation.win_rate),
          pct(r.metrics.total_return),
          pct(r.metrics.win_rate),
          pct(r.metrics.exceptional_rate),
          pct(r.metrics.drawdown),
          num(r.metrics.trades),
        ],
        chosen.id === r.id,
      ),
    );
  return `${goals()}<div class="grid"><section class="card pad">
    <div class="between"><h2>Performance</h2><div class="actions">
    ${segment(
      "mode",
      [
        ["return", "Return"],
        ["drawdown", "Drawdown"],
      ],
      mode,
    )}
    ${segment(
      "range",
      [
        [63, "3M"],
        [252, "1Y"],
        [0, "All"],
      ],
      range,
    )}
    </div></div><div class="legend" id="legend"></div>
    <div id="chart" tabindex="0" aria-label="Strategy and SPY performance. Use arrow keys to inspect dates."></div>
    <div class="sub">Zoom keeps the full test period as the starting point. Costs are ${text(data.bps)} bps per side.</div>
  </section>${coverage()}</div>
  ${exposure()}<section class="card"><div class="between head"><div><h2>Strategy comparison</h2><p class="sub">Selected by validation score in 2022–24. The later period was previously explored during development.</p></div><a class="link" href="metrics.csv" download="metrics.csv">Export CSV ↓</a></div>
   ${table(["Model", "Sessions", "Validation return", "Validation wins", "Test return", "Test wins", "High confidence", "Drawdown", "Trades"], comparisons)}
   <div class="foot">V3 reference · 3.34% total return and 53.03% profitable trades. The selected V4 strategy had a test Sharpe ratio of ${m.sharpe?.toFixed(2) ?? "—"} and profit factor of ${m.profit_factor?.toFixed(2) ?? "—"}.</div>
  </section>
  <div class="guide"><section class="card"><div class="head"><h2>Uncertainty</h2><p class="sub">Approximate 95% intervals from blocks of trading dates</p></div>
    ${table(["Measure", "Estimate", "Interval"], [row(["Trade win rate", pct(m.win_rate), interval("win_rate")]), row(["High confidence", pct(m.exceptional_rate), interval("exceptional_rate")]), row(["Return vs SPY", delta(m.total_return - m.spy_return), interval("excess_return")])])}
    <div class="foot">Trades overlap and can move together. These intervals do not account for choosing a strategy after testing alternatives.</div></section>
  <section class="card"><div class="head"><h2>Trading costs</h2><p class="sub">Fixed selections with alternative fees per side</p></div>
    ${table(
      ["Cost", "Portfolio", "SPY", "Matched SPY"],
      data.costs.map((c) =>
        row(
          [
            c.bps + " bps",
            pct(c.total_return),
            pct(c.spy_return),
            pct(c.same_weights_spy),
          ],
          c.bps === data.bps,
        ),
      ),
    )}
    <div class="foot">Matched SPY applies the strategy’s allocation schedule to the index fund.</div>
  </section></div>`;
}
function signals() {
  return `<section class="card"><div class="head"><h2>Latest model selections</h2><p class="sub">Research observations as of ${text(data.asof)} · ${text(chosen.model)} · ${text(chosen.horizon)} sessions</p></div>
 ${
   data.latest.length
     ? table(
         [
           "Symbol",
           "Sector",
           "Rank score",
           "Win score",
           "Confidence",
           "Sleeve weight",
           "Revenue growth",
           "ROA",
           "SEC filing",
         ],
         data.latest.map((r) =>
           row(
             [
               text(r.ticker),
               text(r.sector),
               r.score?.toFixed(3) ?? "—",
               pct(r.probability),
               r.exceptional ? "High" : "Standard",
               pct(r.weight),
               pct(r.growth),
               pct(r.roa),
               text(r.filed),
             ],
             r.exceptional,
           ),
         ),
       )
     : '<p class="pad">No qualifying observations on this date.</p>'
 }
 <div class="foot">The rank score orders eligible stocks. The win score estimates the probability of positive net return and is uncalibrated. Sleeve weight is a fraction of one day’s allocated capital.</div></section>
 <section class="card pad"><h2>Reading the snapshot</h2><p class="sub">Financial data comes from published filings. Missing values are marked with a dash. Selections reflect the signal model before portfolio-level restrictions. No live trades are placed.</p></section>`;
}
function trades() {
  const q = $("search").value.toLowerCase().trim(),
    high = $("filter").value === "high";
  const list = data.trades
    .filter(
      (t) => (!high || t.exceptional) && t.ticker.toLowerCase().includes(q),
    )
    .reverse();
  $("tradeCount").textContent =
    num(list.length) + " of " + num(data.trades.length) + " closed trades";
  $("ledger").innerHTML = list.length
    ? table(
        [
          "Symbol",
          "Signal",
          "Entry",
          "Exit",
          "Win score",
          "Confidence",
          "Net return",
        ],
        list.map((t) =>
          row([
            text(t.ticker),
            text(t.signal_date),
            text(t.entry_date),
            text(t.exit_date),
            pct(t.probability),
            t.exceptional
              ? '<span class="chip passed">High</span>'
              : "Standard",
            `<b class="${tone(t.net_return)}">${pct(t.net_return)}</b>`,
          ]),
        ),
      )
    : '<p class="pad">No matching trades.</p>';
}
function method() {
  return `<div class="guide">${[
    [
      "Research universe",
      `${num(data.universe)} US stocks from the current S&P 500 list. Financial coverage spans ${num(data.issuers)} stock symbols. Using today’s members introduces survivorship bias because some past constituents are absent.`,
    ],
    [
      "Information timing",
      "The signal uses historical market data and lagged SEC publications. Financial inputs include growth, profitability and leverage. Rank and profitability estimates serve different purposes.",
    ],
    [
      "Evaluation",
      `The highest validation score in 2022–24 selected ${text(chosen.model)} with a ${text(chosen.horizon)}-session holding period. Later dates had already been examined during V3 development. Fresh forward observations are needed to assess durability.`,
    ],
    [
      "Execution",
      `After-close signals enter at the next open and exit at the close of the specified holding period. Each side costs ${text(data.bps)} basis points. Idle cash earns zero. The drawdown halt stops new entries, but open positions can still lose value.`,
    ],
    [
      "Targets",
      "A profitable trade has positive return after costs. The overall target starts at 58%, with 65% as a stretch goal. The high-confidence target requires 70% wins across at least 50 trades. Portfolio return must beat buy-and-hold SPY. Drawdown must stay strictly below 20%.",
    ],
    [
      "Confidence and uncertainty",
      "The cutoff is the 90th percentile of win scores among executed validation trades. These are uncalibrated estimates. Its percentile does not imply a probability of success. Signals on adjacent dates can share the same market moves. Scores and historical performance provide no guarantee of future returns.",
    ],
  ]
    .map(
      ([a, b]) =>
        `<section class="card pad"><h2>${a}</h2><p>${b}</p></section>`,
    )
    .join("")}</div>`;
}
function render() {
  const sections = {
    overview: "Strategy scorecard",
    signals: "Stock signals",
    trades: "Trade ledger",
    method: "Research method",
  };
  const key = location.hash.slice(1),
    page = Object.hasOwn(sections, key) ? key : "overview";
  document
    .querySelectorAll("nav a")
    .forEach((a) => a.toggleAttribute("aria-current", a.hash === "#" + page));
  $("title").textContent = sections[page];
  $("overline").textContent =
    chosen.model + "  /  " + chosen.horizon + " sessions";
  $("asof").innerHTML =
    `${text(data.start)} — ${text(data.asof)}<br><span class="muted">${num(data.universe)} US equities · SPY benchmark</span>`;
  if (page === "trades") {
    $("panel").innerHTML =
      '<section class="card"><div class="between head"><h2 id="tradeCount"></h2><div class="actions"><input id="search" type="search" placeholder="Search ticker" aria-label="Search ticker"><select aria-label="Filter confidence" id="filter"><option value="all">All trades</option><option value="high">High confidence only</option></select></div></div><div id="ledger"></div></section>';
    $("search").oninput = trades;
    $("filter").onchange = trades;
    trades();
  } else {
    $("panel").innerHTML = { overview, signals, method }[page]();
    chart();
  }
}
document.addEventListener("click", (e) => {
  const d = e.target.dataset;
  if (!d) return;
  if (d.mode || d.range) {
    if (d.mode) mode = d.mode;
    if (d.range) range = Number(d.range);
    e.target.parentElement
      .querySelectorAll("button")
      .forEach((b) => b.setAttribute("aria-pressed", b === e.target));
    chart();
  }
});
fetch("data.json")
  .then((response) => response.json())
  .then((snapshot) => {
    data = snapshot;
    chosen = data.runs.find((r) => r.id === data.selected);
    if (!chosen) throw Error("No selected run");
    m = chosen.metrics;
    series = buildCurve(data.curve);
    $("app").hidden = false;
    render();
    $("loading").hidden = true;
    window.onhashchange = render;
    window.onresize = chart;
  })
  .catch((e) => {
    $("loading").textContent =
      "Unable to load the snapshot. Open the standalone dashboard or serve the results folder over HTTP.";
    console.error(e);
  });
