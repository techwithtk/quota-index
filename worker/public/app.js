// Quota Index page. Every number on it comes from /api/index: nothing is projected,
// interpolated or filled in. Lines join only weeks that are 7 days apart.
// The rate board's flap animation cycles characters for under a second, then shows the API value.

const PLAN_ORDER = {
  "claude-code": ["pro", "max_5x", "max_20x", "ultra", "team", "enterprise", "other"],
  codex: ["plus", "pro", "business", "free", "go", "enterprise", "edu", "other"],
};
const TOOLS = ["claude-code", "codex"];
const TOOL_NAME = { "claude-code": "Claude Code", codex: "Codex" };
const PLAN_NAME = {
  pro: "Pro", max_5x: "Max 5x", max_20x: "Max 20x", ultra: "Ultra", team: "Team", enterprise: "Enterprise",
  other: "Other", plus: "Plus", business: "Business", free: "Free", go: "Go", edu: "Edu",
};
const METRIC_NAME = { all: "all tokens", no_cache_read: "tokens without cache reads", output: "output tokens" };
const METRIC_SHORT = { all: "All tokens", no_cache_read: "Without cache reads", output: "Output only" };
const WINDOW_NAME = { weekly: "weekly limit", "5h": "5-hour limit" };
const DAY = 86400e3;
const FLAP_CHARS = "0123456789.KMB";

const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const state = { window: "weekly", metric: "all", data: {}, points: [] };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const wk = (s) => Date.parse(s + "T00:00:00Z");
const weekLabel = (s, year = false) =>
  new Date(wk(s)).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year && { year: "numeric" }), timeZone: "UTC" });
const full = (n) => Math.round(n).toLocaleString("en-US");
const planName = (p) => PLAN_NAME[p] || p;

