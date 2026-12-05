import { describe, expect, it } from "vitest";
import { XlumeFormulaEngine } from "../src/index.js";
import { Workbook } from "../src/model/workbook.js";
import { err, ExcelErrorCode, num, str } from "../src/model/value.js";

describe("review regression fixes", () => {
  it("chooses the nearest text value in XLOOKUP approximate modes", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate('=XLOOKUP("d",{"a","c","e"},{10,30,50},,-1)')).toEqual(num(30));
    expect(engine.evaluate('=XLOOKUP("d",{"a","c","e"},{10,30,50},,1)')).toEqual(num(50));
  });

  it("recalculates INDIRECT after its dynamic target changes", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 0, 0, num(8));
    wb.setFormula(sheet, 0, 1, '=INDIRECT("A1")');
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(8));
    wb.setValue(sheet, 0, 0, num(9));
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(9));
  });


  it("tracks constant INDIRECT chains in calculation order", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 3, "=C1*2");
    wb.setFormula(sheet, 0, 2, '=INDIRECT("B1")');
    wb.setFormula(sheet, 0, 1, '=INDIRECT("A1")');
    wb.setValue(sheet, 0, 0, num(2));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(2));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(4));
    wb.setValue(sheet, 0, 0, num(3));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(3));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(6));
  });


  it("does not treat inactive or R1C1 INDIRECT text as a circular dependency", () => {
    const inactive = new Workbook();
    const inactiveSheet = inactive.addSheet();
    inactive.setFormula(inactiveSheet, 0, 0, '=IF(FALSE,INDIRECT("A1"),42)');
    expect(inactive.getValue(inactiveSheet, 0, 0)).toEqual(num(42));

    const r1c1 = new Workbook();
    const r1c1Sheet = r1c1.addSheet();
    r1c1.setFormula(r1c1Sheet, 0, 0, '=IFERROR(INDIRECT("A1",0),42)');
    expect(r1c1.getValue(r1c1Sheet, 0, 0)).toEqual(num(42));
  });


  it("recalculates INDIRECT when its address text and target are both dynamic", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 3, "=INDIRECT(C1)");
    wb.setValue(sheet, 0, 2, str("B1"));
    wb.setFormula(sheet, 0, 1, '=INDIRECT("A1")');
    wb.setFormula(sheet, 0, 4, "=D1*2");
    wb.setValue(sheet, 0, 0, num(2));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(2));
    expect(wb.getValue(sheet, 0, 4)).toEqual(num(4));
    wb.setValue(sheet, 0, 0, num(3));
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(3));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(3));
    expect(wb.getValue(sheet, 0, 4)).toEqual(num(6));
  });

  it("recalculates INDIRECT range aggregates after volatile cells in the range", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 2, '=SUM(INDIRECT("B1:B1"))');
    wb.setFormula(sheet, 0, 1, '=INDIRECT("A1")');
    wb.setValue(sheet, 0, 0, num(2));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(2));
    wb.setValue(sheet, 0, 0, num(3));
    expect(wb.getValue(sheet, 0, 1)).toEqual(num(3));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(3));
  });

  it("detects executed INDIRECT self-references without flagging inactive branches", () => {
    const circular = new Workbook();
    const circularSheet = circular.addSheet();
    circular.setFormula(circularSheet, 0, 0, '=INDIRECT("A1")');
    expect(circular.getValue(circularSheet, 0, 0)).toEqual(num(0));
    expect(circular.circularReferences()).toEqual([{ sheetId: circularSheet, row: 0, column: 0 }]);

    const iterative = new Workbook();
    const iterativeSheet = iterative.addSheet();
    iterative.setCalculationOptions({ iterateEnabled: true, iterateCount: 10 });
    iterative.setFormula(iterativeSheet, 0, 0, '=INDIRECT("A1")+1');
    expect(iterative.getValue(iterativeSheet, 0, 0)).toEqual(num(10));
  });

  it("does not treat an OFFSET anchor covered by the spill as a value dependency", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setValue(sheet, 0, 0, num(1));
    wb.setValue(sheet, 1, 0, num(2));
    wb.setValue(sheet, 0, 1, num(10));
    wb.setFormula(sheet, 0, 2, "=OFFSET(C2,-1,-1)+A1:A2");
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(11));
    expect(wb.getValue(sheet, 1, 2)).toEqual(num(12));
    wb.setValue(sheet, 1, 0, num(5));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(11));
    expect(wb.getValue(sheet, 1, 2)).toEqual(num(15));
  });

  it("tracks the cells returned by a constant OFFSET", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 3, "=OFFSET(C1,0,0)");
    wb.setFormula(sheet, 0, 2, '=INDIRECT("A1")*2');
    wb.setValue(sheet, 0, 0, num(2));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(4));
    wb.setValue(sheet, 0, 0, num(3));
    expect(wb.getValue(sheet, 0, 2)).toEqual(num(6));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(6));
  });


  it("evaluates unqualified LAMBDA references in the caller sheet", () => {
    const wb = new Workbook();
    const one = wb.addSheet("One");
    const two = wb.addSheet("Two");
    wb.setFormula(one, 0, 0, "=LAMBDA(x,OFFSET(A1,0,0)+x)");
    wb.setValue(two, 0, 0, num(10));
    wb.setFormula(two, 0, 1, "=One!A1(2)");
    expect(wb.getValue(one, 0, 0).kind).toBe("lambda");
    expect(wb.getValue(two, 0, 1)).toEqual(num(12));
    wb.setValue(two, 0, 0, num(11));
    expect(wb.getValue(two, 0, 1)).toEqual(num(13));
  });

  it("detects a direct circular reference through OFFSET", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 0, "=OFFSET(A1,0,0)");
    expect(wb.getValue(sheet, 0, 0)).toEqual(num(0));
  });

  it("propagates same-shape spill updates to references to spilled cells", () => {
    const wb = new Workbook();
    const sheet = wb.addSheet();
    wb.setFormula(sheet, 0, 2, "=A1:A2+10");
    wb.setFormula(sheet, 0, 3, "=C2");
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(10));
    wb.setValue(sheet, 1, 0, num(15));
    expect(wb.getValue(sheet, 1, 2)).toEqual(num(25));
    expect(wb.getValue(sheet, 0, 3)).toEqual(num(25));

    const ranged = new Workbook();
    const rangedSheet = ranged.addSheet();
    ranged.setFormula(rangedSheet, 0, 2, "=A1:A2+10");
    ranged.setFormula(rangedSheet, 0, 3, "=SUM(C2:C2000)");
    ranged.setValue(rangedSheet, 1, 0, num(15));
    expect(ranged.getValue(rangedSheet, 0, 3)).toEqual(num(25));
  });


  it("does not rescan every compact range dependency for each spilled cell", () => {
    const wb = new Workbook();
    const data = wb.addSheet("Data");
    const other = wb.addSheet("Other");
    wb.setFormula(data, 0, 0, "=B1:B2000+0");
    for (let i = 0; i < 100; i++) wb.setFormula(other, i, 0, "=SUM(X1:X2000)");
    wb.setValue(data, 0, 1, num(1));

    const probe = wb as unknown as { rangeDependentsOf(address: unknown): string[] };
    const original = probe.rangeDependentsOf.bind(wb);
    let calls = 0;
    probe.rangeDependentsOf = (address: unknown) => {
      calls++;
      return original(address);
    };
    wb.setValue(data, 1, 1, num(2));

    expect(wb.getValue(data, 1, 0)).toEqual(num(2));
    expect(calls).toBeLessThan(100);
  });

  it("rejects out-of-range date serials instead of looping", () => {
    const engine = new XlumeFormulaEngine();
    expect(engine.evaluate("=YEAR(1E20)")).toEqual(err(ExcelErrorCode.Num));
    expect(engine.evaluate("=MONTH(2958466)")).toEqual(err(ExcelErrorCode.Num));
    expect(engine.evaluate("=ACCRINT(DATE(2024,1,1),1700000000,DATE(2024,3,1),0.05,1000,2)")).toEqual(err(ExcelErrorCode.Value));
  });

  it("does not drift coupon dates after clamping through a short month", () => {
    const engine = new XlumeFormulaEngine();
    const value = engine.evaluate("=ACCRINT(DATE(2023,1,1),DATE(2023,8,30),DATE(2024,8,30),0.1,1000,2,1,FALSE)");
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(value.value).toBeCloseTo(100, 9);

    const fractional = engine.evaluate("=ACCRINT(DATE(2023,1,1),DATE(2023,8,30)+0.75,DATE(2024,8,30),0.1,1000,2,1,FALSE)");
    expect(fractional.kind).toBe("number");
    if (fractional.kind === "number") expect(fractional.value).toBeCloseTo(100, 9);

    const truncated = engine.evaluate("=ACCRINT(DATE(2023,1,1),DATE(2023,8,30),DATE(2024,8,30),0.1,1000,2.9,0.9,FALSE)");
    expect(truncated.kind).toBe("number");
    if (truncated.kind === "number") expect(truncated.value).toBeCloseTo(100, 9);
  });
});
