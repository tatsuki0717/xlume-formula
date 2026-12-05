import { describe, expect, it } from "vitest";
import { FormulaEvaluator } from "../src/formula/evaluator.js";
import { createBuiltinFunctions } from "../src/functions/builtins.js";
import { BLANK, bool, err, ExcelErrorCode, num, str } from "../src/model/value.js";
import type { EvaluationContext } from "../src/formula/functions-types.js";

function ctx(
  cells: Record<string, import("../src/model/value.js").ExcelValue> = {},
  formulas: Record<string, string> = {},
): EvaluationContext {
  const map = new Map(Object.entries(cells));
  const formulaMap = new Map(Object.entries(formulas));
  return {
    sheetId: 1,
    row: 0,
    column: 0,
    getCell: (_s, r, c) => map.get(`${r}:${c}`) ?? BLANK,
    getRangeValues: (_s, sr, sc, er, ec) => {
      const out = [];
      for (let r = sr; r <= er; r++) for (let c = sc; c <= ec; c++) out.push(map.get(`${r}:${c}`) ?? BLANK);
      return out;
    },
    getFormulaText: (_s, r, c) => formulaMap.get(`${r}:${c}`),
    resolveName: () => undefined,
    resolveTableColumn: () => [],
    todaySerial: () => 45000,
    random: () => 0.5,
  };
}

