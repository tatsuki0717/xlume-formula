import { describe, expect, it } from "vitest";
import { XlumeFormulaEngine } from "../src/index.js";
import { Workbook } from "../src/model/workbook.js";
import { BLANK, num } from "../src/model/value.js";

function scalar(value: unknown): unknown {
  if (value && typeof value === "object" && "kind" in value) {
    const v = value as { kind: string; value?: unknown; code?: string };
    return v.kind === "error" ? v.code : v.value;
  }
  return value;
}

describe("dynamic array core semantics", () => {
  it("broadcasts array arithmetic element-wise", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate("=SUM({1,2}+{3,4})")).toEqual(num(10));
    expect(engine.evaluate("=SUM({1,2}*10)")).toEqual(num(30));
  });

  it("spills arithmetic over worksheet ranges", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 0, 0, num(1));
    wb.setValue(sheet, 1, 0, num(2));
    wb.setFormula(sheet, 0, 2, "=A1:A2+10");
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(11));
    expect(wb.getValue(sheet, 1, 2)).toEqual(num(12));
  });

  it("resolves # spill references to the entire spill range", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 3, "=SEQUENCE(4)");
    wb.setFormula(sheet, 0, 4, "=SUM(D1#)");
    expect(wb.getValue(sheet, 0, 4)).toEqual(num(10));
  });

  it("uses spill references in array arithmetic", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 3, "=SEQUENCE(4)");
    wb.setFormula(sheet, 0, 5, "=D1#+10");
    expect(wb.getValue(sheet, 0, 5)).toEqual(num(11));
    expect(wb.getValue(sheet, 1, 5)).toEqual(num(12));
    expect(wb.getValue(sheet, 3, 5)).toEqual(num(14));
  });

  it("updates spill-reference dependents when the spill resizes", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 0, 1, num(2));
    wb.setFormula(sheet, 0, 3, "=SEQUENCE(B1)");
    wb.setFormula(sheet, 0, 4, "=SUM(D1#)");
    expect(wb.getValue(sheet, 0, 4)).toEqual(num(3));
    wb.setValue(sheet, 0, 1, num(4));
    expect(wb.getValue(sheet, 0, 4)).toEqual(num(10));
    wb.setValue(sheet, 0, 1, num(1));
    expect(wb.getValue(sheet, 0, 4)).toEqual(num(1));
    expect(scalar(wb.getValue(sheet, 1, 3))).toBeUndefined();
  });

  it("turns a blocked spill into #SPILL! and restores it when cleared", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 0, "=SEQUENCE(3)");
    expect(wb.getValue(sheet, 1, 0)).toEqual(num(2));
    wb.setValue(sheet, 1, 0, num(99));
    expect(scalar(wb.getValue(sheet, 0, 0))).toBe("#SPILL!");
    expect(wb.getValue(sheet, 1, 0)).toEqual(num(99));
    wb.setValue(sheet, 1, 0, BLANK);
    expect(wb.getValue(sheet, 0, 0)).toEqual(num(1));
    expect(wb.getValue(sheet, 1, 0)).toEqual(num(2));
    expect(wb.getValue(sheet, 2, 0)).toEqual(num(3));
  });
});
