/*
 * Fabric capacity simulation engine — pure functions, no DOM.
 * Works in the browser (window.FabricEngine) and in Node (module.exports).
 *
 * Model (see https://learn.microsoft.com/fabric/enterprise/throttling):
 *  - Time is split in 30-second timepoints. Capacity per timepoint = SKU CUs x 30 CU-seconds.
 *  - Background operations are smoothed evenly over the next 24 h (2,880 timepoints),
 *    starting at the timepoint where they are reported.
 *  - Interactive operations are smoothed over at least 5 minutes (10 timepoints), and up to
 *    64 minutes for heavy operations (approximated here: the window grows until each timepoint
 *    receives at most one timepoint of capacity).
 *  - When smoothed usage exceeds capacity, the excess becomes carryforward (overage) and is
 *    burnt down later with idle capacity.
 *  - Throttling is driven by future capacity already consumed:
 *      window% = (carryforward + smoothed usage already committed to the window) / capacity of the window
 *    10 min > 100 %  -> interactive delay (20 s)
 *    60 min > 100 %  -> interactive rejection
 *    24 h   > 100 %  -> background rejection (all new requests rejected)
 *  - Optional: surge protection (background rejection when the 24 h background % reaches a
 *    threshold, until it falls under the recovery threshold) and capacity overage (carryforward is
 *    paid off at 3x pay-as-you-go instead of throttling, within a rolling 24 h CU-hour limit).
 */
