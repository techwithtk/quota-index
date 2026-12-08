// Renders /api/index as one dot-and-line chart per tool (plans are series, weeks are x).
// Every number on the page comes from the API. Lines join only weeks that are 7 days
// apart; a missing week is a gap, never an interpolated value.

const PLAN_ORDER = {
  "claude-code": ["pro", "max_5x", "max_20x", "ultra", "team", "enterprise", "other"],
  codex: ["plus", "pro", "business", "free", "go", "enterprise", "edu", "other"],
};
const TOOL_NAME = { "claude-code": "Claude Code", codex: "Codex" };
const PLAN_NAME = {
  pro: "Pro", max_5x: "Max 5x", max_20x: "Max 20x", ultra: "Ultra", team: "Team", enterprise: "Enterprise",
  other: "Other", plus: "Plus", business: "Business", free: "Free", go: "Go", edu: "Edu",
};
const METRIC_NAME = { all: "all tokens", no_cache_read: "tokens without cache reads", output: "output tokens" };
const WINDOW_NAME = { weekly: "weekly limit", "5h": "5-hour limit" };
const DAY = 86400e3;

const state = { window: "weekly", metric: "all", data: {}, points: [] };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const wk = (s) => Date.parse(s + "T00:00:00Z");
const weekLabel = (s, year = false) =>
  new Date(wk(s)).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year && { year: "numeric" }), timeZone: "UTC" });
const full = (n) => Math.round(n).toLocaleString("en-US");

function fmt(n) {
  const units = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [v, u] of units) {
    if (Math.abs(n) >= v) {
      const x = n / v;
      const str = x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);
      return (str.includes(".") ? str.replace(/0+$/, "").replace(/\.$/, "") : str) + u;
    }
  }
  return String(Math.round(n));
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

// Color follows the plan (entity), never its rank on screen.
const slotFor = (tool, plan) => {
  const i = (PLAN_ORDER[tool] || []).indexOf(plan);
  return Math.min(8, (i < 0 ? 7 : i) + 1);
};
const colorFor = (tool, plan) => `var(--series-${slotFor(tool, plan)})`;