describe("Extra functions toward full compatibility", () => {
  const functions = createBuiltinFunctions();
  const ev = new FormulaEvaluator(functions);

  it("registers extra functions", () => {
    const list = functions.list();
    expect(list).toContain("TRANSPOSE");
    expect(list).toContain("TEXTJOIN");
    expect(list).toContain("XMATCH");
    expect(list).toContain("FV");
    expect(list).toContain("IRR");
    expect(list.length).toBeGreaterThan(110);
  });

  it("TRANSPOSE swaps rows and columns", () => {
    const result = ev.evaluateText("TRANSPOSE({1,2;3,4})", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(result.values.map((v) => (v as { value: number }).value)).toEqual([1, 3, 2, 4]);
  });

  it("TEXTJOIN concatenates with delimiter", () => {
    expect(ev.evaluateText('TEXTJOIN("-", TRUE, "a", "b", "c")', ctx())).toEqual(str("a-b-c"));
    expect(ev.evaluateText('TEXTJOIN("-", TRUE, {"a","","b"})', ctx())).toEqual(str("a-b"));
  });

  it("TEXTSPLIT returns a matrix", () => {
    const result = ev.evaluateText('TEXTSPLIT("a,b;c,d", ",", ";")', ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
  });

  it("TEXTBEFORE and TEXTAFTER extract substrings", () => {
    expect(ev.evaluateText('TEXTBEFORE("a-b-c", "-")', ctx())).toEqual(str("a"));
    expect(ev.evaluateText('TEXTAFTER("a-b-c", "-")', ctx())).toEqual(str("b-c"));
    expect(ev.evaluateText('TEXTAFTER("a-b-c", "-", 2)', ctx())).toEqual(str("c"));
  });

  it("XMATCH finds exact and last matches", () => {
    expect(ev.evaluateText("XMATCH(2, {1,2,3})", ctx())).toEqual(num(2));
    expect(ev.evaluateText("XMATCH(2, {1,2,3,2}, 0, -1)", ctx())).toEqual(num(4));
  });

  it("SORTBY sorts by keys", () => {
    const result = ev.evaluateText("SORTBY({3;1;2}, {3;1;2})", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.values.map((v) => (v as { value: number }).value)).toEqual([1, 2, 3]);
  });

  it("MMULT multiplies matrices", () => {
    const result = ev.evaluateText("MMULT({1,2;3,4}, {5,6;7,8})", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(result.values.map((v) => (v as { value: number }).value)).toEqual([19, 22, 43, 50]);
  });

  it("financial functions compute loan values", () => {
    const pmt = ev.evaluateText("PMT(0.05/12, 360, 100000)", ctx());
    expect(pmt.kind).toBe("number");
    if (pmt.kind === "number") expect(pmt.value).toBeCloseTo(-536.82, 1);

    const rate = ev.evaluateText("RATE(360, -536.82, 100000)", ctx());
    expect(rate.kind).toBe("number");
    if (rate.kind === "number") expect(rate.value).toBeCloseTo(0.00417, 4);

    const pv = ev.evaluateText("PV(0.05/12, 360, -536.82)", ctx());
    expect(pv.kind).toBe("number");
    if (pv.kind === "number") expect(pv.value).toBeCloseTo(100000, -1);

    const nper = ev.evaluateText("NPER(0.05/12, -600, 100000)", ctx());
    expect(nper.kind).toBe("number");
    if (nper.kind === "number") expect(nper.value).toBeGreaterThan(0);
  });

  it("NPV and IRR evaluate cash flows", () => {
    const npv = ev.evaluateText("NPV(0.1, 3000, 4200, 6800)", ctx());
    expect(npv.kind).toBe("number");
    if (npv.kind === "number") expect(npv.value).toBeCloseTo(11307.3, 0);

    const irr = ev.evaluateText("IRR({-10000,3000,4200,6800})", ctx());
    expect(irr.kind).toBe("number");
    if (irr.kind === "number") expect(irr.value).toBeCloseTo(0.1634, 2);
  });

  it("FREQUENCY counts bins", () => {
    const result = ev.evaluateText("FREQUENCY({1,2,3,4,5}, {2,4})", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.values.map((v) => (v as { value: number }).value)).toEqual([2, 2, 1]);
  });

  it("FORECAST performs linear regression", () => {
    expect(ev.evaluateText("FORECAST(5, {1,2,3}, {2,4,6})", ctx())).toEqual(num(2.5));
  });

  it("SUBTOTAL and AGGREGATE dispatch common functions", () => {
    expect(ev.evaluateText("SUBTOTAL(9, {1,2,3})", ctx())).toEqual(num(6));
    expect(ev.evaluateText("AGGREGATE(14, 4, {1,2,3}, 2)", ctx())).toEqual(num(2));
  });

  it("HYPERLINK returns friendly name", () => {
    expect(ev.evaluateText('HYPERLINK("https://x", "Link")', ctx())).toEqual(str("Link"));
  });

  it("STDEVP and VARP use population denominator", () => {
    const stdevp = ev.evaluateText("STDEVP({1,2,3})", ctx());
    expect(stdevp.kind).toBe("number");
    if (stdevp.kind === "number") expect(stdevp.value).toBeCloseTo(0.816, 2);

    const varp = ev.evaluateText("VARP({1,2,3})", ctx());
    expect(varp.kind).toBe("number");
    if (varp.kind === "number") expect(varp.value).toBeCloseTo(0.667, 2);
  });

  it("GETPIVOTDATA is stubbed to #N/A", () => {
    const result = ev.evaluateText('GETPIVOTDATA("Sum", "Pivot")', ctx());
    expect(result.kind).toBe("error");
    if (result.kind === "error") expect(result.code).toBe(ExcelErrorCode.NA);
  });

  it("XMATCH supports wildcards and descending binary search", () => {
    expect(ev.evaluateText('XMATCH("a*", {"ab","bc","cd"}, 2)', ctx())).toEqual(num(1));
    expect(ev.evaluateText("XMATCH(3, {4,3,2,1}, 0, -2)", ctx())).toEqual(num(2));
  });

  it("SUBTOTAL and AGGREGATE propagate and ignore values correctly", () => {
    expect(ev.evaluateText("SUBTOTAL(2, {TRUE,1})", ctx())).toEqual(num(1));

    const subtotalError = ev.evaluateText("SUBTOTAL(9, 1, 1/0, 3)", ctx());
    expect(subtotalError.kind).toBe("error");
    if (subtotalError.kind === "error") expect(subtotalError.code).toBe(ExcelErrorCode.Div0);

    const aggregateError = ev.evaluateText("AGGREGATE(9, 0, 1, 1/0, 3)", ctx());
    expect(aggregateError.kind).toBe("error");
    if (aggregateError.kind === "error") expect(aggregateError.code).toBe(ExcelErrorCode.Div0);

    expect(ev.evaluateText("AGGREGATE(2, 6, 1, 1/0, 3)", ctx())).toEqual(num(2));
  });

  it("RATE returns 0 for exact zero-interest cases", () => {
    const rate = ev.evaluateText("RATE(10, -1000, 10000, 0, 0, 0.1)", ctx());
    expect(rate.kind).toBe("number");
    if (rate.kind === "number") expect(rate.value).toBeCloseTo(0, 10);
  });

  it("ENCODEURL URL-encodes a string", () => {
    expect(ev.evaluateText('ENCODEURL("hello world")', ctx())).toEqual(str("hello%20world"));
    expect(ev.evaluateText('ENCODEURL("a+b")', ctx())).toEqual(str("a%2Bb"));
  });

  it("ISFORMULA and FORMULATEXT inspect cell formulas", () => {
    const formulas = { "0:0": "=1+1" };
    expect(ev.evaluateText("ISFORMULA(A1)", ctx({}, formulas))).toEqual(bool(true));
    expect(ev.evaluateText("FORMULATEXT(A1)", ctx({}, formulas))).toEqual(str("=1+1"));
    expect(ev.evaluateText("ISFORMULA(A2)", ctx({}, formulas))).toEqual(bool(false));
    expect(ev.evaluateText("FORMULATEXT(A2)", ctx({}, formulas)).code).toBe(ExcelErrorCode.NA);
  });

  it("CELL returns address, row, col, contents and type", () => {
    const cells = { "0:0": num(42) };
    expect(ev.evaluateText('CELL("address", A1)', ctx(cells))).toEqual(str("$A$1"));
    expect(ev.evaluateText('CELL("row", A1)', ctx(cells))).toEqual(num(1));
    expect(ev.evaluateText('CELL("col", A1)', ctx(cells))).toEqual(num(1));
    expect(ev.evaluateText('CELL("contents", A1)', ctx(cells))).toEqual(num(42));
    expect(ev.evaluateText('CELL("type", A1)', ctx(cells))).toEqual(str("v"));
  });

  it("LET binds names and evaluates the body", () => {
    expect(ev.evaluateText("LET(x, 2, x+3)", ctx())).toEqual(num(5));
    expect(ev.evaluateText("LET(a, 1, b, 2, a+b)", ctx())).toEqual(num(3));
  });

  it("LAMBDA is callable when bound via LET", () => {
    expect(ev.evaluateText("LET(f, LAMBDA(x, x*2), f(5))", ctx())).toEqual(num(10));
  });

  it("MAP applies a LAMBDA to each value", () => {
    const result = ev.evaluateText("MAP({1,2,3}, LAMBDA(x, x*2))", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.values.map((v) => (v as { value: number }).value)).toEqual([2, 4, 6]);
  });

  it("MAKEARRAY builds an array from row and column indices", () => {
    const result = ev.evaluateText("MAKEARRAY(2, 3, LAMBDA(r, c, r*10+c))", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.width).toBe(3);
    expect(result.height).toBe(2);
  });

  it("REDUCE accumulates across an array", () => {
    expect(ev.evaluateText("REDUCE(0, {1,2,3}, LAMBDA(a, x, a+x))", ctx())).toEqual(num(6));
  });

  it("SCAN returns running totals", () => {
    const result = ev.evaluateText("SCAN(0, {1,2,3}, LAMBDA(a, x, a+x))", ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.values.map((v) => (v as { value: number }).value)).toEqual([1, 3, 6]);
  });

  it("BYROW and BYCOL reduce each row or column", () => {
    const byRow = ev.evaluateText("BYROW({1,2;3,4}, LAMBDA(r, SUM(r)))", ctx());
    expect(byRow.kind).toBe("array");
    if (byRow.kind !== "array") expect(byRow.values.map((v) => (v as { value: number }).value)).toEqual([3, 7]);

    const byCol = ev.evaluateText("BYCOL({1,2;3,4}, LAMBDA(c, SUM(c)))", ctx());
    expect(byCol.kind).toBe("array");
    if (byCol.kind !== "array") expect(byCol.values.map((v) => (v as { value: number }).value)).toEqual([4, 6]);
  });

  it("ISOMITTED detects omitted LAMBDA arguments", () => {
    expect(ev.evaluateText("LET(f, LAMBDA(a, b, IF(ISOMITTED(b), a, a+b)), f(5,))", ctx())).toEqual(num(5));
    expect(ev.evaluateText("LET(f, LAMBDA(a, b, IF(ISOMITTED(b), a, a+b)), f(5, 3))", ctx())).toEqual(num(8));
  });

  it("ASC converts full-width to half-width", () => {
    expect(ev.evaluateText('ASC("Ｈｅｌｌｏ　Ｗｏｒｌｄ")', ctx())).toEqual(str("Hello World"));
    expect(ev.evaluateText('ASC("アイウエオ")', ctx())).toEqual(str("ｱｲｳｴｵ"));
    expect(ev.evaluateText('ASC("ガ")', ctx())).toEqual(str("ｶﾞ"));
    expect(ev.evaluateText('ASC("”")', ctx())).toEqual(str('"'));
    expect(ev.evaluateText('ASC("“")', ctx())).toEqual(str('"'));
  });

  it("DBCS converts half-width to full-width", () => {
    expect(ev.evaluateText('DBCS("Hello World")', ctx())).toEqual(str("Ｈｅｌｌｏ　Ｗｏｒｌｄ"));
    expect(ev.evaluateText('DBCS("ｱｲｳｴｵ")', ctx())).toEqual(str("アイウエオ"));
    expect(ev.evaluateText('DBCS("ｶﾞ")', ctx())).toEqual(str("ガ"));
    expect(ev.evaluateText('DBCS("ｶ")', ctx())).toEqual(str("カ"));
    expect(ev.evaluateText('DBCS("ｲ")', ctx())).toEqual(str("イ"));
  });

  it("BAHTTEXT returns Thai baht text", () => {
    expect(ev.evaluateText("BAHTTEXT(1234.56)", ctx())).toEqual(str("หนึ่งพันสองร้อยสามสิบสี่บาทห้าสิบหกสตางค์"));
  });

  it("BAHTTEXT handles zero, negatives, satang and millions", () => {
    expect(ev.evaluateText("BAHTTEXT(0)", ctx())).toEqual(str("ศูนย์บาทถ้วน"));
    expect(ev.evaluateText("BAHTTEXT(1)", ctx())).toEqual(str("หนึ่งบาทถ้วน"));
    expect(ev.evaluateText("BAHTTEXT(21)", ctx())).toEqual(str("ยี่สิบเอ็ดบาทถ้วน"));
    expect(ev.evaluateText("BAHTTEXT(1000001)", ctx())).toEqual(str("หนึ่งล้านเอ็ดบาทถ้วน"));
    expect(ev.evaluateText("BAHTTEXT(51000001)", ctx())).toEqual(str("ห้าสิบเอ็ดล้านเอ็ดบาทถ้วน"));
    expect(ev.evaluateText("BAHTTEXT(0.25)", ctx())).toEqual(str("ยี่สิบห้าสตางค์"));
    expect(ev.evaluateText("BAHTTEXT(-201)", ctx())).toEqual(str("ลบสองร้อยเอ็ดบาทถ้วน"));
    expect(ev.evaluateText("BAHTTEXT(1.999)", ctx())).toEqual(str("สองบาทถ้วน"));
  });

  it("BAHTTEXT returns #NUM! for out-of-range or non-finite inputs", () => {
    expect(ev.evaluateText("BAHTTEXT(1e16)", ctx())).toEqual(err(ExcelErrorCode.Num));
  });

  it("GROUPBY groups and aggregates with eta function", () => {
    const result = ev.evaluateText('GROUPBY({1;2;1;2},{10;20;30;40},SUM)', ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(result.values[0]).toEqual(num(1));
    expect(result.values[1]).toEqual(num(40));
    expect(result.values[2]).toEqual(num(2));
    expect(result.values[3]).toEqual(num(60));
  });

  it("GROUPBY groups and aggregates with a LAMBDA", () => {
    const result = ev.evaluateText('GROUPBY({"a";"b";"a"},{1;2;3},LAMBDA(x, SUM(x)))', ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.values[0]).toEqual(str("a"));
    expect(result.values[1]).toEqual(num(4));
    expect(result.values[2]).toEqual(str("b"));
    expect(result.values[3]).toEqual(num(2));
  });

  it("GROUPBY respects filter_array", () => {
    const result = ev.evaluateText('GROUPBY({1;2;1;2},{10;20;30;40},SUM,0,0,1,{TRUE;TRUE;FALSE;TRUE})', ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.values[0]).toEqual(num(1));
    expect(result.values[1]).toEqual(num(10));
    expect(result.values[2]).toEqual(num(2));
    expect(result.values[3]).toEqual(num(60));
  });

  it("PIVOTBY creates a 2D summary with eta function", () => {
    const result = ev.evaluateText('PIVOTBY({"a";"a";"b";"b"},{"x";"y";"x";"y"},{1;2;3;4},SUM)', ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.width).toBe(3);
    expect(result.height).toBe(3);
    expect(result.values[0]).toEqual(BLANK);
    expect(result.values[1]).toEqual(str("x"));
    expect(result.values[2]).toEqual(str("y"));
    expect(result.values[3]).toEqual(str("a"));
    expect(result.values[4]).toEqual(num(1));
    expect(result.values[5]).toEqual(num(2));
    expect(result.values[6]).toEqual(str("b"));
    expect(result.values[7]).toEqual(num(3));
    expect(result.values[8]).toEqual(num(4));
  });

  it("PIVOTBY respects field_headers=0", () => {
    const result = ev.evaluateText('PIVOTBY({"a";"a";"b";"b"},{"x";"y";"x";"y"},{1;2;3;4},SUM,0)', ctx());
    expect(result.kind).toBe("array");
    if (result.kind !== "array") return;
    expect(result.height).toBe(2);
    expect(result.values[0]).toEqual(str("a"));
    expect(result.values[1]).toEqual(num(1));
    expect(result.values[2]).toEqual(num(2));
  });
});
