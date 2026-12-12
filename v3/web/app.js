"use strict";
const $ = (id) => document.getElementById(id);
const rankers = { momentum: "Momentum", ensemble: "Model return" };
const horizons = {
  0: "Overnight",
  1: "Intraday",
  5: "5 sessions",
  10: "10 sessions",
  20: "20 sessions",
};
const policies = {
  daily: "Daily top 3",
  selective: "Selective · 52%",
  rare: "Rare · 58%",
};
const pct = (x) => (x == null ? "—" : (x * 100).toFixed(2) + "%");
const usd = (x) =>
  x.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
const sign = (x) => (x < 0 ? "neg" : x > 0 ? "pos" : "neutral");
const escapeText = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const stat = (name, text, sub, cls = "neutral") =>
  `<div class="stat">${name}<strong class="${cls}">${text}</strong><b>${sub}</b></div>`;
const table = (titles, rows) =>
  `<div class="table"><table><thead><tr>${titles.map((t) => "<th>" + t + "</th>").join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const row = (values, current = false) =>
  `<tr class="${current ? "current" : ""}">${values.map((v) => "<td>" + v + "</td>").join("")}</tr>`;
let data,
  range = 0,
  current,
  scale;
function chart() {
  const el = $("chart");
  if (!el) return;
  const points = current.curve.slice(-range),
    w = el.clientWidth,
    h = el.clientHeight;
  const values = points.flatMap((p) => [p.value, p.spy]);
  const hi = Math.max(...values) * 1.01,
    lo = Math.min(...values) * 0.99;
  const x = (i) => (i * (w - 72)) / (points.length - 1),
    y = (v) => 12 + ((hi - v) / (hi - lo)) * (h - 46);
  const line = (k) =>
    points
      .map(
        (p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p[k]).toFixed(1),
      )
      .join("");
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const v = lo + (hi - lo) * t;
      return `<path d="M0 ${y(v)}H${w - 72}" stroke="#26313c"/><text x="${w - 65}" y="${y(v) + 4}">${usd(v * scale)}</text>`;
    })
    .join("");
  el.innerHTML = `<svg width="100%" height="100%" fill="#9cadbf" font-size="11"><defs><linearGradient id="fill" x2="0" y2="1"><stop stop-color="#63e5ba" stop-opacity=".2"/><stop offset="1" stop-color="#63e5ba" stop-opacity="0"/></linearGradient></defs>${grid}
  <path d="${line("value")} L${w - 72} ${h - 34} H0Z" fill="url(#fill)"/>
  <path d="${line("spy")}" stroke="#99b6ff" fill="none" stroke-width="1.6"/>
  <path d="${line("value")}" stroke="#63e5ba" fill="none" stroke-width="2"/>
  <text y="${h - 5}">${points[0].date}</text><text x="${w - 72}" text-anchor="end" y="${h - 5}">${points.at(-1).date}</text>
  <path id="cursor" stroke="#8898aa" stroke-dasharray="3 4"/></svg><div hidden id="tip"></div>`;
  el.onpointermove = (e) => {
    const i = Math.min(
      points.length - 1,
      Math.max(
        0,
        Math.round((e.clientX - el.getBoundingClientRect().left) / x(1)),
      ),
    );
    const p = points[i],
      tip = $("tip");
    tip.hidden = false;
    tip.innerHTML = `${p.date}<br>Portfolio · ${usd(scale * p.value)}<br>SPY · ${usd(scale * p.spy)}`;
    tip.style.left =
      Math.max(0, Math.min(w - tip.offsetWidth, x(i) + 10)) + "px";
    $("cursor").setAttribute("d", `M${x(i)} 0V${h - 34}`);
  };
  el.onpointerleave = () => {
    $("tip").hidden = true;
    $("cursor").removeAttribute("d");
  };
}
function ranking() {
  const q = $("search").value.toLowerCase().trim();
  const rows = current.rankings
    .map((r, i) => ({ ...r, i }))
    .filter((r) => (r.ticker + " " + r.sector).toLowerCase().includes(q));
  $("stocks").innerHTML =
    table(
      [
        "Symbol",
        "Sector",
        "Rank score",
        "Net estimate",
        "Win estimate",
        "Trend",
        "Reversal",
        "Regime",
        "Slot weight",
      ],
      rows.map((r) =>
        row(
          [
            `<span class="rank">${r.i + 1}</span><b>${escapeText(r.ticker)}</b>`,
            escapeText(r.sector),
            r.priority.toFixed(3),
            pct(r.score),
            pct(r.probability),
            pct(r.trend),
            pct(r.reversal),
            pct(r.regime),
            r.picked ? pct(r.weight) : "—",
          ],
          r.picked,
        ),
      ),
    ) + (!rows.length ? '<p class="pad">No matching symbols.</p>' : "");
}
function render() {
  current = data.runs.find(
    (r) =>
      r.id ===
      `${$("ranker").value}-${$("horizon").value}-${$("policy").value}`,
  );
  scale = Number($("capital").value) / 10000;
  const r = current,
    m = r.metrics,
    v = r.validation,
    selected = data.selected === r.id;
  const page = location.hash.slice(1) || "overview";
  document
    .querySelectorAll("nav a")
    .forEach((a) => a.toggleAttribute("aria-current", a.hash === "#" + page));
  $("title").textContent =
    {
      rankings: "Stock rankings",
      trades: "Trade ledger",
      guide: "Research method",
    }[page] || "Portfolio overview";
  $("kicker").textContent =
    `US EQUITIES  /  ${data.universe} STOCKS  /  ${selected ? "VALIDATION PICK" : "RESEARCH COMPARISON"}`;
  const stress =
    selected && data.costs
      ? `<section class="card"><div class="head"><h2>Trading cost sensitivity</h2><p class="caption">Same signals and starting capital. The matched SPY simulation uses the same cash allocations and holding periods.</p></div>${table(
          [
            "Fee per side",
            "Strategy",
            "Matched SPY",
            "Full SPY",
            "Win rate",
            "Drawdown",
          ],
          data.costs.map((t) =>
            row(
              [
                t.bps + " bps",
                pct(t.total_return),
                pct(t.same_weights_spy),
                pct(t.spy_return),
                pct(t.win_rate),
                pct(t.drawdown),
              ],
              t.bps === data.bps,
            ),
          ),
        )}</section>`
      : "";
  const overview = `<div class="stats card">
 ${stat("Ending value", usd(scale * r.curve.at(-1).value), "Start " + usd(10000 * scale))}
 ${stat("Net return", pct(m.total_return), "SPY " + pct(m.spy_return), sign(m.total_return))}
 ${stat("Winning trades", pct(m.win_rate), m.trades + " exits")}
 ${stat("Max drawdown", pct(m.drawdown), "Halt at 20%", sign(m.drawdown))}
 ${stat("Sharpe ratio", m.sharpe.toFixed(2), "Annualised · daily")}</div>
 <div class="grid"><section class="card pad"><div class="between"><h2>Portfolio vs SPY</h2><div class="segment">${[
   [63, "3M"],
   [252, "1Y"],
   [0, "All"],
 ]
   .map(
     ([n, l]) =>
       `<button data-days="${n}" aria-pressed="${range === n}">${l}</button>`,
   )
   .join("")}</div></div>
 <div class="legend"><span><i></i>Paper portfolio</span><span><i class="spy"></i>Buy &amp; hold</span></div><div id="chart"></div></section>
 <section class="card pad"><div class="between"><h2>Risk &amp; validation</h2><span class="pill ${m.halted ? "alert" : "pos"}">${m.halted ? "Halted" : "Simulated"}</span></div>
 <dl>${[
   ["Validation return", pct(v.total_return)],
   ["Validation Sharpe", v.sharpe.toFixed(2)],
   ["Test profit factor", m.profit_factor?.toFixed(2) ?? "—"],
   ["One-way cost", data.bps + " bps"],
   ["Drawdown used", pct(-m.drawdown)],
 ]
   .map(([k, t]) => `<div class="between"><dt>${k}</dt><dd>${t}</dd></div>`)
   .join("")}</dl>
 <div class="meter"><span style="width:${Math.min(100, -500 * m.drawdown)}%"></span></div><p class="hint">${m.halted ? "New entries stopped on " + m.halt_date + "." : "No new entries after a 20% loss from peak."} Existing positions keep their scheduled exits.</p></section></div>
 <section class="card"><div class="between head"><div><h2>Strategy comparisons</h2><p class="caption">Testing from ${data.start} · All returns include costs</p></div><a class="link" href="metrics.csv" download="metrics.csv">Export CSV ↓</a></div>
 ${table(
   [
     "Ranking",
     "Period",
     "Rule",
     "Validation Sharpe",
     "Test return",
     "vs SPY (pp)",
     "Drawdown",
     "Win rate",
     "Trades",
   ],
   [...data.runs]
     .sort((a, b) => b.validation.sharpe - a.validation.sharpe)
     .map((t) =>
       row(
         [
           `<button class="inline" data-id="${t.id}">${rankers[t.ranker]} ${t.id === data.selected ? "★" : ""}</button>`,
           horizons[t.horizon],
           policies[t.policy],
           t.validation.sharpe.toFixed(2),
           `<b class="${sign(t.metrics.total_return)}">${pct(t.metrics.total_return)}</b>`,
           ((t.metrics.total_return - t.metrics.spy_return) * 100).toFixed(2),
           pct(t.metrics.drawdown),
           pct(t.metrics.win_rate),
           t.metrics.trades,
         ],
         t === r,
       ),
     ),
 )}
 <p class="note">${data.selected ? "★ Selected on 2022–24 validation." : "No strategy passed validation."} Current index members introduce survivorship bias. Results are retrospective.</p></section>${stress}`;
  const rankings = `<section class="card"><div class="head between"><div><h2>Signal breakdown</h2><p class="caption">${r.rankings.length} eligible · Ranked by ${r.ranker === "momentum" ? "12–1 month momentum per unit of volatility" : "estimated net return per unit of volatility"}</p></div><input id="search" placeholder="Find symbol or sector" aria-label="Find symbol or sector"></div><div id="stocks"></div><p class="note">Green rows show theoretical selections before the drawdown stop. Weights apply to one cash sleeve. Model estimates are uncalibrated and can be wrong.</p></section>`;
  const trades = `<section class="card"><div class="head"><h2>Closed paper trades · ${m.trades}</h2><p class="caption">Historical simulation · Latest exit first</p></div>${table(
    ["Ticker", "Signal", "Entry", "Exit", "Allocated", "Net P&amp;L", "Return"],
    r.trades
      .slice()
      .reverse()
      .map((t) =>
        row([
          escapeText(t.ticker),
          t.signal_date,
          t.entry_date,
          t.exit_date,
          usd(t.cost * scale),
          usd(t.pnl * scale),
          pct(t.net_return),
        ]),
      ),
  )}${m.trades ? "" : '<p class="pad">No trades qualified for this rule.</p>'}</section>`;
  const guide = `<div class="guide">${[
    [
      "Daily refits",
      "Three ridge models estimate net returns and the chance of a positive trade. Trend measures momentum, reversal measures short-term shocks, and regime measures responses to market conditions. They have equal votes and learn from up to 756 sessions of completed outcomes.",
    ],
    [
      "Selection",
      "Rank by model return or by price strength from 252 to 21 sessions ago, scaled by volatility. Daily picks up to three stocks. Selective and rare require positive estimated returns and win estimates of at least 52% and 58%. The validation pick has the highest Sharpe among profitable 2022–24 strategies with at least 100 exits and no halt.",
    ],
    [
      "Timing",
      "After-close signals enter at the next open and exit at the specified session’s close. Intraday exits that same day. Overnight enters at the next close and exits at the following open. SPY uses the next open through the last close.",
    ],
    [
      "Sizing",
      "Long only. Capital rotates across holding-period sleeves, with three slots each. Higher volatility reduces size. When SPY is below its 200-day average, new exposure falls by 75%. Cash earns zero. Fractional quantities scale proportionally.",
    ],
    [
      "Limits",
      "The universe uses surviving US index constituents and excludes pre-admission observations from trading. Membership bias, revised prices, costs, taxes, liquidity and overlapping trades limit generalisation. This is a simulation, with no connection to a broker.",
    ],
    [
      "Forward observations",
      data.forward
        ? `Selected strategy · ${data.forward.recordings} recorded dates, ${data.forward.completed} completed paper trades, ${data.forward.pending} pending signals. These are separate from the historical simulation.`
        : "No forward observations in this snapshot.",
    ],
  ]
    .map(
      ([a, b]) =>
        `<section class="card pad"><h2>${a}</h2><p>${b}</p></section>`,
    )
    .join("")}</div>`;
  $("report").innerHTML = { rankings, trades, guide }[page] || overview;
  if ($("search")) {
    $("search").oninput = ranking;
    ranking();
  }
  chart();
}
function choose(id) {
  const [k, h, p] = id.split("-");
  $("ranker").value = k;
  $("horizon").value = h;
  $("policy").value = p;
  render();
}
document.addEventListener("click", (e) => {
  const d = e.target.dataset;
  if (d.id) {
    choose(d.id);
    window.scrollTo(0, 0);
  }
  if (d.days) {
    range = Number(d.days);
    render();
  }
});
fetch("data.json")
  .then((r) => r.json())
  .then((j) => {
    data = j;
    $("asof").textContent = data.asof;
    for (const [key, map] of Object.entries({
      ranker: rankers,
      horizon: horizons,
      policy: policies,
      capital: {
        1000: "$1,000",
        5000: "$5,000",
        10000: "$10,000",
        100000: "$100,000",
      },
    })) {
      $(key).innerHTML = Object.entries(map)
        .map(([id, n]) => `<option value="${id}">${n}</option>`)
        .join("");
      $(key).onchange = render;
    }
    $("capital").value = 10000;
    $("terminal").hidden = false;
    choose(data.selected || "ensemble-5-daily");
    $("loading").hidden = true;
    window.onhashchange = render;
    window.onresize = chart;
  })
  .catch((e) => {
    $("loading").textContent =
      "Could not open the research snapshot. Serve the results folder over HTTP.";
    console.error(e);
  });