async function load(win) {
  if (!state.data[win]) {
    const r = await fetch(`/api/index?window=${encodeURIComponent(win)}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    state.data[win] = await r.json();
  }
  return state.data[win];
}

function chartSvg(tool, series, width) {
  const narrow = width < 560;
  const H = narrow ? 290 : 340;
  const m = { top: 22, right: narrow ? 14 : 84, bottom: 40, left: 56 };
  const pw = width - m.left - m.right, ph = H - m.top - m.bottom;
  const metric = state.metric;
  const weeks = [...new Set(series.flatMap((s) => s.points.map((p) => p.week)))].sort();
  let x0 = wk(weeks[0]), x1 = wk(weeks[weeks.length - 1]);
  const pad = Math.max(3.5 * DAY, (x1 - x0) * 0.05);
  x0 -= pad; x1 += pad;
  const vmax = Math.max(...series.flatMap((s) => s.points.map((p) => p[metric].p75 ?? p[metric].median)));
  const step = niceStep((vmax * 1.12) / 4 || 1);
  const top = Math.ceil((vmax * 1.12) / step) * step || step;
  const X = (w) => m.left + ((wk(w) - x0) / (x1 - x0)) * pw;
  const Y = (v) => m.top + ph - (v / top) * ph;

  let g = "";
  for (let v = 0; v <= top + 1e-9; v += step) {
    g += `<line x1="${m.left}" x2="${m.left + pw}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(${v === 0 ? "--axis" : "--grid"})" stroke-width="1"/>`;
    g += `<text x="${m.left - 8}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--text-tertiary)">${fmt(v)}</text>`;
  }
  const maxTicks = Math.max(2, Math.floor(pw / 64));
  const every = Math.ceil(weeks.length / maxTicks);
  weeks.forEach((w, i) => {
    if (i % every && i !== weeks.length - 1) return;
    g += `<line x1="${X(w)}" x2="${X(w)}" y1="${m.top + ph}" y2="${m.top + ph + 5}" stroke="var(--axis)"/>`;
    g += `<text x="${X(w)}" y="${m.top + ph + 20}" text-anchor="middle" font-size="12" fill="var(--text-tertiary)">${esc(weekLabel(w))}</text>`;
  });
  g += `<text x="${m.left + pw}" y="${H - 4}" text-anchor="end" font-size="12" fill="var(--text-tertiary)">week the window started (UTC)</text>`;

  let marks = "", labels = "", hits = "";
  const labelSeries = series.length <= 4 && !narrow;
  for (const s of series) {
    const c = colorFor(tool, s.plan);
    const pts = [...s.points].sort((a, b) => a.week.localeCompare(b.week));
    for (let i = 1; i < pts.length; i++) {
      if (wk(pts[i].week) - wk(pts[i - 1].week) === 7 * DAY) {
        marks += `<line x1="${X(pts[i - 1].week)}" y1="${Y(pts[i - 1][metric].median)}" x2="${X(pts[i].week)}" y2="${Y(pts[i][metric].median)}" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`;
      }
    }
    for (const p of pts) {
      const v = p[metric];
      const cx = X(p.week), cy = Y(v.median);
      if (v.p25 != null) {
        marks += `<line x1="${cx}" x2="${cx}" y1="${Y(v.p25)}" y2="${Y(v.p75)}" stroke="${c}" stroke-width="2" stroke-opacity=".45" stroke-linecap="round"/>`;
      }
      marks += `<circle cx="${cx}" cy="${cy}" r="5.5" fill="${c}" stroke="var(--surface-1)" stroke-width="2"/>`;
      labels += `<text x="${cx}" y="${cy + 21}" text-anchor="middle" font-size="12" fill="var(--text-secondary)">n=${p.n}</text>`;
      const idx = state.points.push({ tool, plan: s.plan, p }) - 1;
      const aria = `${TOOL_NAME[tool]} ${PLAN_NAME[s.plan] || s.plan}, week of ${weekLabel(p.week, true)}: median ${full(v.median)} ${METRIC_NAME[metric]} per 1%, n=${p.n}`;
      hits += `<circle class="hit" data-i="${idx}" cx="${cx}" cy="${cy}" r="16" fill="transparent" tabindex="0" role="img" aria-label="${esc(aria)}"/>`;
    }
    if (labelSeries) {
      const last = pts[pts.length - 1];
      labels += `<text x="${X(last.week) + 11}" y="${Y(last[metric].median) + 4}" font-size="12" font-weight="600" fill="var(--text-primary)">${esc(PLAN_NAME[s.plan] || s.plan)}</text>`;
    }
  }
  return `<svg viewBox="0 0 ${width} ${H}" width="${width}" height="${H}" aria-hidden="false">${g}${marks}${labels}${hits}</svg>`;
}

function tooltipHtml({ tool, plan, p }) {
  const v = p[state.metric];
  const res = p.pct_resolution === 1 ? "1%" : "0.1%";
  const pct = p.pct_used.min === p.pct_used.max ? `${p.pct_used.min}%` : `${p.pct_used.min}% to ${p.pct_used.max}%`;
  const models = p.models.map((x) => `${esc(x.model)} ${Math.round(x.share * 100)}%`).join(", ");
  return `<b>${esc(TOOL_NAME[tool])} · ${esc(PLAN_NAME[plan] || plan)}</b><br>`
    + `<span class="muted">Window started the week of ${esc(weekLabel(p.week, true))}</span><br>`
    + `<b>${full(v.median)}</b> ${METRIC_NAME[state.metric]} per 1% (median)<br>`
    + (v.p25 != null ? `25th to 75th percentile: ${full(v.p25)} to ${full(v.p75)}<br>` : "")
    + `n = ${p.n} contributor${p.n === 1 ? "" : "s"}; ${p.n_no_other_use} reported no other use<br>`
    + `Limit used at the reading: ${pct} (meter step ${res})<br>`
    + `<span class="muted">Models: ${models}</span>`;
}

function showTip(el, evt) {
  const tip = $("tooltip");
  tip.innerHTML = tooltipHtml(state.points[Number(el.dataset.i)]);
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  const px = evt?.clientX ?? r.left + r.width / 2, py = evt?.clientY ?? r.top + r.height / 2;
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = px + 14, topPos = py + 14;
  if (left + tw > innerWidth - 8) left = px - tw - 14;
  if (topPos + th > innerHeight - 8) topPos = py - th - 14;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, topPos)}px`;
}
const hideTip = () => { $("tooltip").hidden = true; };

function renderTable(data) {
  const metric = state.metric;
  $("table").tHead.innerHTML = `<tr><th>Tool</th><th>Plan</th><th>Week started</th><th class="num">n</th>`
    + `<th class="num">No other use</th><th class="num">Median ${esc(METRIC_NAME[metric])} per 1%</th>`
    + `<th class="num">25th to 75th</th><th class="num">% used</th><th>Top model</th></tr>`;
  const rows = [];
  for (const s of data.series) for (const p of s.points) rows.push({ s, p });
  rows.sort((a, b) => a.s.tool.localeCompare(b.s.tool) || a.s.plan.localeCompare(b.s.plan) || b.p.week.localeCompare(a.p.week));
  $("table").tBodies[0].innerHTML = rows.length
    ? rows.map(({ s, p }) => {
      const v = p[metric];
      const pct = p.pct_used.min === p.pct_used.max ? `${p.pct_used.min}` : `${p.pct_used.min} to ${p.pct_used.max}`;
      return `<tr><td>${esc(TOOL_NAME[s.tool] || s.tool)}</td><td>${esc(PLAN_NAME[s.plan] || s.plan)}</td>`
        + `<td>${esc(weekLabel(p.week, true))}</td><td class="num">${p.n}</td><td class="num">${p.n_no_other_use}</td>`
        + `<td class="num">${full(v.median)}</td><td class="num">${v.p25 != null ? `${fmt(v.p25)} to ${fmt(v.p75)}` : "needs n≥5"}</td>`
        + `<td class="num">${pct}</td><td>${esc(p.models[0]?.model || "")}</td></tr>`;
    }).join("")
    : `<tr><td colspan="9">No data points yet.</td></tr>`;
}

async function render() {
  let data;
  try {
    data = await load(state.window);
  } catch (e) {
    $("status").textContent = `Could not load the data (${e.message}).`;
    return;
  }
  state.points = [];
  const updated = new Date(data.generated_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  $("status").textContent = `${data.contributors} contributor${data.contributors === 1 ? "" : "s"} so far · ${WINDOW_NAME[state.window]} · data as of ${updated}`;
  const panels = $("panels");
  panels.innerHTML = "";
  const tools = ["claude-code", "codex"].filter((t) => data.series.some((s) => s.tool === t));
  if (!tools.length) {
    panels.innerHTML = `<div class="empty">No data points for the ${esc(WINDOW_NAME[state.window])} yet.</div>`;
  }
  for (const tool of tools) {
    const series = data.series.filter((s) => s.tool === tool)
      .sort((a, b) => PLAN_ORDER[tool].indexOf(a.plan) - PLAN_ORDER[tool].indexOf(b.plan));
    const el = document.createElement("article");
    el.className = "panel";
    el.innerHTML = `<div class="panel-head"><div><h2>${esc(TOOL_NAME[tool])}</h2>`
      + `<p class="unit">Median ${esc(METRIC_NAME[state.metric])} per 1% of the ${esc(WINDOW_NAME[state.window])}</p></div>`
      + `<ul class="legend">${series.map((s) => `<li><i class="sw s${slotFor(tool, s.plan)}"></i>${esc(PLAN_NAME[s.plan] || s.plan)}</li>`).join("")}</ul></div>`;
    panels.appendChild(el);
    const width = Math.max(300, el.clientWidth - 40);
    el.insertAdjacentHTML("beforeend", chartSvg(tool, series, width));
  }
  panels.querySelectorAll(".hit").forEach((h) => {
    h.addEventListener("mousemove", (e) => showTip(h, e));
    h.addEventListener("mouseleave", hideTip);
    h.addEventListener("focus", () => showTip(h));
    h.addEventListener("blur", hideTip);
  });
  renderTable(data);
}

document.querySelectorAll(".seg").forEach((seg) => {
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    state[seg.dataset.control] = b.dataset.value;
    hideTip();
    render();
  });
});
let resizeTimer;
addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); });
render();
