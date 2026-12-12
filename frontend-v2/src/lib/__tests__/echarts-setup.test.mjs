import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ensureEChartsRegistered, echarts } from "../echarts-setup.ts";

describe("echarts-setup", () => {
  it("registers tree-shaken ECharts core modules idempotently", () => {
    const first = ensureEChartsRegistered();
    const second = ensureEChartsRegistered();
    assert.equal(first, echarts);
    assert.equal(second, echarts);
    assert.equal(typeof echarts.init, "function");
    assert.equal(typeof echarts.use, "function");
  });
});