function fmt(n) {
  for (const [v, u] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]]) {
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

function load(win) {
  if (!state.data[win]) {
    state.data[win] = fetch(`/api/index?window=${encodeURIComponent(win)}`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    state.data[win].catch(() => { delete state.data[win]; });
  }
  return state.data[win];
}

const latest = (s) => [...s.points].sort((a, b) => a.week.localeCompare(b.week)).at(-1);
const rank = (tool, plan) => (PLAN_ORDER[tool] || []).indexOf(plan);
const sortedSeries = (data) =>
  [...data.series].sort((a, b) => TOOLS.indexOf(a.tool) - TOOLS.indexOf(b.tool) || rank(a.tool, a.plan) - rank(b.tool, b.plan));

/* ---------- split-flap ---------- */

function setChar(tile, ch, flip) {
  tile.textContent = ch === " " ? " " : ch;
  tile.classList.toggle("u", /[KMB]/.test(ch));
  tile.classList.toggle("blank", ch === " ");
  if (flip && tile.animate) {
    tile.animate(
      [{ transform: "rotateX(-80deg)", filter: "brightness(.5)" }, { transform: "rotateX(0)", filter: "brightness(1)" }],
      { duration: 120, easing: "cubic-bezier(.3,.7,.4,1)" },
    );
  }
}

function flapTo(el, text, delay = 0) {
  const width = Number(el.dataset.width);
  const target = text.length > width ? text.slice(-width) : text.padStart(width, " ");
  while (el.children.length < width) {
    const t = document.createElement("span");
    t.className = "tile blank";
    t.textContent = " ";
    el.appendChild(t);
  }
  const gen = (el._gen = (el._gen || 0) + 1);
  [...el.children].forEach((tile, i) => {
    const final = target[i];
    if (reduce.matches) return setChar(tile, final, false);
    if (final === " " && tile.classList.contains("blank")) return;
    const spins = 3 + Math.floor(Math.random() * 3) + Math.floor(i / 2);
    for (let k = 1; k <= spins; k++) {
      setTimeout(() => {
        if (el._gen !== gen) return;
        setChar(tile, k === spins ? final : FLAP_CHARS[Math.floor(Math.random() * FLAP_CHARS.length)], true);
      }, delay + i * 40 + k * 62);
    }
  });
}

/* ---------- rate board ---------- */

function renderBoard(data) {
  const body = $("board-rows");
  const rows = sortedSeries(data).map((s) => ({ s, p: latest(s) }));
  $("board-meta").textContent = `${WINDOW_NAME[state.window]} · ${METRIC_SHORT[state.metric]}`;
  $("board-time").textContent = `Updated ${new Date(data.generated_at).toISOString().slice(11, 16)} UTC`;
  if (!rows.length) {
    body.dataset.key = "";
    body.innerHTML = `<div class="brow empty" role="row"><div role="cell">No readings for the ${esc(WINDOW_NAME[state.window])} yet. Yours could be the first: see "Add your numbers" below.</div></div>`;
    return;
  }
  const key = rows.map((r) => `${r.s.tool}:${r.s.plan}`).join("|");
  if (body.dataset.key !== key) {
    body.dataset.key = key;
    body.innerHTML = rows.map(({ s }) => `<div class="brow" role="row">`
      + `<div class="bc tool" role="cell">${esc(TOOL_NAME[s.tool] || s.tool)}</div>`
      + `<div class="bc plan" role="cell"><i class="sw s${slotFor(s.tool, s.plan)}" aria-hidden="true"></i>${esc(planName(s.plan))}</div>`
      + `<div class="bc val" role="cell"><span class="sr"></span><span class="flaps" data-width="6" aria-hidden="true"></span><span class="tok" aria-hidden="true">tokens</span></div>`
      + `<div class="bc wk" role="cell"></div>`
      + `<div class="bc n" role="cell"><span class="sr"></span><span class="flaps" data-width="3" aria-hidden="true"></span></div>`
      + `</div>`).join("");
  }
  [...body.children].forEach((row, r) => {
    const { p } = rows[r];
    const v = p[state.metric].median;
    row.querySelector(".val .sr").textContent = `${full(v)} ${METRIC_NAME[state.metric]} per 1%`;
    flapTo(row.querySelector(".val .flaps"), fmt(v), r * 130);
    row.querySelector(".wk").textContent = weekLabel(p.week).toUpperCase();
    row.querySelector(".n .sr").textContent = `n = ${p.n}`;
    flapTo(row.querySelector(".n .flaps"), String(p.n), r * 130 + 260);
  });
}

/* ---------- ticker + hero readout (both windows, all tokens) ---------- */

function renderTicker(all) {
  const base = [];
  for (const win of ["weekly", "5h"]) {
    if (!all[win]) continue;
    for (const s of sortedSeries(all[win])) {
      const p = latest(s);
      base.push(`${TOOL_NAME[s.tool] || s.tool} ${planName(s.plan)} · ${WINDOW_NAME[win]} · 1% = ${fmt(p.all.median)} tokens · n=${p.n} · week of ${weekLabel(p.week)}`);
    }
  }
  if (!base.length) base.push("No readings yet", "Add yours: four commands, nothing sent without your yes");
  let items = [...base];
  while (items.join(" ").length < 260) items = items.concat(base);
  const html = items.map((t) => `<span class="ti">${esc(t)}</span>`).join("");
  const track = $("ticker");
  track.innerHTML = `<div class="tgroup">${html}</div><div class="tgroup" aria-hidden="true">${html}</div>`;
  track.style.setProperty("--dur", `${Math.round(items.join(" ").length * 0.2)}s`);
}

function renderReadout(weekly) {
  const el = $("readout");
  const cand = weekly ? sortedSeries(weekly).map((s) => ({ s, p: latest(s) })) : [];
  if (!cand.length) {
    el.innerHTML = `<span class="ro-label">No weekly readings yet</span>`;
    return;
  }
  const { s, p } = cand.reduce((best, c) => (c.p.n > best.p.n ? c : best), cand[0]);
  el.innerHTML = `<span class="ro-label">${esc(TOOL_NAME[s.tool] || s.tool)} · ${esc(planName(s.plan))} · weekly limit · week of ${esc(weekLabel(p.week, true))}</span>`
    + `<span class="ro-num"><b>${fmt(p.all.median)}</b><span>tokens per 1%</span></span>`
    + `<span class="ro-n">median of n = ${p.n} contributor${p.n === 1 ? "" : "s"}</span>`;
}

/* ---------- FAQ answers: only latest API readings, each with its n ---------- */

function readingLi(tool, plan, win, p) {
  const who = p.n === 1 ? "n = 1" : `median of n = ${p.n}`;
  return `<li><span class="f-what">${esc(TOOL_NAME[tool] || tool)} ${esc(planName(plan))} · ${esc(WINDOW_NAME[win])}</span>`
    + `<b class="f-val">1% = ${fmt(p.all.median)} tokens</b>`
    + `<span class="f-meta">${who} · week of ${esc(weekLabel(p.week, true))}</span></li>`;
}
const noneLi = (text) => `<li class="none">${esc(text)} <a href="#join">Add yours</a></li>`;
const seriesOf = (data, tool) =>
  (data?.series || []).filter((s) => s.tool === tool).sort((a, b) => rank(tool, a.plan) - rank(tool, b.plan));

function faqReadings(all, ul) {
  const wins = (ul.dataset.windows || "weekly,5h").split(",");
  let html = "";
  for (const tool of ul.dataset.tools.split(",")) {
    const plans = ul.dataset.plans === "*"
      ? [...new Set(wins.flatMap((w) => seriesOf(all[w], tool).map((s) => s.plan)))].sort((a, b) => rank(tool, a) - rank(tool, b))
      : ul.dataset.plans.split(",");
    if (!plans.length) html += noneLi(`No ${TOOL_NAME[tool]} readings yet.`);
    for (const plan of plans) {
      let found = false;
      for (const win of wins) {
        const s = seriesOf(all[win], tool).find((x) => x.plan === plan);
        if (s) { html += readingLi(tool, plan, win, latest(s)); found = true; }
      }
      if (!found) html += noneLi(`No ${TOOL_NAME[tool]} ${planName(plan)} readings yet.`);
    }
  }
  return html;
}

function faqTrend(all, ul) {
  const tool = ul.dataset.tools;
  const series = seriesOf(all.weekly, tool);
  if (!series.length) return noneLi(`No ${TOOL_NAME[tool]} weekly readings yet.`);
  let maxN = 0, html = "";
  for (const s of series) {
    const n = Math.max(...s.points.map((p) => p.n));
    maxN = Math.max(maxN, n);
    html += `<li><span class="f-what">${esc(TOOL_NAME[tool])} ${esc(planName(s.plan))} · weekly limit</span>`
      + `<b class="f-val">${s.points.length} week${s.points.length === 1 ? "" : "s"} measured</b>`
      + `<span class="f-meta">largest n = ${n}</span></li>`;
  }
  return html + (maxN < 5
    ? noneLi("Too few contributors to tell yet: no week has 5 or more.")
    : `<li class="none">Some weeks have 5 or more contributors: see the <a href="#series">Week by week</a> chart.</li>`);
}

function renderFaq(all) {
  for (const ul of document.querySelectorAll("[data-faq]")) {
    ul.innerHTML = ul.dataset.faq === "trend" ? faqTrend(all, ul) : faqReadings(all, ul);
  }
}

function buildMeter() {
  const m = $("meter");
  if (!m || m.children.length) return;
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 10; c++) {
      const cell = document.createElement("i");
      cell.style.setProperty("--d", String(c + (9 - r)));
      if (r === 9 && c === 0) cell.className = "one";
      m.appendChild(cell);
    }
  }
}

