// Run with: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const E = require("../assets/engine.js");
const P = require("../assets/prices.js");

const zeros = (n) => new Float64Array(n);
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("idle capacity stays OK", () => {
  const r = E.simulate({ sku: 2, n: 120, inter: zeros(120), back: zeros(120) });
  assert.equal(r.summary.worstState, E.STATE.OK);
  assert.equal(r.summary.peakUtil, 0);
});

test("background job is smoothed over 24 h", () => {
  const n = 100, back = zeros(n);
  back[0] = 2880 * 60; // F2 cap per tp = 60 CU-s -> exactly 100 % for 24 h
  const r = E.simulate({ sku: 2, n, inter: zeros(n), back });
  close(r.smoothedBack[0], 60);
  close(r.smoothedBack[99], 60);
  close(r.util[50], 1);
  // committed usage for the next 24 h ~ 100 % -> not above, no rejection
  assert.ok(r.bgRejectPct[0] <= 1 + 1e-9);
  assert.notEqual(r.state[10], E.STATE.BG_REJECT);
});

test("interactive op is smoothed over 5 minutes (10 timepoints)", () => {
  const n = 40, inter = zeros(n);
  inter[0] = 600;
  const r = E.simulate({ sku: 64, n, inter, back: zeros(n) });
  close(r.smoothedInter[0], 60);
  close(r.smoothedInter[9], 60);
  close(r.smoothedInter[10], 0);
});

test("adaptive smoothing stretches heavy interactive ops up to 64 minutes", () => {
  const n = 200, inter = zeros(n);
  inter[0] = 60 * 50; // F2: 50 timepoints of capacity
  const r = E.simulate({ sku: 2, n, inter, back: zeros(n), options: { interSmoothing: "adaptive" } });
  close(r.smoothedInter[49], 60);
  close(r.smoothedInter[50], 0);
  assert.equal(r.summary.maxCarry, 0);
});

test("carryforward is created, burnt down and conserved", () => {
  const n = 200, inter = zeros(n);
  for (let i = 0; i < 20; i++) inter[i] = 120; // 200 % of F2 for 10 minutes
  const r = E.simulate({ sku: 2, n, inter, back: zeros(n) });
  const add = r.add.reduce((a, b) => a + b, 0);
  const burn = r.burndown.reduce((a, b) => a + b, 0);
  close(add - burn, r.carry[n - 1]);
  assert.ok(r.summary.maxCarry > 0);
  assert.equal(r.carry[n - 1], 0);
});

test("10 min of future capacity -> delay; 60 min -> interactive rejection", () => {
  const n = 400, inter = zeros(n);
  // 30 minutes at 400 % on F2 => carry grows by 3 tp of capacity per tp
  for (let i = 0; i < 60; i++) inter[i] = 240;
  const r = E.simulate({ sku: 2, n, inter, back: zeros(n), options: { applyThrottling: false } });
  assert.ok(r.summary.tpByState[E.STATE.DELAY] > 0);
  assert.ok(r.summary.tpByState[E.STATE.INT_REJECT] > 0);
  // states are ordered: delay appears before rejection
  const firstDelay = r.state.indexOf(E.STATE.DELAY);
  const firstRej = r.state.indexOf(E.STATE.INT_REJECT);
  assert.ok(firstDelay < firstRej);
});

test("interactive rejection drops new interactive ops but not background ones", () => {
  const n = 300, inter = zeros(n), back = zeros(n);
  for (let i = 0; i < 100; i++) inter[i] = 300;
  back[150] = 100;
  const r = E.simulate({ sku: 2, n, inter, back });
  assert.ok(r.summary.rejectedOps > 0);
  assert.equal(r.rejectedBack[150], 0);
});

test("more than 24 h of capacity consumed -> background rejection", () => {
  const n = 50, back = zeros(n);
  back[0] = 2880 * 60 * 1.3;
  back[10] = 1000;
  const r = E.simulate({ sku: 2, n, inter: zeros(n), back });
  assert.equal(r.state[0], E.STATE.BG_REJECT);
  assert.equal(r.rejectedBack[10], 1000);
});

test("surge protection rejects background work before the 24 h limit", () => {
  const n = 50, back = zeros(n);
  back[0] = 2880 * 60 * 0.85;
  back[10] = 1000;
  const r = E.simulate({ sku: 2, n, inter: zeros(n), back, options: { surge: { enabled: true, reject: 80, recover: 60 } } });
  assert.equal(r.surgeActive[0], 1);
  assert.equal(r.rejectedBack[10], 1000);
});

test("capacity overage pays the carryforward instead of throttling", () => {
  const n = 300, inter = zeros(n);
  for (let i = 0; i < 100; i++) inter[i] = 300;
  const r = E.simulate({ sku: 2, n, inter, back: zeros(n), options: { overage: { enabled: true, limitCUh: 0 } } });
  assert.equal(r.summary.rejectedOps, 0);
  assert.ok(r.summary.overageBilledCUs > 0);
  assert.equal(r.summary.tpByState[E.STATE.INT_REJECT], 0);
});

test("operations are converted to inputs", () => {
  const { inter, back } = E.opsToInputs([
    { kind: "background", start: "10:00", durationMin: 10, cu: 4 },
    { kind: "interactive", start: "10:05", durationMin: 1, cu: 2, repeatMin: 10 },
  ], "10:00", 60);
  close(back[19], 4 * 600);
  close(E.opsToInputs([{ kind: "background", start: "10:00", durationMin: 10, cu: 4 }], "10:00", 60).backRuntime[5], 4 * 30);
  close(inter[10], 60);
  close(inter[11], 60);
  close(inter[30], 60);
  close(inter[12], 0);
});

test("recommendation finds the smallest SKU without throttling", () => {
  const n = 200, inter = zeros(n);
  for (let i = 0; i < 40; i++) inter[i] = 30 * 20; // 20 CU of interactive load
  const sku = E.recommendSku({ n, inter, back: zeros(n) });
  assert.ok([16, 32].includes(sku), `got F${sku}`);
});

test("price snapshot matches public list prices", () => {
  const fr = P.regions.find((r) => r.id === "francecentral");
  close(fr.payg.EUR, 0.1823);                      // EUR per CU-hour
  close(64 * fr.r1y.EUR / 12, 5065.71, 0.01);      // F64 1-year reservation per month
  assert.equal(P.regions[0].id, "francecentral");
  assert.ok(P.regions.length >= 15 && P.regions.every((r) => r.r1y || r.payg));
});
