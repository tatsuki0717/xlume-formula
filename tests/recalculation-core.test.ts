import { describe, expect, it } from "vitest";
import { Workbook } from "../src/model/workbook.js";
import { num } from "../src/model/value.js";

function scalar(value: unknown): unknown {
  if (value && typeof value === "object" && "kind" in value) {
    const v = value as { kind: string; value?: unknown; code?: string };
    return v.kind === "error" ? v.code : v.value;
  }
  return value;
}

describe("workbook recalculation core", () => {
  it("recalculates volatile dependents once per workbook change", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 0, "=RAND()");
    wb.setFormula(sheet, 1, 0, "=A1+1");
    wb.setValue(sheet, 0, 2, num(123));
    const a = scalar(wb.getValue(sheet, 0, 0)) as number;
    const b = scalar(wb.getValue(sheet, 1, 0)) as number;
    expect(b).toBeCloseTo(a + 1, 12);
  });

  it("invalidates formulas when a defined name is redefined", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.defineName("Answer", num(10));
    wb.setFormula(sheet, 0, 0, "=Answer*2");
    expect(wb.getValue(sheet, 0, 0)).toEqual(num(20));
    wb.defineName("Answer", num(20));
    expect(wb.getValue(sheet, 0, 0)).toEqual(num(40));
  });

  it("tracks large ranges without expanding one dependency edge per cell", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 1999, 0, num(10));
    wb.setFormula(sheet, 0, 1, "=SUM(A1:A2000)");
    wb.setFormula(sheet, 0, 2, "=B1*2");
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(10));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(20));
    wb.setValue(sheet, 1999, 0, num(15));
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(15));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(30));
  });

  it("flattens very large range arrays without argument-spread failures", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 0, 0, num(1));
    wb.setFormula(sheet, 0, 1, "=SUM(A1:A500000)");
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(1));
  });

  it("detects circular references through compact large ranges", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 0, "=SUM(A1:A2000)");
    wb.setFormula(sheet, 1999, 0, "=A1+1");
    expect(scalar(wb.getValue(sheet, 0, 0))).toBe(0);
    expect(scalar(wb.getValue(sheet, 1999, 0))).toBe(0);
    expect(wb.circularReferences().length).toBeGreaterThanOrEqual(2);
  });
});
