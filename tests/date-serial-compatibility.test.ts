import { describe, expect, it } from "vitest";
import { XlumeFormulaEngine } from "../src/index.js";
import { num } from "../src/model/value.js";

const engine = new XlumeFormulaEngine();

function evaluate(formula: string) {
  return engine.evaluate(formula);
}

describe("Excel 1900 date serial compatibility", () => {
  it.each([
    ["=DATE(1900,1,1)", 1],
    ["=DATE(1900,1,31)", 31],
    ["=DATE(1900,2,1)", 32],
    ["=DATE(1900,2,28)", 59],
    ["=DATE(1900,2,29)", 60],
    ["=DATE(1900,3,1)", 61],
    ["=DATE(2024,1,1)", 45292],
    ["=DATE(2024,13,1)", 45658],
  ])("%s is %i", (formula, expected) => {
    expect(evaluate(formula)).toEqual(num(expected));
  });

  it.each([
    ["=YEAR(1)", 1900],
    ["=MONTH(1)", 1],
    ["=DAY(1)", 1],
    ["=YEAR(59)", 1900],
    ["=MONTH(59)", 2],
    ["=DAY(59)", 28],
    ["=YEAR(60)", 1900],
    ["=MONTH(60)", 2],
    ["=DAY(60)", 29],
    ["=YEAR(61)", 1900],
    ["=MONTH(61)", 3],
    ["=DAY(61)", 1],
  ])("%s is %i", (formula, expected) => {
    expect(evaluate(formula)).toEqual(num(expected));
  });

  it("keeps Excel's serial-linear weekday compatibility bug", () => {
    expect(evaluate("=WEEKDAY(1)")).toEqual(num(1));
    expect(evaluate("=WEEKDAY(59)")).toEqual(num(3));
    expect(evaluate("=WEEKDAY(60)")).toEqual(num(4));
    expect(evaluate("=WEEKDAY(61)")).toEqual(num(5));
    expect(evaluate("=WEEKDAY(DATE(2024,1,1))")).toEqual(num(2));
  });

  it("handles day overflow across the fictional leap day", () => {
    expect(evaluate("=DATE(1900,1,60)")).toEqual(num(60));
    expect(evaluate("=DATE(1900,2,30)")).toEqual(num(61));
  });

  it("parses ISO DATEVALUE strings onto Excel serials", () => {
    expect(evaluate('=DATEVALUE("1900-01-01")')).toEqual(num(1));
    expect(evaluate('=DATEVALUE("1900-02-28")')).toEqual(num(59));
    expect(evaluate('=DATEVALUE("1900-03-01")')).toEqual(num(61));
    expect(evaluate('=DATEVALUE("2024-01-01")')).toEqual(num(45292));
  });
});