/* ---------- charts ---------- */

function chartSvg(tool, series, width) {
  const narrow = width < 560;
  const H = narrow ? 300 : 360;
  const m = { top: 24, right: narrow ? 16 : 92, bottom: 44, left: 58 };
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
    g += `<text x="${m.left - 10}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--ink-2)">${fmt(v)}</text>`;
  }
  const maxTicks = Math.max(2, Math.floor(pw / 70));
  const every = Math.ceil(weeks.length / maxTicks);
  weeks.forEach((w, i) => {
    if (i % every && i !== weeks.length - 1) return;
    g += `<line x1="${X(w)}" x2="${X(w)}" y1="${m.top + ph}" y2="${m.top + ph + 5}" stroke="var(--axis)"/>`;
    g += `<text x="${X(w)}" y="${m.top + ph + 21}" text-anchor="middle" font-size="12" fill="var(--ink-2)">${esc(weekLabel(w))}</text>`;
  });
  g += `<text x="${m.left + pw}" y="${H - 4}" text-anchor="end" font-size="12" fill="var(--ink-3)">week the window started (UTC)</text>`;

  let marks = "", dots = "", labels = "", hits = "";
  const labelSeries = series.length <= 4 && !narrow;
  for (const s of series) {
    const c = colorFor(tool, s.plan);
    const pts = [...s.points].sort((a, b) => a.week.localeCompare(b.week));
    let run = [pts[0]];
    const flush = () => {
      if (run.length > 1) {
        const d = run.map((p, i) => `${i ? "L" : "M"}${X(p.week).toFixed(1)} ${Y(p[metric].median).toFixed(1)}`).join(" ");
        const base = (m.top + ph).toFixed(1);
        marks += `<path class="area" d="${d} L${X(run.at(-1).week).toFixed(1)} ${base} L${X(run[0].week).toFixed(1)} ${base} Z" fill="${c}" fill-opacity=".09"/>`;
        marks += `<path class="draw" pathLength="1" d="${d}" fill="none" stroke="${c}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    };
    for (let i = 1; i < pts.length; i++) {
      if (wk(pts[i].week) - wk(pts[i - 1].week) === 7 * DAY) run.push(pts[i]);
      else { flush(); run = [pts[i]]; }
    }
    flush();
    for (const p of pts) {
      const v = p[metric];
      const cx = X(p.week), cy = Y(v.median);
      if (v.p25 != null) {
        marks += `<line x1="${cx}" x2="${cx}" y1="${Y(v.p25)}" y2="${Y(v.p75)}" stroke="${c}" stroke-width="2" stroke-opacity=".45" stroke-linecap="round"/>`;
      }
      dots += `<circle class="pt" cx="${cx}" cy="${cy}" r="6" fill="${c}" stroke="var(--card)" stroke-width="2.5"/>`;
      labels += `<text x="${cx}" y="${cy + 23}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ink-2)">n=${p.n}</text>`;
      const idx = state.points.push({ tool, plan: s.plan, p }) - 1;
      const aria = `${TOOL_NAME[tool]} ${planName(s.plan)}, week of ${weekLabel(p.week, true)}: median ${full(v.median)} ${METRIC_NAME[metric]} per 1%, n=${p.n}`;
      hits += `<circle class="hit" data-i="${idx}" cx="${cx}" cy="${cy}" r="18" fill="transparent" tabindex="0" role="img" aria-label="${esc(aria)}"/>`;
    }
    if (labelSeries) {
      const last = pts[pts.length - 1];
      labels += `<text class="lbl" x="${X(last.week) + 13}" y="${Y(last[metric].median) + 5}" font-size="14" font-weight="700" fill="var(--ink)">${esc(planName(s.plan))}</text>`;
    }
  }
  return `<svg viewBox="0 0 ${width} ${H}" width="${width}" height="${H}">${g}${marks}${dots}${labels}${hits}</svg>`;
}

function tooltipHtml({ tool, plan, p }) {
  const v = p[state.metric];
  const res = p.pct_resolution === 1 ? "1%" : "0.1%";
  const pct = p.pct_used.min === p.pct_used.max ? `${p.pct_used.min}%` : `${p.pct_used.min}% to ${p.pct_used.max}%`;
  const models = p.models.map((x) => `${esc(x.model)} ${Math.round(x.share * 100)}%`).join(", ");
  return `<span class="tt-head">${esc(TOOL_NAME[tool])} · ${esc(planName(plan))}</span>`
    + `<span class="muted">Window from the week of ${esc(weekLabel(p.week, true))}</span>`
    + `<span class="tt-num">${full(v.median)}</span>`
    + `${METRIC_NAME[state.metric]} per 1% (median)<br>`
    + (v.p25 != null ? `25th to 75th: ${full(v.p25)} to ${full(v.p75)}<br>` : "")
    + `n = ${p.n} contributor${p.n === 1 ? "" : "s"}; ${p.n_no_other_use} reported no other use<br>`
    + `Limit used at reading: ${pct} (step ${res})<br>`
    + `<span class="muted">${models}</span>`;
}

function showTip(el, evt) {
  const tip = $("tooltip");
  tip.innerHTML = tooltipHtml(state.points[Number(el.dataset.i)]);
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  const px = evt?.clientX ?? r.left + r.width / 2, py = evt?.clientY ?? r.top + r.height / 2;
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = px + 16, topPos = py + 16;
  if (left + tw > innerWidth - 8) left = px - tw - 16;
  if (topPos + th > innerHeight - 8) topPos = py - th - 16;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, topPos)}px`;
}
const hideTip = () => { $("tooltip").hidden = true; };

function renderCharts(data) {
  state.points = [];
  const panels = $("panels");
  panels.innerHTML = "";
  const tools = TOOLS.filter((t) => data.series.some((s) => s.tool === t));
  if (!tools.length) {
    panels.innerHTML = `<div class="empty">No data points for the ${esc(WINDOW_NAME[state.window])} yet.</div>`;
    return;
  }
  // Add every panel before measuring, so each chart is drawn at its final column width.
  const built = tools.map((tool) => {
    const series = sortedSeries(data).filter((s) => s.tool === tool);
    const el = document.createElement("article");
    el.className = "panel";
    el.innerHTML = `<div class="panel-head"><div><h3>${esc(TOOL_NAME[tool])}</h3>`
      + `<p class="unit">Median ${esc(METRIC_NAME[state.metric])} per 1% of the ${esc(WINDOW_NAME[state.window])}</p></div>`
      + `<ul class="legend">${series.map((s) => `<li><i class="sw s${slotFor(tool, s.plan)}"></i>${esc(planName(s.plan))}</li>`).join("")}</ul></div>`;
    panels.appendChild(el);
    return { tool, series, el };
  });
  for (const { tool, series, el } of built) {
    const cs = getComputedStyle(el);
    const width = Math.max(280, el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    el.insertAdjacentHTML("beforeend", chartSvg(tool, series, width));
  }
  panels.querySelectorAll(".hit").forEach((h) => {
    h.addEventListener("mousemove", (e) => showTip(h, e));
    h.addEventListener("mouseleave", hideTip);
    h.addEventListener("focus", () => showTip(h));
    h.addEventListener("blur", hideTip);
  });
}

function renderTable(data) {
  const metric = state.metric;
  $("table").tHead.innerHTML = `<tr><th>Tool</th><th>Plan</th><th>Week started</th><th class="num">n</th>`
    + `<th class="num">No other use</th><th class="num">Median ${esc(METRIC_NAME[metric])} per 1%</th>`
    + `<th class="num">25th to 75th</th><th class="num">% used</th><th>Top model</th></tr>`;
  const rows = [];
  for (const s of sortedSeries(data)) for (const p of s.points) rows.push({ s, p });
  rows.sort((a, b) => TOOLS.indexOf(a.s.tool) - TOOLS.indexOf(b.s.tool) || rank(a.s.tool, a.s.plan) - rank(b.s.tool, b.s.plan) || b.p.week.localeCompare(a.p.week));
  $("table").tBodies[0].innerHTML = rows.length
    ? rows.map(({ s, p }) => {
      const v = p[metric];
      const pct = p.pct_used.min === p.pct_used.max ? `${p.pct_used.min}` : `${p.pct_used.min} to ${p.pct_used.max}`;
      return `<tr><td>${esc(TOOL_NAME[s.tool] || s.tool)}</td><td>${esc(planName(s.plan))}</td>`
        + `<td>${esc(weekLabel(p.week, true))}</td><td class="num">${p.n}</td><td class="num">${p.n_no_other_use}</td>`
        + `<td class="num">${full(v.median)}</td><td class="num">${v.p25 != null ? `${fmt(v.p25)} to ${fmt(v.p75)}` : "needs n≥5"}</td>`
        + `<td class="num">${pct}</td><td>${esc(p.models[0]?.model || "")}</td></tr>`;
    }).join("")
    : `<tr><td colspan="9">No data points yet.</td></tr>`;
}

/* ---------- page ---------- */

async function render({ board = true } = {}) {
  let data;
  try {
    data = await load(state.window);
  } catch (e) {
    $("status").textContent = `Could not load the data (${e.message})`;
    return;
  }
  const updated = new Date(data.generated_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  $("status").textContent = `${data.contributors} contributor${data.contributors === 1 ? "" : "s"} · updated ${updated}`;
  if (board) renderBoard(data);
  renderCharts(data);
  renderTable(data);
}

document.querySelectorAll(".seg").forEach((seg) => {
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.getAttribute("aria-checked") === "true") return;
    seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    state[seg.dataset.control] = b.dataset.value;
    hideTip();
    render();
  });
});

let resizeTimer, lastW = innerWidth;
addEventListener("resize", () => {
  if (innerWidth === lastW) return;
  lastW = innerWidth;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => render({ board: false }), 150);
});
addEventListener("scroll", hideTip, { passive: true });

