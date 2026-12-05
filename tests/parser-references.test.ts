import { describe, expect, it } from "vitest";
import { parseFormula } from "../src/formula/ast.js";
import { Workbook } from "../src/model/workbook.js";
import { num } from "../src/model/value.js";

describe("formula parser strictness and reference syntax", () => {
  it("rejects trailing tokens and incomplete expressions", () => {
    expect(() => parseFormula("=1+1 trailing")).toThrow(/Unexpected token/);
    expect(() => parseFormula("=1+")).toThrow(/Unexpected end/);
  });

  it("keeps whitespace around ordinary operators insignificant", () => {
    expect(parseFormula("=A1 + B1")).toMatchObject({
      kind: "binary",
      op: "+",
      left: { kind: "reference" },
      right: { kind: "reference" },
    });
  });

  it("parses whitespace between references as intersection", () => {
    expect(parseFormula("=A1:B2 B2:C3")).toMatchObject({
      kind: "intersection",
      left: { kind: "range" },
      right: { kind: "range" },
    });
  });

  it("parses escaped apostrophes in quoted sheet names", () => {
    expect(parseFormula("='O''Brien'!A1")).toMatchObject({
      kind: "reference",
      sheet: "O'Brien",
      address: { row: 0, column: 0 },
    });
  });

  it("parses quoted external workbook references as external nodes", () => {
    expect(parseFormula("='[Book.xlsx]Sheet1'!A1")).toEqual({
      kind: "external",
      workbook: "Book.xlsx",
      sheet: "Sheet1",
      ref: "A1",
    });
  });

  it("evaluates rectangular reference intersections in a workbook", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 1, 1, num(42));
    wb.setFormula(sheet, 0, 0, "=A1:B2 B2:C3");
    expect(wb.getValue(sheet, 0, 0)).toEqual(num(42));
  });

  it("returns #NULL! for disjoint reference intersections", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 0, "=A1:A2 B1:B2");
    expect(wb.getValue(sheet, 0, 0)).toMatchObject({ kind: "error", code: "#NULL!" });
  });
});
