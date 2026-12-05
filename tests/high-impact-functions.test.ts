import { describe, expect, it } from "vitest";
import { XlumeFormulaEngine } from "../src/index.js";
import { bool, err, ExcelErrorCode, num, str, type ExcelValue } from "../src/model/value.js";

const engine = new XlumeFormulaEngine();

function evaluate(formula: string): ExcelValue {
  return engine.evaluate(formula);
}

function arrayGrid(value: ExcelValue): unknown[][] {
  if (value.kind !== "array") throw new Error(`expected array, got ${value.kind}`);
  const rows: unknown[][] = [];
  for (let r = 0; r < value.height; r++) {
    const row: unknown[] = [];
    for (let c = 0; c < value.width; c++) {
      const item = value.values[r * value.width + c]!;
      row.push(item.kind === "error" ? item.code : "value" in item ? item.value : item.kind);
    }
    rows.push(row);
  }
  return rows;
}

describe("REGEX functions", () => {
  it("uses Excel REGEXTEST case_sensitivity semantics", () => {
    expect(evaluate('=REGEXTEST("ABC","abc")')).toEqual(bool(false));
    expect(evaluate('=REGEXTEST("ABC","abc",1)')).toEqual(bool(true));
  });

  it("implements REGEXEXTRACT return modes", () => {
    expect(evaluate('=REGEXEXTRACT("abc123def456","[0-9]+")')).toEqual(str("123"));
    expect(arrayGrid(evaluate('=REGEXEXTRACT("abc123def456","[0-9]+",1)'))).toEqual([["123", "456"]]);
    expect(arrayGrid(evaluate('=REGEXEXTRACT("abc123","([a-z]+)([0-9]+)",2)'))).toEqual([["abc", "123"]]);
  });

  it("implements REGEXREPLACE occurrence and capture substitution", () => {
    expect(evaluate('=REGEXREPLACE("a1b2","[0-9]","X")')).toEqual(str("aXbX"));
    expect(evaluate('=REGEXREPLACE("a1b2","[0-9]","X",-1)')).toEqual(str("a1bX"));
    expect(evaluate('=REGEXREPLACE("DylanWilliams","([A-Z][a-z]+)([A-Z][a-z]+)","$2, $1")')).toEqual(str("Williams, Dylan"));
  });
});

describe("XLOOKUP match and search modes", () => {
  it("supports exact-or-next-smaller and exact-or-next-larger", () => {
    expect(evaluate("=XLOOKUP(4,{1,3,5},{10,30,50},-1,-1)")).toEqual(num(30));
    expect(evaluate("=XLOOKUP(4,{1,3,5},{10,30,50},-1,1)")).toEqual(num(50));
  });

  it("supports reverse search and wildcard matching", () => {
    expect(evaluate("=XLOOKUP(5,{5,5},{10,20},-1,0,-1)")).toEqual(num(20));
    expect(evaluate('=XLOOKUP("a*",{"abc","abd"},{"x","y"},"none",2)')).toEqual(str("x"));
  });

  it("returns multiple columns for a vertical lookup", () => {
    expect(arrayGrid(evaluate('=XLOOKUP(2,{1;2;3},{10,20;20,30;30,40},"nf")'))).toEqual([[20, 30]]);
  });
});

describe("dynamic array optional arguments", () => {
  it("honors SORT sort_order", () => {
    expect(arrayGrid(evaluate("=SORT({3;1;2},1,-1)"))).toEqual([[3], [2], [1]]);
  });

  it("honors UNIQUE by_col and exactly_once", () => {
    expect(arrayGrid(evaluate("=UNIQUE({1,1,2},TRUE)"))).toEqual([[1, 2]]);
    expect(evaluate("=UNIQUE({1;1;2;2;1},FALSE,TRUE)")).toEqual(err(ExcelErrorCode.Calc));
  });

  it("honors RANDARRAY min max and integer flag", () => {
    const value = evaluate("=RANDARRAY(10,10,1,10,TRUE)");
    expect(value.kind).toBe("array");
    if (value.kind !== "array") return;
    expect(value.values).toHaveLength(100);
    for (const item of value.values) {
      expect(item.kind).toBe("number");
      if (item.kind === "number") {
        expect(item.value).toBeGreaterThanOrEqual(1);
        expect(item.value).toBeLessThanOrEqual(10);
        expect(Number.isInteger(item.value)).toBe(true);
      }
    }
  });

  it("promotes scalars in HSTACK", () => {
    expect(arrayGrid(evaluate("=HSTACK(1,{2,3})"))).toEqual([[1, 2, 3]]);
  });

  it("honors TOCOL scan_by_column", () => {
    expect(arrayGrid(evaluate("=TOCOL({1,2;3,4},0,TRUE)"))).toEqual([[1], [3], [2], [4]]);
  });

  it("pads EXPAND with #N/A by default", () => {
    expect(arrayGrid(evaluate("=EXPAND({1,2},2,3)"))).toEqual([
      [1, 2, "#N/A"],
      ["#N/A", "#N/A", "#N/A"],
    ]);
  });
});

describe("ACCRINT coupon accrual", () => {
  it("uses quasi-coupon periods for a short first coupon", () => {
    const value = evaluate("=ACCRINT(DATE(2008,3,1),DATE(2008,8,31),DATE(2008,5,1),0.1,1000,2,0)");
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(value.value).toBeCloseTo(50 * (60 / 180), 9);
  });

  it("honors calc_method and defaults par to 1000", () => {
    const total = evaluate("=ACCRINT(DATE(2008,3,1),DATE(2008,8,31),DATE(2008,12,1),0.1,,2,0,TRUE)");
    const afterFirst = evaluate("=ACCRINT(DATE(2008,3,1),DATE(2008,8,31),DATE(2008,12,1),0.1,,2,0,FALSE)");
    expect(total.kind).toBe("number");
    expect(afterFirst.kind).toBe("number");
    if (total.kind === "number" && afterFirst.kind === "number") {
      expect(total.value).toBeCloseTo(75.27777777777777, 9);
      expect(afterFirst.value).toBeCloseTo(25.277777777777778, 9);
      expect(total.value - afterFirst.value).toBeCloseTo(50, 9);
    }
  });
});
