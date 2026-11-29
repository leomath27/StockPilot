import { test } from "node:test";
import assert from "node:assert/strict";
import { RiskEngine } from "../lib/engines/risk-engine";

const d = (iso: string) => new Date(iso);
const NOW = d("2026-11-25T15:00:00Z");

test("sector cap blocks a trade that pushes a sector over the limit", () => {
  const r = new RiskEngine("BALANCED"); // maxSectorPct 25
  const holdings = [{ sector: "Tech", marketValue: 20_000 }, { sector: "Energy", marketValue: 5_000 }];
  const ok = r.sectorExposureOk(holdings, "Tech", 4_000, 100_000);
  assert.equal(ok.ok, true);
  assert.ok(Math.abs(ok.pctAfter - 24) < 1e-9);
  const bad = r.sectorExposureOk(holdings, "Tech", 6_000, 100_000);
  assert.equal(bad.ok, false);
  assert.match(bad.reason!, /Tech/);
});

test("sector cap ignores unknown sector and empty portfolio", () => {
  const r = new RiskEngine("DEFENSIVE");
  assert.equal(r.sectorExposureOk([], null, 1e9, 100).ok, true);
  assert.equal(r.sectorExposureOk([], "Tech", 1e9, 0).ok, true);
});

test("sector cap respects overrides", () => {
  const r = new RiskEngine("BALANCED", { maxSectorPct: 50 });
  assert.equal(r.sectorExposureOk([], "Tech", 40_000, 100_000).ok, true);
});

test("daily loss lockout triggers at the mode threshold", () => {
  const r = new RiskEngine("BALANCED"); // 3%
  const hist = [
    { at: d("2026-11-24T20:00:00Z"), value: 100_000 },
    { at: d("2026-11-25T14:00:00Z"), value: 96_500 },
  ];
  const res = r.lockout(hist, NOW);
  assert.equal(res.locked, true);
  assert.match(res.reason!, /Daily loss/);
});

test("no lockout for small intraday loss", () => {
  const r = new RiskEngine("BALANCED");
  const hist = [
    { at: d("2026-11-24T20:00:00Z"), value: 100_000 },
    { at: d("2026-11-25T14:00:00Z"), value: 99_000 },
  ];
  assert.equal(r.lockout(hist, NOW).locked, false);
});

test("weekly drawdown lockout from the trailing peak", () => {
  const r = new RiskEngine("DEFENSIVE"); // 2% daily, 6% weekly
  const hist = [
    { at: d("2026-11-20T20:00:00Z"), value: 110_000 },
    { at: d("2026-11-24T20:00:00Z"), value: 103_000 },
    { at: d("2026-11-25T14:00:00Z"), value: 102_900 },
  ];
  const res = r.lockout(hist, NOW);
  assert.equal(res.locked, true);
  assert.match(res.reason!, /Weekly drawdown/);
});

test("peaks older than a week are ignored", () => {
  const r = new RiskEngine("DEFENSIVE");
  const hist = [
    { at: d("2026-11-01T20:00:00Z"), value: 200_000 },
    { at: d("2026-11-24T20:00:00Z"), value: 100_000 },
    { at: d("2026-11-25T14:00:00Z"), value: 100_000 },
  ];
  assert.equal(r.lockout(hist, NOW).locked, false);
});

test("insufficient history never locks; input order does not matter", () => {
  const r = new RiskEngine("AGGRESSIVE");
  assert.equal(r.lockout([], NOW).locked, false);
  assert.equal(r.lockout([{ at: NOW, value: 1 }], NOW).locked, false);
  const shuffled = [
    { at: d("2026-11-25T14:00:00Z"), value: 90_000 },
    { at: d("2026-11-24T20:00:00Z"), value: 100_000 },
  ];
  assert.equal(r.lockout(shuffled, NOW).locked, true); // 10% >= 6%
});
