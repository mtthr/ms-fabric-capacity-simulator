(function () {
  "use strict";
  const E = window.FabricEngine;
  const PRICES = window.FABRIC_PRICES;
  const $ = (id) => document.getElementById(id);
  const PAGE = 60; // timepoints per table page (30 min)
  const STORE_KEY = "fcs-state-v2";

  // ── Presets ─────────────────────────────────────────────
  const PRESETS = {
    morning: {
      name: "Morning refresh storm", sku: 8, start: "06:00", n: 720,
      ops: [
        { name: "Sales model refresh", kind: "background", start: "06:00", durationMin: 12, cu: 24 },
        { name: "Finance model refresh", kind: "background", start: "06:15", durationMin: 20, cu: 16 },
        { name: "Spark notebook · bronze → silver", kind: "background", start: "06:30", durationMin: 45, cu: 32 },
        { name: "Pipeline copy (hourly)", kind: "background", start: "06:00", durationMin: 5, cu: 8, repeatMin: 60 },
        { name: "Report users", kind: "interactive", start: "08:00", durationMin: 240, cu: 3 },
        { name: "Exec dashboard peak", kind: "interactive", start: "09:00", durationMin: 20, cu: 12 },
      ],
    },
    spike: {
      name: "Interactive spike", sku: 16, start: "10:00", n: 120,
      ops: [
        { name: "Report browsing", kind: "interactive", start: "10:00", durationMin: 60, cu: 6 },
        { name: "Month-end dashboards burst", kind: "interactive", start: "10:10", durationMin: 15, cu: 40 },
      ],
    },
    nightly: {
      name: "Nightly batch on F64", sku: 64, start: "00:00", n: 2880,
      ops: [
        { name: "Spark ETL", kind: "background", start: "01:00", durationMin: 180, cu: 200 },
        { name: "Warehouse load", kind: "background", start: "04:00", durationMin: 60, cu: 120 },
        { name: "Semantic model refreshes", kind: "background", start: "05:00", durationMin: 30, cu: 64 },
        { name: "Report users", kind: "interactive", start: "08:00", durationMin: 600, cu: 25 },
        { name: "Ad-hoc SQL analysis", kind: "interactive", start: "13:00", durationMin: 60, cu: 40 },
      ],
    },
    overuse: {
      name: "Daily overuse → background rejection", sku: 32, start: "00:00", n: 2880,
      ops: [
        { name: "Spark ML training", kind: "background", start: "02:00", durationMin: 480, cu: 120 },
        { name: "Dataflow refresh (hourly)", kind: "background", start: "00:00", durationMin: 15, cu: 16, repeatMin: 60 },
        { name: "Report users", kind: "interactive", start: "08:00", durationMin: 540, cu: 4 },
      ],
    },
    blank: { name: "Blank (type values in the table)", sku: 2, start: "10:00", n: 120, ops: [] },
  };

  const DEFAULTS = {
    v: 2, preset: "morning", unit: "pct", tab: "util",
    smoothing: "min", throttle: true,
    surge: { on: false, reject: 80, recover: 60 },
    overage: { on: false, limit: 0 },
    region: "francecentral", cur: "EUR", showRaw: false, tableOpen: false, allRows: false,
    manual: { i: {}, b: {} }, page: 0,
  };

  let uid = 1;
  const newId = () => "op" + (uid++);

  function fromPreset(key, base) {
    const p = PRESETS[key] || PRESETS.morning;
    return Object.assign({}, DEFAULTS, base || {}, {
      preset: key, name: p.name, sku: p.sku, start: p.start, n: p.n, page: 0,
      ops: p.ops.map((o) => Object.assign({ id: newId(), enabled: true, repeatMin: 0 }, o)),
      manual: { i: {}, b: {} },
    });
  }

  // ── State persistence ───────────────────────────────────
  function encode(s) {
    const json = JSON.stringify(Object.assign({}, s, { page: 0 }));
    const bytes = new TextEncoder().encode(json);
    let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function decode(str) {
    const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  function sanitize(s) {
    const out = Object.assign({}, DEFAULTS, s);
    out.surge = Object.assign({}, DEFAULTS.surge, s.surge);
    out.overage = Object.assign({}, DEFAULTS.overage, s.overage);
    out.manual = { i: (s.manual && s.manual.i) || {}, b: (s.manual && s.manual.b) || {} };
    out.ops = (s.ops || []).map((o) => Object.assign({ id: newId(), enabled: true, repeatMin: 0 }, o, { id: newId() }));
    if (!E.SKUS.includes(+out.sku)) out.sku = 2;
    out.n = Math.max(10, Math.min(5760, +out.n || 60));
    out.cur = "EUR";
    return out;
  }
  function loadState() {
    try {
      const h = location.hash.match(/s=([\w-]+)/);
      if (h) {
        const s = sanitize(decode(h[1]));
        history.replaceState(null, "", location.pathname + location.search); // later edits are local
        return s;
      }
    } catch (e) { console.warn("Invalid shared state", e); }
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) return sanitize(JSON.parse(raw));
    } catch (e) { /* storage unavailable */ }
    return fromPreset("morning");
  }
  let saveTimer;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
    }, 300);
  }

  let state = loadState();

  // ── Formatting ──────────────────────────────────────────
  const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
  function compact(v) {
    const a = Math.abs(v);
    if (a >= 1e9) return nf1.format(v / 1e9) + "B";
    if (a >= 1e6) return nf1.format(v / 1e6) + "M";
    if (a >= 1e4) return nf1.format(v / 1e3) + "k";
    if (a >= 100) return nf0.format(v);
    if (a >= 1) return nf1.format(v);
    if (a === 0) return "0";
    return v.toFixed(2);
  }
  const pct = (v) => (v >= 10 ? nf0.format(v * 100) : nf0.format(Math.round(v * 100))) + "%";
  function money(v, digits) {
    return new Intl.NumberFormat("en-US", {
      style: "currency", currency: state.cur,
      maximumFractionDigits: digits == null ? (Math.abs(v) < 100 ? 2 : 0) : digits,
      minimumFractionDigits: 0,
    }).format(v);
  }
  function duration(min) {
    if (min < 1) return Math.round(min * 60) + " s";
    if (min < 90) return Math.round(min) + " min";
    if (min < 48 * 60) return nf1.format(min / 60) + " h";
    return nf1.format(min / 1440) + " days";
  }
  function timeLabel(i, withSec) {
    const t = (E.hhmmToMin(state.start) * 60 + i * 30) % 86400;
    const h = String(Math.floor(t / 3600)).padStart(2, "0");
    const m = String(Math.floor((t % 3600) / 60)).padStart(2, "0");
    const s = String(t % 60).padStart(2, "0");
    const day = Math.floor((E.hhmmToMin(state.start) * 60 + i * 30) / 86400);
    return (day ? "D+" + day + " " : "") + h + ":" + m + (withSec ? ":" + s : "");
  }
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const STATE_VARS = ["--s-ok", "--s-over", "--s-delay", "--s-intrej", "--s-bgrej"];
  const STATE_SHORT = ["", "Overage", "Delay", "Int. reject", "All reject"];
  const STATE_NAMES = ["Healthy", "Overage protection", "Interactive delay", "Interactive rejection", "Background rejection"];
  const svg = (d, w) => `<svg width="${w || 14}" height="${w || 14}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    x: svg('<path d="M4 4l8 8M12 4l-8 8"/>', 12),
    first: svg('<path d="M11 4L7 8l4 4M5 4v8"/>'), prev: svg('<path d="M10 4L6 8l4 4"/>'),
    next: svg('<path d="M6 4l4 4-4 4"/>'), last: svg('<path d="M5 4l4 4-4 4M11 4v8"/>'),
    play: svg('<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>'),
    pause: svg('<path d="M5 3.5v9M11 3.5v9" stroke-width="2.2"/>'),
    menu: svg('<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/>'),
    link: svg('<path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1"/>', 13),
    down: svg('<path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10"/>', 13),
  };
  function paintIcons() {
    $("pgFirst").innerHTML = ICON.first; $("pgPrev").innerHTML = ICON.prev;
    $("pgNext").innerHTML = ICON.next; $("pgLast").innerHTML = ICON.last;
    $("menuBtn").innerHTML = ICON.menu;
    $("shareBtn").innerHTML = ICON.link + "<span>Share</span>";
    $("csvBtn").innerHTML = ICON.down + "<span>CSV</span>";
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ── Simulation ──────────────────────────────────────────
  let result = null, recommended = null, rawBack = null, events = [];

  function inputs() {
    const { inter, back, backRuntime, events: ev } = E.opsToInputs(state.ops, state.start, state.n);
    events = ev;
    // a value typed in the table replaces the scenario value of that timepoint
    for (const [k, v] of Object.entries(state.manual.i)) if (+k < state.n) inter[+k] = Math.max(0, +v || 0);
    for (const [k, v] of Object.entries(state.manual.b)) if (+k < state.n) {
      backRuntime[+k] = Math.max(0, backRuntime[+k] + (+v || 0) - back[+k]);
      back[+k] = Math.max(0, +v || 0);
    }
    return { inter, back, backRuntime };
  }
  function options() {
    return {
      interSmoothing: state.smoothing,
      applyThrottling: state.throttle,
      surge: { enabled: state.surge.on, reject: +state.surge.reject, recover: +state.surge.recover },
      overage: { enabled: state.overage.on, limitCUh: +state.overage.limit || 0 },
    };
  }
  function run() {
    const { inter, back, backRuntime } = inputs();
    rawBack = backRuntime;
    const p = { sku: state.sku, n: state.n, inter, back, options: options() };
    result = E.simulate(p);
    recommended = E.recommendSku(p);
  }

  // ── Sidebar controls ────────────────────────────────────
  function fillStatic() {
    $("preset").innerHTML = Object.entries(PRESETS)
      .map(([k, p]) => `<option value="${k}">${esc(p.name)}</option>`).join("") +
      `<option value="custom" disabled>Custom</option>`;
    $("sku").innerHTML = E.SKUS.map((s) => `<option value="${s}">F${s}</option>`).join("");
    $("region").innerHTML = PRICES.regions.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("");
    $("stateLegend").innerHTML = STATE_NAMES.map((n, i) => i === 0 ? "" : `<span><i class="dot" style="background:var(${STATE_VARS[i]})"></i>${n}</span>`).join("");
  }

  function syncControls() {
    $("preset").value = PRESETS[state.preset] ? state.preset : "custom";
    $("sku").value = String(state.sku);
    $("startTime").value = state.start;
    setSegmented("horizon", String(state.n));
    $("optAdaptive").checked = state.smoothing === "adaptive";
    $("optThrottle").checked = state.throttle;
    $("optSurge").checked = state.surge.on;
    $("surgeReject").value = state.surge.reject;
    $("surgeRecover").value = state.surge.recover;
    $("surgeFields").classList.toggle("on", state.surge.on);
    $("optOverage").checked = state.overage.on;
    $("overageLimit").value = state.overage.limit;
    $("overageFields").classList.toggle("on", state.overage.on);
    $("region").value = state.region;
    document.querySelectorAll("#chartTabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
    $("rawWrap").style.visibility = state.tab === "util" ? "visible" : "hidden";
    $("optRaw").checked = !!state.showRaw;
  }
  function setSegmented(id, v) {
    $(id).querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  }

  function renderCapInfo() {
    const s = state.sku;
    $("capInfo").innerHTML = [
      [s, "CU / s"], [s * 30, "CU·s / 30 s"],
      [s * 600, "CU·s / 10 min"], [s * 24, "CU·h / day"],
    ].map(([v, l]) => `<div><b>${compact(v)}</b><span>${l}</span></div>`).join("");

  }

  // ── Summary: verdict + threshold meters ────────────────
  function above(arr, thr) {
    let count = 0, first = -1, last = -1;
    for (let i = 0; i < arr.length; i++) if (arr[i] > thr) { count++; if (first < 0) first = i; last = i; }
    return { count, first, last };
  }
  function argmax(arr) { let m = -Infinity, k = 0; for (let i = 0; i < arr.length; i++) if (arr[i] > m) { m = arr[i]; k = i; } return k; }
  // 100 % sits in the middle of the track; 200 % at 3/4, 400 % at 7/8…
  const meterPos = (v) => (v <= 1 ? v * 50 : 50 + 50 * (1 - 1 / v));

  function renderSummary() {
    const s = result.summary, sku = state.sku, w = s.worstState;
    const tpDur = (c) => duration(c / 2);
    const range = (o) => (o.count ? `${timeLabel(o.first)}–${timeLabel(o.last)}` : "");

    // verdict
    const throttled = above(result.state.map((x) => (x >= 2 ? 1 : 0)), 0.5);
    const carryMin = s.maxCarry / (sku * 60);
    const headline = [
      `F${sku} absorbs this workload.`,
      `F${sku} absorbs the peaks by borrowing future capacity.`,
      `F${sku} is undersized: interactive requests are delayed.`,
      `F${sku} is undersized: interactive requests are rejected.`,
      `F${sku} is overloaded: every new request is rejected.`,
    ][w];
    let detail;
    if (w === 0) detail = `Peak at ${pct(s.peakUtil)} of capacity, never above 100 %.`;
    else if (w === 1) detail = `Bursts borrow up to ${nf1.format(carryMin)} min of future capacity and are paid back within the overage protection (10 min). No throttling.`;
    else detail = `Throttled for ${tpDur(throttled.count)}, ${range(throttled)}.` +
      (s.rejectedOps ? ` ${compact(s.rejected / 3600)} CU·h of work rejected (${s.rejected / (s.demand || 1) < 0.01 ? "< 1%" : pct(s.rejected / (s.demand || 1))} of the demand).` : "") +
      (s.recoveryMinutes > 0.5 ? ` Still needs ≥ ${duration(s.recoveryMinutes)} to recover at the end of the horizon.` : "");
    if (state.overage.on && s.overageBilledCUs > 0) detail += ` Capacity overage paid ${nf1.format(s.overageBilledCUs / 3600)} CU·h.`;

    let rec;
    if (recommended == null) rec = `<span class="muted">Even F8192 cannot absorb this demand without throttling.</span>`;
    else if (recommended === sku) rec = `<span class="ok-text">F${sku} is the smallest SKU that never throttles.</span>`;
    else {
      rec = `<span>${recommended > sku ? "Smallest SKU without throttling" : "A smaller SKU is enough"}: <b>F${recommended}</b></span>` +
        `<button class="btn primary" data-apply-sku="${recommended}">Switch to F${recommended}</button>`;
    }

    // meters
    const meter = (label, sub, v, arr, stateIdx, tab) => {
      const o = above(arr, 1), over = v > 1;
      const color = over ? `var(${STATE_VARS[stateIdx]})` : v > 0.8 ? "var(--s-delay)" : "var(--faint)";
      const note = over ? `${tpDur(o.count)} · ${range(o)}` : "";
      return `<button class="meter ${over ? "over" : ""}" data-tab="${tab}" title="Show on the chart">
        <span class="m-label" title="${sub}">${label}</span>
        <span class="m-track"><span class="m-fill" style="width:${meterPos(v)}%;background:${color}"></span><span class="m-tick"></span></span>
        <span class="m-val" style="${over ? `color:${color}` : ""}">${pct(v)}${note ? `<small>${note}</small>` : ""}</span>
      </button>`;
    };
    $("summary").innerHTML = `
      <div class="verdict">
        <div class="v-status"><i class="dot" style="background:var(${STATE_VARS[w]})"></i>${STATE_NAMES[w]}</div>
        <h2>${headline}</h2>
        <p>${detail}</p>
        <div class="v-rec">${rec}</div>
      </div>
      <div class="meters">
        <div class="m-head"><span></span><span class="m-scale"><span>0</span><span>100%</span><span>∞</span></span><span></span></div>
        ${meter("Utilization", "Smoothed usage per 30 s", s.peakUtil, result.util, 1, "util")}
        ${meter("Delay · 10 min", "Interactive delay: future use over the next 10 min", s.peakDelay, result.delayPct, 2, "throttle")}
        ${meter("Rejection · 60 min", "Interactive rejection: future use over the next 60 min", s.peakIntReject, result.intRejectPct, 3, "throttle")}
        ${meter("All rejected · 24 h", "Background rejection: future use over the next 24 h", s.peakBgReject, result.bgRejectPct, 4, "throttle")}
      </div>`;

    $("crumbName").textContent = state.name || "Custom scenario";
  }

  // ── Chart ───────────────────────────────────────────────
  let chart;
  function chartData() {
    const n = result.n, cap = result.cap;
    const labels = Array.from({ length: n }, (_, i) => timeLabel(i, true));
    const asPct = true;
    const scale = (arr) => Array.from(arr, (v) => (asPct ? (v / cap) * 100 : v));
    const line = (label, data, color, extra) => Object.assign({
      type: "line", label, data, borderColor: color, backgroundColor: color, borderWidth: 1.5,
      pointRadius: 0, pointHoverRadius: 3, tension: 0, fill: false,
    }, extra || {});
    const flat = (v) => Array(n).fill(v);
    const cInter = cssVar("--c-inter"), cBack = cssVar("--c-back"), cCap = cssVar("--c-cap");
    const sD = cssVar("--s-delay"), sI = cssVar("--s-intrej"), sB = cssVar("--s-bgrej"), sO = cssVar("--s-over");

    if (state.tab === "util") {
      return {
        labels, yTitle: asPct ? "% of capacity" : "CU·s per 30 s", pctAxis: asPct,
        datasets: [
          line("Background (smoothed)", scale(result.smoothedBack), cBack, { fill: "origin", backgroundColor: cBack + "55", stack: "u", stepped: true }),
          line("Interactive (smoothed)", scale(result.smoothedInter), cInter, { fill: "-1", backgroundColor: cInter + "55", stack: "u", stepped: true }),
          line("Capacity", flat(asPct ? 100 : cap), cCap, { borderDash: [4, 4], borderWidth: 1, stack: "cap", role: "static" }),
        ].concat(state.showRaw ? [
          line("Background without smoothing", scale(rawBack), cBack, { borderWidth: 1.5, borderDash: [2, 2], stack: "raw", stepped: true, role: "static" }),
        ] : []).concat([
          line("Already committed · background", flat(null), cBack, { fill: "origin", backgroundColor: cBack + "26", borderWidth: 1, borderDash: [3, 3], stack: "fut", stepped: true, role: "futB" }),
          line("Already committed · interactive", flat(null), cInter, { fill: "-1", backgroundColor: cInter + "26", borderWidth: 1, borderDash: [3, 3], stack: "fut", stepped: true, role: "futI" }),
        ]),
        stacked: true,
      };
    }
    if (state.tab === "throttle") {
      const toPct = (a) => Array.from(a, (v) => v * 100);
      return {
        labels, yTitle: "% of future capacity", pctAxis: true,
        datasets: [
          line("Interactive delay", toPct(result.delayPct), sD),
          line("Interactive rejection", toPct(result.intRejectPct), sI),
          line("Background rejection", toPct(result.bgRejectPct), sB),
          line("Throttling threshold", flat(100), cCap, { borderDash: [4, 4], borderWidth: 1, role: "static" }),
        ].concat(state.surge.on ? [line("Surge protection threshold", flat(+state.surge.reject), sB, { borderDash: [2, 3], borderWidth: 1, role: "static" })] : []),
      };
    }
    return {
      labels, yTitle: "CU·s", pctAxis: false,
      datasets: [
        line("Cumulative carryforward", Array.from(result.carry), sO, { fill: "origin", backgroundColor: sO + "40" }),
        { type: "bar", label: "Added (overage)", data: Array.from(result.add), backgroundColor: sI, barPercentage: 1, categoryPercentage: 1 },
        { type: "bar", label: "Burndown", data: Array.from(result.burndown, (v) => -v), backgroundColor: cssVar("--s-ok"), barPercentage: 1, categoryPercentage: 1 },
        line("10 min of capacity (delay starts)", flat(result.cap * 20), sD, { borderDash: [4, 4], borderWidth: 1, role: "static" }),
      ].concat(state.overage.on ? [{ type: "bar", label: "Paid as overage", data: Array.from(result.overageBilled), backgroundColor: cssVar("--accent-2"), barPercentage: 1, categoryPercentage: 1 }] : []),
    };
  }

  function renderChart() {
    const d = chartData();
    const grid = cssVar("--grid"), muted = cssVar("--muted"), text = cssVar("--text");
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 11;
    Chart.defaults.color = muted;
    const cfg = {
      type: "line",
      data: { labels: d.labels, datasets: d.datasets },
      options: {
        animation: false, responsive: true, maintainAspectRatio: false, normalized: true,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "top", align: "end", labels: { boxWidth: 8, boxHeight: 8, usePointStyle: true, pointStyle: "circle", color: muted,
            filter: (item, data) => { const ds = data.datasets[item.datasetIndex]; return !(ds.role && ds.role.startsWith("fut") && play.t == null); } } },
          tooltip: {
            backgroundColor: cssVar("--panel-2"), borderColor: cssVar("--border-2"), borderWidth: 1,
            titleColor: text, bodyColor: text, padding: 10, cornerRadius: 8, boxPadding: 4,
            callbacks: {
              label: (c) => (c.raw == null ? null : ` ${c.dataset.label}: ${d.pctAxis ? nf0.format(c.raw) + "%" : compact(c.raw)}`),
              afterBody: (items) => {
                const i = items[0].dataIndex;
                return result.state[i] ? ["", "Status: " + STATE_NAMES[result.state[i]]] : [];
              },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, border: { color: grid }, ticks: { maxTicksLimit: Math.max(3, Math.floor(($("chart").parentElement.clientWidth || 800) / 110)), maxRotation: 0, autoSkip: true, callback(v) { return this.getLabelForValue(v).replace(/:\d\d$/, ""); } } },
          y: {
            stacked: !!d.stacked, beginAtZero: true, grid: { color: grid }, border: { display: false },
            title: { display: true, text: d.yTitle, color: muted },
            ticks: { callback: (v) => (d.pctAxis ? v + "%" : compact(v)) },
          },
        },
        onClick: (_, els) => { if (els.length) { state.page = Math.floor(els[0].index / PAGE); highlight = els[0].index; state.tableOpen = true; renderMatrix(); $("matrix").scrollIntoView({ behavior: "smooth", block: "nearest" }); } },
      },
    };
    // the capacity line must not be stacked on the usage
    if (d.stacked) cfg.options.scales.y.stacked = true;
    cfg.plugins = [playheadPlugin];
    for (const ds of cfg.data.datasets) ds._full = ds.data;
    if (chart) chart.destroy();
    chart = new Chart($("chart"), cfg);
    chart.options.scales.y.max = chart.scales.y.max; // keep the scale still during playback
    applyPlayback();
    renderRawNote();
    renderStrip();
  }

  // ── Playback: watch time go by ──────────────────────────
  const play = { t: null, playing: false, raf: 0, last: 0, done: -1, futI: null, futB: null, shown: -1 };
  const PLAY_SECONDS = 16;

  const playheadPlugin = {
    id: "playhead",
    afterDatasetsDraw(c) {
      if (play.t == null) return;
      const x = c.scales.x.getPixelForValue(play.t), { top, bottom } = c.chartArea, ctx = c.ctx;
      ctx.save();
      ctx.fillStyle = cssVar("--panel") + "00";
      ctx.strokeStyle = cssVar("--text");
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.fillStyle = cssVar("--text");
      ctx.beginPath(); ctx.arc(x, top, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    },
  };

  // smoothed load already committed by the operations accepted up to t
  function committedUpTo(t) {
    const n = result.n, cap = result.cap;
    if (!play.futI || t < play.done) { play.futI = new Float64Array(n); play.futB = new Float64Array(n); play.done = -1; }
    for (let j = play.done + 1; j <= t; j++) {
      const vb = result.acceptedBack[j], vi = result.acceptedInter[j];
      if (vb) { const per = vb / E.W24; for (let k = j; k < Math.min(n, j + E.W24); k++) play.futB[k] += per; }
      if (vi) { const w = E.interactiveWindow(vi, cap, state.smoothing), per = vi / w; for (let k = j; k < Math.min(n, j + w); k++) play.futI[k] += per; }
    }
    play.done = Math.max(play.done, t);
  }

  function applyPlayback() {
    if (!chart) return;
    const t = play.t, n = result.n, cap = result.cap;
    if (t != null && state.tab === "util") committedUpTo(t);
    for (const ds of chart.data.datasets) {
      if (ds.role === "static") continue;
      if (ds.role === "futB" || ds.role === "futI") {
        const src = ds.role === "futB" ? play.futB : play.futI;
        ds.data = t == null || !src ? ds._full : Array.from({ length: n }, (_, i) => (i >= t ? (src[i] / cap) * 100 : null));
        continue;
      }
      ds.data = t == null ? ds._full : ds._full.map((v, i) => (i <= t ? v : null));
    }
    chart.update("none");
    renderStrip();
    renderReadout();
    renderTimeline();
  }

  function renderReadout() {
    const el = $("readout"), slider = $("scrub");
    slider.max = String(result.n - 1);
    slider.value = String(play.t == null ? result.n - 1 : play.t);
    $("playBtn").innerHTML = play.playing ? ICON.pause : ICON.play;
    $("playBtn").setAttribute("aria-label", play.playing ? "Pause" : "Play");
    if (play.t == null) { el.innerHTML = `<span class="idle">Press play to watch the capacity hour by hour.</span>`; return; }
    const i = play.t, st = result.state[i];
    el.innerHTML = `<span><b>${timeLabel(i, true)}</b></span>` +
      `<span><i class="dot" style="background:var(${STATE_VARS[st]})"></i>${STATE_NAMES[st]}</span>` +
      `<span>Utilization <b>${pct(result.util[i])}</b></span>` +
      `<span>Carryforward <b>${nf1.format(result.carry[i] / result.cap / 2)} min</b></span>` +
      `<span>Delay <b>${pct(result.delayPct[i])}</b></span>` +
      `<span>24 h <b>${pct(result.bgRejectPct[i])}</b></span>`;
  }

  // ── Timeline: operations and status changes, in order ───
  let timeline = [];
  const TL_TEXT = ["Back to healthy", "Overage protection starts", "Interactive delay starts", "Interactive rejection starts", "Background rejection starts"];
  function buildTimeline() {
    const items = [];
    for (const ev of events) {
      const rejected = ev.kind === "background" ? result.rejectedBack[ev.tp] > 0 : result.rejectedInter[ev.tp] > 0;
      items.push({
        tp: ev.tp, cls: rejected ? "rej" : ev.kind,
        html: rejected ? `<b>${esc(ev.name)}</b> rejected`
          : ev.kind === "background" ? `<b>${esc(ev.name)}</b> done · ${compact(ev.cus / 3600)} CU·h`
          : `<b>${esc(ev.name)}</b> starts · ${nf1.format(ev.cu)} CU`,
      });
    }
    let prev = 0;
    for (let i = 0; i < result.n; i++) {
      const st = result.state[i];
      if (st !== prev) items.push({ tp: i, cls: "state", st, html: TL_TEXT[st] });
      prev = st;
    }
    // status changes after the operations of the same timepoint
    // newest first; at equal time the status change comes above the operation that caused it
    timeline = items.sort((a, b) => b.tp - a.tp || (b.cls === "state") - (a.cls === "state"));
    timeline.forEach((it, k) => (it.k = k));
    $("tlList").innerHTML = timeline.map((it) => `<li class="tl ${it.cls}" data-tp="${it.tp}" data-k="${it.k}">
        <time>${timeLabel(it.tp)}</time>
        <i class="dot" style="background:var(${it.cls === "state" ? STATE_VARS[it.st] : it.cls === "rej" ? "--s-bgrej" : it.cls === "background" ? "--c-back" : "--c-inter"})"></i>
        <span>${it.html}</span></li>`).join("") || `<li class="tl empty-tl">Nothing happens in this scenario.</li>`;
    play.shown = -1;
    renderTimeline();
  }
  function renderTimeline() {
    const t = play.t, list = $("tlList");
    let last = null;
    for (const li of list.children) {
      if (!li.dataset.tp) continue;
      const tp = +li.dataset.tp, past = t == null || tp <= t;
      li.hidden = !past;
      li.classList.toggle("now", t != null && past);
      if (past && !last) last = li; // first visible item = most recent
    }
    // newest item: highlight it and keep it in view
    list.querySelectorAll(".tl.current").forEach((li) => li.classList.remove("current"));
    if (t != null && last) {
      last.classList.add("current");
      const k = +last.dataset.k;
      if (k !== play.shown) { last.classList.add("fresh"); setTimeout(() => last.classList.remove("fresh"), 600); play.shown = k; }
      list.scrollTop = 0;
    }
  }

  function step(now) {
    if (!play.playing) return;
    const dt = Math.min(100, now - (play.last || now));
    play.last = now;
    const n = result.n, prev = play.t;
    const next = Math.min(n - 1, prev + Math.max(1, (dt / 1000) * (n / PLAY_SECONDS)));
    play.t = Math.floor(next);
    play.frac = next;
    applyPlayback();
    if (play.t >= n - 1) { stopPlay(true); return; }
    play.raf = requestAnimationFrame(step);
  }
  function startPlay() {
    if (play.t == null || play.t >= result.n - 1) { play.t = 0; play.done = -1; play.futI = null; }
    play.playing = true; play.last = 0;
    play.raf = requestAnimationFrame(step);
    renderReadout();
  }
  function stopPlay(reset) {
    play.playing = false;
    cancelAnimationFrame(play.raf);
    if (reset) { play.t = null; play.futI = null; play.done = -1; }
    if (chart) applyPlayback();
  }

  function renderRawNote() {
    const el = $("rawNote");
    if (state.tab !== "util" || !state.showRaw) { el.hidden = true; return; }
    const cap = result.cap;
    let rawPeak = 0, smPeak = 0;
    for (let i = 0; i < result.n; i++) { rawPeak = Math.max(rawPeak, rawBack[i]); smPeak = Math.max(smPeak, result.smoothedBack[i]); }
    const need = E.SKUS.find((k) => rawPeak <= k * 30);
    el.hidden = false;
    el.innerHTML = rawPeak
      ? `Without smoothing, background jobs would peak at <b>${pct(rawPeak / cap)}</b> of F${state.sku}` +
        (rawPeak > cap ? ` (it would take <b>${need ? "F" + need : "more than F8192"}</b> to run them at full speed)` : "") +
        `. Smoothed over 24 h they never exceed <b>${pct(smPeak / cap)}</b>.` +
        ` The smoothed curve starts when each job <b>ends</b> (Fabric reports a background operation at completion), so it is shifted by the job's duration, and keeps weighing on the capacity for 24 h after that.`
      : "No background job in this scenario.";
  }

  function renderStrip() {
    const c = $("strip"), w = c.clientWidth || 600;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr); c.height = Math.round(8 * dpr);
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, c.width, c.height);
    const colors = STATE_VARS.map(cssVar);
    const n = result.n, step = c.width / n;
    let i = 0;
    while (i < n) {
      const st = result.state[i]; let j = i;
      while (j < n && result.state[j] === st) j++;
      if (st) { ctx.fillStyle = colors[st]; ctx.fillRect(Math.floor(i * step), 0, Math.ceil((j - i) * step), c.height); }
      i = j;
    }
    if (play.t != null) {
      ctx.fillStyle = cssVar("--hover");
      ctx.fillRect(Math.ceil((play.t + 1) * step), 0, c.width, c.height);
      ctx.fillStyle = cssVar("--text");
      ctx.fillRect(Math.round((play.t + 0.5) * step) - dpr, 0, 2 * dpr, c.height);
    }
    // align strip with the chart area
    if (chart && chart.chartArea) {
      const area = chart.chartArea;
      const wrap = $("strip").parentElement;
      wrap.style.paddingLeft = (area.left + 6) + "px";
      wrap.style.paddingRight = (chart.width - area.right + 14) + "px";
    }
  }

  // ── Operations list ─────────────────────────────────────
  function opTotal(op) {
    const runs = op.repeatMin > 0 ? Math.max(1, Math.ceil((state.n / 2 - (((E.hhmmToMin(op.start) - E.hhmmToMin(state.start)) % 1440 + 1440) % 1440)) / op.repeatMin)) : 1;
    return (+op.cu || 0) * (+op.durationMin || 0) / 60 * runs; // CU-hours
  }
  function renderOps() {
    $("opsCount").textContent = state.ops.length || "";
    if (!state.ops.length) {
      $("opsList").innerHTML = `<div class="empty">No operation yet. Add one, or type CU·s values in the table below.</div>`;
      return;
    }
    $("opsList").innerHTML = state.ops.map((o) => `
      <div class="op ${o.enabled === false ? "off" : ""}" data-id="${o.id}">
        <input type="checkbox" data-f="enabled" ${o.enabled === false ? "" : "checked"} title="Include in simulation" />
        <input class="cell" data-f="name" value="${esc(o.name)}" placeholder="Operation name" />
        <button type="button" class="kind-pill ${o.kind === "background" ? "bg" : "int"}" data-kind="1" title="Click to switch type"><i class="dot"></i>${o.kind === "background" ? "Background" : "Interactive"}</button>
        <input class="cell" type="time" data-f="start" value="${esc(o.start)}" />
        <span class="unit-cell"><input class="cell num" type="number" min="0.5" step="0.5" data-f="durationMin" value="${o.durationMin}" /><em>min</em></span>
        <span class="unit-cell"><input class="cell num" type="number" min="0" step="any" data-f="cu" value="${o.cu}" /><em>CU</em></span>
        <span class="unit-cell"><input class="cell num" type="number" min="0" step="5" data-f="repeatMin" value="${o.repeatMin || ""}" placeholder="—" /><em>min</em></span>
        <span class="total" title="CU-hours over the horizon">${compact(opTotal(o))} CU·h</span>
        <button class="icon-btn del" data-del="${o.id}" title="Delete" aria-label="Delete">${ICON.x}</button>
      </div>`).join("");
  }

  function onOpsInput(e) {
    const row = e.target.closest(".op"); if (!row) return;
    const op = state.ops.find((o) => o.id === row.dataset.id); if (!op) return;
    const f = e.target.dataset.f; if (!f) return;
    if (f === "enabled") op.enabled = e.target.checked;
    else if (f === "name" || f === "kind" || f === "start") op[f] = e.target.value;
    else op[f] = e.target.value === "" ? 0 : +e.target.value;
    markCustom();
    if (f === "enabled") row.classList.toggle("off", !op.enabled);
    row.querySelector(".total").textContent = compact(opTotal(op)) + " CU·h";
    if (f !== "name") schedule(); else save();
  }

  // ── Pricing ─────────────────────────────────────────────
  function renderPricing() {
    const r = PRICES.regions.find((x) => x.id === state.region) || PRICES.regions[0];
    const cur = state.cur, s = state.sku;
    const rate = r.payg[cur];
    const hourly = rate * s, monthly = hourly * 730;
    const r1 = r.r1y[cur] != null ? (r.r1y[cur] * s) / 12 : null;
    const r3 = r.r3y[cur] != null ? (r.r3y[cur] * s) / 36 : null;
    const save1 = r1 != null ? 1 - r1 / monthly : null;
    const breakEven = r1 != null ? (r.r1y[cur] / (rate * 8760)) * 24 : null;
    const simHours = state.n / 120;
    const overCUh = result.summary.overageBilledCUs / 3600;
    const overCost = overCUh * rate * (PRICES.overageMultiplier || 3);
    const row = (l, sub, v, vsub) => `<div class="price-row"><div class="lbl">${l}${sub ? `<small>${sub}</small>` : ""}</div><div class="val">${v}${vsub ? `<small>${vsub}</small>` : ""}</div></div>`;

    let html =
      row(`Pay-as-you-go · F${s}`, "", money(monthly) + " /mo") +
      (r1 != null ? row("Reserved · 1 year", "", money(r1) + " /mo", `<span class="badge">−${Math.round(save1 * 100)}%</span>`) : row("Reserved · 1 year", "", "n/a")) +
      (r3 != null && Math.abs(r.r3y[cur] - 3 * r.r1y[cur]) >= 1 ? row("Reserved · 3 years", "", money(r3) + " /mo", `<span class="badge">−${Math.round((1 - r3 / monthly) * 100)}%</span>`) : "") +
      (breakEven != null ? row("Reservation pays off above", "", nf1.format(breakEven) + " h/day") : "") +
      (state.overage.on ? row(`Capacity overage · ${nf1.format(overCUh)} CU·h`, "", money(overCost, 2)) : "");

    if (recommended && recommended !== s) {
      const rm = rate * recommended * 730;
      const rr = r.r1y[cur] != null ? (r.r1y[cur] * recommended) / 12 : null;
      html += `<div class="price-sep">Recommended F${recommended}</div>` +
        row("Pay-as-you-go", "", money(rm) + " /mo") +
        (rr != null ? row("Reserved · 1 year", "", money(rr) + " /mo") : "");
    }
    $("pricing").innerHTML = html;
    $("priceSource").textContent = "";
    $("pricing").title = `${r.name} · list prices of ${PRICES.retrievedAt}, excl. VAT`;
  }

  // ── Matrix ──────────────────────────────────────────────
  let highlight = -1;
  const ROWS = [
    { label: "Interactive input", input: "i", key: "demandInter", group: true },
    { label: "Background input", input: "b", key: "demandBack" },
    { label: "Rejected", get: (r, i) => r.rejectedInter[i] + r.rejectedBack[i], cls: (v) => (v > 0 ? "hot" : ""), when: () => result.summary.rejectedOps > 0 },
    { label: "Interactive smoothed", key: "smoothedInter", group: true, detail: true },
    { label: "Background smoothed", key: "smoothedBack", detail: true },
    { label: "Total smoothed", key: "total", group: true },
    { label: "Capacity", get: (r) => r.cap, detail: true },
    { label: "Utilization", key: "util", pct: true },
    { label: "Overage added", key: "add", group: true, detail: true },
    { label: "Burndown", key: "burndown", detail: true },
    { label: "Carryforward", key: "carry", group: true },
    { label: "Capacity overage paid", key: "overageBilled", when: () => state.overage.on, detail: true },
    { label: "Interactive delay %", key: "delayPct", pct: true, group: true },
    { label: "Interactive rejection %", key: "intRejectPct", pct: true },
    { label: "Background rejection %", key: "bgRejectPct", pct: true },
    { label: "Surge protection", get: (r, i) => r.surgeActive[i], flag: true, when: () => state.surge.on },
    { label: "Status", status: true },
  ];

  function renderMatrix() {
    $("tableBody").hidden = !state.tableOpen;
    $("tableToggle").innerHTML = ICON.next + "Timepoints";
    $("tableToggle").setAttribute("aria-expanded", String(!!state.tableOpen));
    $("allRows").checked = !!state.allRows;
    $("tableTools").hidden = !state.tableOpen;
    if (!state.tableOpen) return;
    const n = result.n, pages = Math.ceil(n / PAGE);
    state.page = Math.max(0, Math.min(pages - 1, state.page || 0));
    const a = state.page * PAGE, b = Math.min(n, a + PAGE);
    const nOv = Object.keys(state.manual.i).length + Object.keys(state.manual.b).length;
    $("resetOv").hidden = !nOv;
    $("resetOv").textContent = `Reset ${nOv} edited value${nOv > 1 ? "s" : ""}`;
    $("pgLabel").textContent = `${timeLabel(a)} – ${timeLabel(b - 1, true)}  ·  ${state.page + 1}/${pages}`;
    $("pgFirst").disabled = $("pgPrev").disabled = state.page === 0;
    $("pgLast").disabled = $("pgNext").disabled = state.page >= pages - 1;

    let html = "<thead><tr><th>Metric</th>";
    for (let i = a; i < b; i++) html += `<th class="${i === highlight ? "hl" : ""}">${timeLabel(i, true)}</th>`;
    html += "</tr></thead><tbody>";
    for (const row of ROWS) {
      if (row.when && !row.when()) continue;
      if (row.detail && !state.allRows) continue;
      html += `<tr class="${row.group ? "group-start" : ""} ${row.input ? "row-input" : ""}"><th>${row.label}</th>`;
      for (let i = a; i < b; i++) {
        const hl = i === highlight ? " hl" : "";
        if (row.input) {
          const ov = state.manual[row.input][i] != null;
          const v = result[row.key][i];
          html += `<td class="${hl}"><input class="${ov ? "ov" : ""}" data-m="${row.input}" data-i="${i}" inputmode="decimal" value="${v ? +v.toFixed(1) : ""}" title="${ov ? "Edited value — clear it to get the scenario value back" : "Value from the operations — type to override"}" /></td>`;
        } else if (row.status) {
          const st = result.state[i];
          html += `<td class="${hl}">${st ? `<span class="st" style="color:var(${STATE_VARS[st]})"><i class="dot" style="background:var(${STATE_VARS[st]})"></i>${STATE_SHORT[st]}</span>` : ""}</td>`;
        } else {
          const v = row.get ? row.get(result, i) : result[row.key][i];
          let cls = row.cls ? row.cls(v) : "";
          let txt;
          if (row.flag) txt = v ? "Active" : "";
          else if (row.pct) { txt = v ? pct(v) : ""; if (v > 1) cls = "hot"; else if (v > 0.8) cls = "warm"; }
          else txt = v ? compact(v) : "";
          html += `<td class="${cls}${hl}">${txt}</td>`;
        }
      }
      html += "</tr>";
    }
    $("matrix").innerHTML = html + "</tbody>";
  }

  // ── Render orchestration ────────────────────────────────
  let timer;
  function schedule(opts) {
    clearTimeout(timer);
    timer = setTimeout(() => renderAll(opts), 60);
  }
  function renderAll(opts) {
    opts = opts || {};
    if (play.t != null) { play.playing = false; cancelAnimationFrame(play.raf); play.t = null; play.futI = null; play.done = -1; }
    run();
    renderCapInfo();
    renderSummary();
    buildTimeline();
    renderChart();
    renderPricing();
    if (opts.ops) renderOps();
    if (!opts.keepMatrix) renderMatrix();
    else refreshMatrixValues();
    save();
  }
  // refresh the computed cells without destroying the input the user is typing in
  function refreshMatrixValues() {
    const focused = document.activeElement;
    if (!focused || !focused.dataset || !focused.dataset.m) return renderMatrix();
    const key = focused.dataset.m + ":" + focused.dataset.i;
    const caret = focused.selectionStart, typed = focused.value;
    renderMatrix();
    const [m, i] = key.split(":");
    const el = document.querySelector(`#matrix input[data-m="${m}"][data-i="${i}"]`);
    if (el) { el.value = typed; el.focus(); try { el.setSelectionRange(caret, caret); } catch (e) { /* number inputs */ } }
  }

  function markCustom() {
    if (state.preset !== "custom") { state.preset = "custom"; state.name = (state.name || "Scenario") + " (edited)"; }
    $("preset").value = "custom";
  }

  // ── Events ──────────────────────────────────────────────
  function bind() {
    $("preset").addEventListener("change", (e) => {
      state = fromPreset(e.target.value, { region: state.region, tab: state.tab, tableOpen: state.tableOpen, allRows: state.allRows });
      history.replaceState(null, "", location.pathname + location.search);
      syncControls(); renderAll({ ops: true });
    });
    $("sku").addEventListener("change", (e) => { state.sku = +e.target.value; markCustom(); renderAll(); });
    $("startTime").addEventListener("change", (e) => { state.start = e.target.value || "00:00"; markCustom(); renderAll({ ops: true }); });
    $("horizon").addEventListener("click", (e) => {
      const v = +e.target.dataset.v; if (!v || v === state.n) return;
      state.n = v; state.page = 0; setSegmented("horizon", String(v)); markCustom(); renderAll({ ops: true });
    });
    $("optAdaptive").addEventListener("change", (e) => { state.smoothing = e.target.checked ? "adaptive" : "min"; renderAll(); });
    $("optThrottle").addEventListener("change", (e) => { state.throttle = e.target.checked; renderAll(); });
    $("optSurge").addEventListener("change", (e) => { state.surge.on = e.target.checked; syncControls(); renderAll(); });
    $("surgeReject").addEventListener("input", (e) => { state.surge.reject = Math.max(1, Math.min(100, +e.target.value || 80)); schedule(); });
    $("surgeRecover").addEventListener("input", (e) => { state.surge.recover = Math.max(1, Math.min(100, +e.target.value || 60)); schedule(); });
    $("optOverage").addEventListener("change", (e) => { state.overage.on = e.target.checked; syncControls(); renderAll(); });
    $("overageLimit").addEventListener("input", (e) => { state.overage.limit = Math.max(0, +e.target.value || 0); schedule(); });
    $("region").addEventListener("change", (e) => { state.region = e.target.value; renderPricing(); save(); });
    $("tlList").addEventListener("click", (e) => {
      const li = e.target.closest("[data-tp]"); if (!li) return;
      if (play.playing) stopPlay(false);
      play.t = +li.dataset.tp; play.shown = +li.dataset.k;
      applyPlayback();
    });
    $("playBtn").addEventListener("click", () => (play.playing ? stopPlay(false) : startPlay()));
    $("scrub").addEventListener("input", (e) => {
      if (play.playing) stopPlay(false);
      const v = +e.target.value;
      play.t = v >= result.n - 1 ? null : v;
      applyPlayback();
    });
    document.addEventListener("keydown", (e) => {
      if (e.code === "Space" && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) {
        e.preventDefault(); play.playing ? stopPlay(false) : startPlay();
      }
    });
    $("optRaw").addEventListener("change", (e) => { state.showRaw = e.target.checked; renderChart(); save(); });
    $("chartTabs").addEventListener("click", (e) => {
      const t = e.target.dataset.tab; if (!t) return;
      state.tab = t; syncControls(); renderChart(); save();
    });

    $("summary").addEventListener("click", (e) => {
      const ap = e.target.closest("[data-apply-sku]");
      if (ap) { state.sku = +ap.dataset.applySku; markCustom(); syncControls(); renderAll(); return; }
      const m = e.target.closest(".meter");
      if (m) { state.tab = m.dataset.tab; syncControls(); renderChart(); save(); $("chart").scrollIntoView({ behavior: "smooth", block: "center" }); }
    });
    $("opsList").addEventListener("input", onOpsInput);
    $("opsList").addEventListener("change", (e) => { if (e.target.type === "checkbox" || e.target.tagName === "SELECT") onOpsInput(e); });
    $("opsList").addEventListener("click", (e) => {
      const pill = e.target.closest("[data-kind]");
      if (pill) {
        const op = state.ops.find((o) => o.id === pill.closest(".op").dataset.id);
        op.kind = op.kind === "background" ? "interactive" : "background";
        markCustom(); renderAll({ ops: true }); return;
      }
      const delBtn = e.target.closest("[data-del]"); const id = delBtn && delBtn.dataset.del; if (!id) return;
      state.ops = state.ops.filter((o) => o.id !== id); markCustom(); renderAll({ ops: true });
    });
    $("addOpBtn").addEventListener("click", () => {
      state.ops.push({ id: newId(), enabled: true, name: "New operation", kind: "interactive", start: state.start, durationMin: 10, cu: Math.max(1, state.sku / 2), repeatMin: 0 });
      markCustom(); renderAll({ ops: true });
      const rows = $("opsList").querySelectorAll(".op .cell[data-f=name]");
      const last = rows[rows.length - 1]; if (last) { last.focus(); last.select(); }
    });

    $("matrix").addEventListener("input", (e) => {
      const m = e.target.dataset.m; if (!m) return;
      const i = +e.target.dataset.i, s = e.target.value.replace(",", ".").trim();
      if (s === "" || !isFinite(+s)) delete state.manual[m][i]; else state.manual[m][i] = +s;
      markCustom(); schedule({ keepMatrix: true });
    });
    // leaving a cell shows the value actually used (scenario value when cleared)
    $("matrix").addEventListener("change", (e) => { if (e.target.dataset.m) setTimeout(renderMatrix, 80); });
    $("resetOv").addEventListener("click", () => { state.manual = { i: {}, b: {} }; renderAll(); });
    $("pgFirst").addEventListener("click", () => { state.page = 0; renderMatrix(); });
    $("pgPrev").addEventListener("click", () => { state.page--; renderMatrix(); });
    $("pgNext").addEventListener("click", () => { state.page++; renderMatrix(); });
    $("pgLast").addEventListener("click", () => { state.page = 1e9; renderMatrix(); });

    $("shareBtn").addEventListener("click", async () => {
      const url = location.origin + location.pathname + "#s=" + encode(state);
      history.replaceState(null, "", url);
      try { await navigator.clipboard.writeText(url); toast("Link copied to clipboard"); }
      catch (e) { toast("Link is in the address bar"); }
    });
    $("csvBtn").addEventListener("click", exportCsv);
    $("tableToggle").addEventListener("click", () => { state.tableOpen = !state.tableOpen; renderMatrix(); save(); });
    $("allRows").addEventListener("change", (e) => { state.allRows = e.target.checked; renderMatrix(); save(); });
    $("menuBtn").addEventListener("click", () => $("sidebar").classList.toggle("open"));
    window.addEventListener("resize", () => { clearTimeout(timer); timer = setTimeout(renderStrip, 100); });
    window.addEventListener("hashchange", () => {
      if (/s=/.test(location.hash)) { state = loadState(); syncControls(); renderAll({ ops: true }); }
    });
  }

  function exportCsv() {
    const r = result, cols = [
      ["time", (i) => timeLabel(i, true)],
      ["interactive_demand_cus", (i) => r.demandInter[i]], ["background_demand_cus", (i) => r.demandBack[i]],
      ["rejected_cus", (i) => r.rejectedInter[i] + r.rejectedBack[i]],
      ["interactive_smoothed_cus", (i) => r.smoothedInter[i]], ["background_smoothed_cus", (i) => r.smoothedBack[i]],
      ["total_smoothed_cus", (i) => r.total[i]], ["capacity_cus", () => r.cap], ["utilization", (i) => r.util[i]],
      ["overage_added_cus", (i) => r.add[i]], ["burndown_cus", (i) => r.burndown[i]], ["carryforward_cus", (i) => r.carry[i]],
      ["overage_billed_cus", (i) => r.overageBilled[i]],
      ["interactive_delay_pct", (i) => r.delayPct[i]], ["interactive_rejection_pct", (i) => r.intRejectPct[i]],
      ["background_rejection_pct", (i) => r.bgRejectPct[i]], ["status", (i) => STATE_NAMES[r.state[i]]],
    ];
    const fmt = (v) => (typeof v === "number" ? +v.toFixed(4) : `"${String(v).replace(/"/g, '""')}"`);
    const lines = [cols.map((c) => c[0]).join(",")];
    for (let i = 0; i < r.n; i++) lines.push(cols.map((c) => fmt(c[1](i))).join(","));
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `fabric-capacity-F${state.sku}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  let toastTimer;
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.add("on");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 1800);
  }

  // ── Boot ────────────────────────────────────────────────
  fillStatic();
  paintIcons();
  syncControls();
  bind();
  renderAll({ ops: true });
})();