(function (root) {
  "use strict";

  const TP_SECONDS = 30;
  const W10 = 20;     // 10 minutes in timepoints
  const W60 = 120;    // 60 minutes
  const W24 = 2880;   // 24 hours
  const INTER_MIN = 10;   // 5 minutes
  const INTER_MAX = 128;  // 64 minutes

  const SKUS = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192];

  const STATE = { OK: 0, OVERAGE: 1, DELAY: 2, INT_REJECT: 3, BG_REJECT: 4 };
  const STATE_LABELS = ["", "Overage protection", "Interactive delay", "Interactive rejection", "Background rejection"];

  function interactiveWindow(value, cap, mode) {
    if (mode !== "adaptive") return INTER_MIN;
    return Math.max(INTER_MIN, Math.min(INTER_MAX, Math.ceil(value / cap)));
  }

  /**
   * @param {object} p
   * @param {number} p.sku            capacity units (2..8192)
   * @param {number} p.n              number of 30 s timepoints
   * @param {ArrayLike<number>} p.inter  interactive CU-seconds reported per timepoint
   * @param {ArrayLike<number>} p.back   background CU-seconds reported per timepoint
   * @param {object} [p.options]
   */
  function simulate(p) {
    const n = Math.max(1, p.n | 0);
    const sku = +p.sku || 2;
    const o = Object.assign({
      interSmoothing: "min",      // "min" (5 min) | "adaptive" (5–64 min)
      applyThrottling: true,      // reject new operations while throttled
      surge: { enabled: false, reject: 80, recover: 60 },
      overage: { enabled: false, limitCUh: 0 }, // 0 = no limit
    }, p.options || {});
    const cap = sku * TP_SECONDS;
    const L = n + W24 + 2;

    const lvlI = new Float64Array(L);   // smoothed interactive CU-s landing on each timepoint
    const lvlB = new Float64Array(L);   // smoothed background CU-s landing on each timepoint

    const out = {
      n, sku, cap,
      demandInter: new Float64Array(n), demandBack: new Float64Array(n),
      acceptedInter: new Float64Array(n), acceptedBack: new Float64Array(n),
      rejectedInter: new Float64Array(n), rejectedBack: new Float64Array(n),
      smoothedInter: new Float64Array(n), smoothedBack: new Float64Array(n),
      total: new Float64Array(n), util: new Float64Array(n),
      add: new Float64Array(n), burndown: new Float64Array(n), carry: new Float64Array(n),
      delayPct: new Float64Array(n), intRejectPct: new Float64Array(n), bgRejectPct: new Float64Array(n),
      state: new Uint8Array(n), surgeActive: new Uint8Array(n), overageBilled: new Float64Array(n),
    };

    // Rolling sums of the levels over the windows (i, i+W], from operations already accepted.
    let s10 = 0, s60 = 0, s24 = 0;
    let carry = 0, prevState = STATE.OK, surge = false;
    const billedQueue = []; // [timepoint, CU-s] for the rolling 24 h overage limit
    let billed24 = 0;

    function addOp(i, value, w, lvl) {
      const per = value / w;
      const end = Math.min(L - 1, i + w - 1);
      for (let k = i; k <= end; k++) lvl[k] += per;
      // contribution to windows (i, i+W]
      const after = Math.max(0, end - i); // timepoints of the op strictly after i
      s10 += per * Math.min(after, W10);
      s60 += per * Math.min(after, W60);
      s24 += per * Math.min(after, W24);
    }

    for (let i = 0; i < n; i++) {
      // slide windows from (i-1, i-1+W] to (i, i+W] using the levels known so far
      if (i > 0) {
        const cur = lvlI[i] + lvlB[i];
        s10 += lvlI[i + W10] + lvlB[i + W10] - cur;
        s60 += lvlI[i + W60] + lvlB[i + W60] - cur;
        s24 += lvlI[i + W24] + lvlB[i + W24] - cur;
      }

      const dI = Math.max(0, +p.inter[i] || 0);
      const dB = Math.max(0, +p.back[i] || 0);
      out.demandInter[i] = dI; out.demandBack[i] = dB;

      // admission control, based on the state at the end of the previous timepoint
      let okI = true, okB = true;
      if (o.applyThrottling) {
        if (prevState >= STATE.INT_REJECT) okI = false;
        if (prevState >= STATE.BG_REJECT || (i > 0 && out.surgeActive[i - 1])) okB = false;
      }
      if (dI > 0) {
        if (okI) { addOp(i, dI, interactiveWindow(dI, cap, o.interSmoothing), lvlI); out.acceptedInter[i] = dI; }
        else out.rejectedInter[i] = dI;
      }
      if (dB > 0) {
        if (okB) { addOp(i, dB, W24, lvlB); out.acceptedBack[i] = dB; }
        else out.rejectedBack[i] = dB;
      }

      // ledger
      const used = lvlI[i] + lvlB[i];
      out.smoothedInter[i] = lvlI[i];
      out.smoothedBack[i] = lvlB[i];
      out.total[i] = used;
      out.util[i] = used / cap;
      if (used > cap) {
        out.add[i] = used - cap;
        carry += used - cap;
      } else if (carry > 0) {
        const burn = Math.min(carry, cap - used);
        out.burndown[i] = burn;
        carry -= burn;
      }

      let d10 = (carry + s10) / (cap * W10);

      // capacity overage: pay off the carryforward instead of throttling
      if (o.overage && o.overage.enabled && d10 > 1 && carry > 0) {
        while (billedQueue.length && billedQueue[0][0] <= i - W24) billed24 -= billedQueue.shift()[1];
        const limit = (+o.overage.limitCUh || 0) * 3600;
        const allowed = limit > 0 ? Math.max(0, limit - billed24) : Infinity;
        const pay = Math.min(carry, allowed);
        if (pay > 0) {
          out.overageBilled[i] = pay;
          billedQueue.push([i, pay]);
          billed24 += pay;
          carry -= pay;
          d10 = (carry + s10) / (cap * W10);
        }
      }

      const r60 = (carry + s60) / (cap * W60);
      const b24 = (carry + s24) / (cap * W24);
      out.carry[i] = carry;
      out.delayPct[i] = d10;
      out.intRejectPct[i] = r60;
      out.bgRejectPct[i] = b24;

      let st = STATE.OK;
      if (b24 > 1) st = STATE.BG_REJECT;
      else if (r60 > 1) st = STATE.INT_REJECT;
      else if (d10 > 1) st = STATE.DELAY;
      else if (carry > 1e-9) st = STATE.OVERAGE;
      out.state[i] = st;
      prevState = st;

      if (o.surge && o.surge.enabled) {
        const pct = b24 * 100;
        if (!surge && pct >= +o.surge.reject) surge = true;
        else if (surge && pct < +o.surge.recover) surge = false;
        out.surgeActive[i] = surge ? 1 : 0;
      }
    }

    out.summary = summarize(out);
    return out;
  }

  function maxOf(a) { let m = 0; for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]; return m; }
  function sumOf(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }
  function countNZ(a) { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] > 0) c++; return c; }

  function summarize(r) {
    const tpByState = [0, 0, 0, 0, 0];
    for (let i = 0; i < r.n; i++) tpByState[r.state[i]]++;
    const last = r.n - 1;
    // minimum time to recover = (% - 100) / 100 x window (Capacity Metrics app formula)
    const recovery = Math.max(
      0,
      (r.delayPct[last] - 1) * 10,
      (r.intRejectPct[last] - 1) * 60,
      (r.bgRejectPct[last] - 1) * 1440
    );
    return {
      peakUtil: maxOf(r.util),
      peakDelay: maxOf(r.delayPct),
      peakIntReject: maxOf(r.intRejectPct),
      peakBgReject: maxOf(r.bgRejectPct),
      maxCarry: maxOf(r.carry),
      demand: sumOf(r.demandInter) + sumOf(r.demandBack),
      rejected: sumOf(r.rejectedInter) + sumOf(r.rejectedBack),
      rejectedOps: countNZ(r.rejectedInter) + countNZ(r.rejectedBack),
      overageBilledCUs: sumOf(r.overageBilled),
      tpByState,
      worstState: tpByState[4] ? 4 : tpByState[3] ? 3 : tpByState[2] ? 2 : tpByState[1] ? 1 : 0,
      endCarry: r.carry[last],
      recoveryMinutes: recovery,
    };
  }

  /** Smallest SKU for which the demand never triggers throttling (delay included). */
  function recommendSku(p) {
    for (const sku of SKUS) {
      const r = simulate(Object.assign({}, p, {
        sku,
        options: Object.assign({}, p.options, { applyThrottling: false, overage: { enabled: false } }),
      }));
      if (r.summary.peakDelay <= 1 && r.summary.peakIntReject <= 1 && r.summary.peakBgReject <= 1) return sku;
    }
    return null;
  }

  /**
   * Turn a list of operations into per-timepoint CU-second inputs.
   * op = { kind: "interactive" | "background", start: "HH:MM", durationMin, cu, repeatMin }
   *  - interactive: a stream of short queries, spread over its duration (cu x 30 CU-s per timepoint)
   *  - background : one job of cu x duration CU-s, reported when it completes
   */
  function opsToInputs(ops, startHHMM, n) {
    const inter = new Float64Array(n), back = new Float64Array(n);
    const backRuntime = new Float64Array(n); // background consumption while the job runs (no smoothing)
    const events = []; // { tp, kind, name, cus } — background completions and interactive starts
    const t0 = hhmmToMin(startHHMM);
    for (const op of ops || []) {
      if (op.enabled === false) continue;
      const cu = Math.max(0, +op.cu || 0);
      const dur = Math.max(0.5, +op.durationMin || 0);
      if (!cu) continue;
      const rep = Math.max(0, +op.repeatMin || 0);
      let rel = ((hhmmToMin(op.start) - t0) % 1440 + 1440) % 1440; // minutes after the simulation start
      let guard = 0;
      while (rel * 2 < n && guard++ < 10000) {
        const startTp = Math.floor(rel * 2);
        const durTp = Math.max(1, Math.round(dur * 2));
        if (op.kind === "background") {
          const endTp = startTp + durTp - 1;
          if (endTp < n) { back[endTp] += cu * dur * 60; events.push({ tp: endTp, kind: "background", name: op.name || "Background job", cus: cu * dur * 60 }); }
          for (let k = startTp; k < Math.min(n, startTp + durTp); k++) backRuntime[k] += (cu * dur * 60) / durTp;
        } else {
          if (startTp < n) events.push({ tp: startTp, kind: "interactive", name: op.name || "Interactive load", cu });
          for (let k = startTp; k < Math.min(n, startTp + durTp); k++) inter[k] += cu * TP_SECONDS;
        }
        if (!rep) break;
        rel += rep;
      }
    }
    events.sort((a, b) => a.tp - b.tp);
    return { inter, back, backRuntime, events };
  }

  function hhmmToMin(s) {
    const [h, m] = String(s || "0:0").split(":").map(Number);
    return ((h || 0) * 60 + (m || 0)) % 1440;
  }

  const api = {
    TP_SECONDS, W10, W60, W24, INTER_MIN, INTER_MAX, SKUS, STATE, STATE_LABELS,
    simulate, recommendSku, opsToInputs, hhmmToMin, interactiveWindow,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FabricEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