// Theme toggle (theme.js applied any saved choice before paint).
const darkMq = matchMedia("(prefers-color-scheme: dark)");
$("theme").addEventListener("click", () => {
  const now = document.documentElement.dataset.theme || (darkMq.matches ? "dark" : "light");
  const next = now === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("qi-theme", next); } catch {}
});

// Copy the install commands without their "$ " prompts.
$("copy").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const text = $("cmds").textContent.replace(/^\$ /gm, "");
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied";
  } catch {
    btn.textContent = "Select to copy";
  }
  setTimeout(() => { btn.textContent = "Copy"; }, 1600);
});

// Reveal sections as they scroll in. Anything already on screen is never hidden.
if ("IntersectionObserver" in window && !reduce.matches) {
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (en.isIntersecting) {
        en.target.classList.remove("pending");
        io.unobserve(en.target);
      }
    }
  }, { rootMargin: "0px 0px -8% 0px" });
  document.querySelectorAll(".rv").forEach((el) => {
    if (el.getBoundingClientRect().top > innerHeight * 0.92) {
      el.classList.add("pending");
      io.observe(el);
    }
  });
}

buildMeter();
Promise.all([load("weekly"), load("5h")])
  .then(([weekly, fiveH]) => {
    renderTicker({ weekly, "5h": fiveH });
    renderReadout(weekly);
    renderFaq({ weekly, "5h": fiveH });
  })
  .catch(() => {
    renderTicker({});
    $("readout").innerHTML = `<span class="ro-label">Could not load the latest reading</span>`;
    document.querySelectorAll("[data-faq]").forEach((ul) => { ul.innerHTML = `<li class="none">Could not load the readings.</li>`; });
  });
render();
