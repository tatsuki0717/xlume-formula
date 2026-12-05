import { describe, expect, it } from "vitest";
import { XlumeFormulaEngine } from "../src/index.js";
import { Workbook } from "../src/model/workbook.js";
import { bool, num } from "../src/model/value.js";

describe("worksheet comparison semantics", () => {
  it("orders numbers before text before logicals without mixed-type coercion", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=10<"2"')).toEqual(bool(true));
    expect(engine.evaluate('="10"=10')).toEqual(bool(false));
    expect(engine.evaluate("=1<FALSE")).toEqual(bool(true));
    expect(engine.evaluate('="FALSE"<FALSE')).toEqual(bool(true));
    expect(engine.evaluate("=FALSE<TRUE")).toEqual(bool(true));
    expect(engine.evaluate('="a"="A"')).toEqual(bool(true));
  });

  it("coerces blank references according to the compared type", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 2, "=B1=0");
    wb.setFormula(sheet, 1, 2, '=B1=""');
    wb.setFormula(sheet, 2, 2, "=B1=FALSE");
    expect(wb.getValue(sheet, 0, 2)).toEqual(bool(true));
    expect(wb.getValue(sheet, 1, 2)).toEqual(bool(true));
    expect(wb.getValue(sheet, 2, 2)).toEqual(bool(true));
  });
});

describe("COUNTIF-family criteria semantics", () => {
  it("supports escaped wildcard characters", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=COUNTIF({"a?"},"a~?")')).toEqual(num(1));
    expect(engine.evaluate('=COUNTIF({"a*"},"a~*")')).toEqual(num(1));
    expect(engine.evaluate('=COUNTIF({"a~"},"a~~")')).toEqual(num(1));
  });

  it("treats regex metacharacters as literals in wildcard criteria", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=COUNTIF({"a^c"},"a^?")')).toEqual(num(1));
    expect(engine.evaluate('=COUNTIF({"abc"},"a??")')).toEqual(num(1));
    expect(engine.evaluate('=COUNTIF({"abc"},"*b*")')).toEqual(num(1));
  });

  it("parses <> before single-character comparison operators", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=COUNTIF({"abc","abd"},"<>abc")')).toEqual(num(1));
  });

  it("uses COUNTIF numeric looseness for numeric-looking text", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=COUNTIF({5,"5"},"=5")')).toEqual(num(2));
    expect(engine.evaluate('=COUNTIF({5,"5"},5)')).toEqual(num(2));
    expect(engine.evaluate('=COUNTIF({"0123";123;"123"},"000123")')).toEqual(num(3));
    expect(engine.evaluate('=COUNTIF({"5",10},">5")')).toEqual(num(1));
  });

  it("shares corrected criteria behavior with statistical IFS functions", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=MAXIFS({1,2},{"a?","x"},"a~?")')).toEqual(num(1));
    expect(engine.evaluate('=MINIFS({1,2},{"a?","x"},"a~?")')).toEqual(num(1));
  });
});
