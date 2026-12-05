import {
  BLANK,
  bool,
  err,
  ExcelErrorCode,
  num,
  str,
  type ExcelValue,
} from "../model/value.js";
import { FunctionRegistry, type ExcelFunction } from "../formula/functions-types.js";
import { excelCoerceBoolean, excelCoerceNumber, flattenArgs } from "../formula/evaluator.js";
import { excelCoerceString, excelCompare, excelConcat } from "../formula/coercion.js";
import { registerExtraFunctions } from "./builtins-extra.js";
import { registerMissingFunctions } from "./builtins-missing.js";
import { registerFinancialFunctions } from "./builtins-financial.js";
import { registerFinancial2Functions } from "./builtins-financial2.js";
import { registerStatisticalFunctions } from "./builtins-statistical.js";
import { registerDistributionFunctions } from "./builtins-distributions.js";
import { registerCompatibilityFunctions } from "./builtins-compatibility.js";
import { registerFilterXmlFunction } from "./builtins-filterxml.js";
import { registerDatabaseFunctions } from "./builtins-database.js";
import { registerDate2Functions } from "./builtins-date2.js";
import { registerEngineeringFunctions } from "./builtins-engineering.js";
import { registerForecastFunctions } from "./builtins-forecast.js";
import { registerFormulaReplacementFunctions } from "./builtins-formula-replacement.js";
import { registerMath2Functions } from "./builtins-math2.js";
import { formatTextWithExcelFormat, formatWithExcelFormat } from "./text-format.js";
import { serialFromDateParts1900, serialToDateParts1900, utcDateToSerial1900 } from "../model/date-serial.js";
import { registerGoogleSheetsFunctions } from "./builtins-google-sheets.js";
import { matchesCriteria, matchesWildcardPattern } from "./criteria.js";

function fn(
  name: string,
  volatility: ExcelFunction["volatility"],
  evaluate: ExcelFunction["evaluate"],
): ExcelFunction {
  return { name, volatility, evaluate };
}

export function createBuiltinFunctions(): FunctionRegistry {
  const reg = new FunctionRegistry();
  const add = (f: ExcelFunction) => reg.register(f);

  // Math
  add(
    fn("SUM", "none", (args) => {
      let s = 0;
      for (const v of flattenArgs(args)) {
        if (v.kind === "error") return v;
        if (v.kind === "number") s += v.value;
        if (v.kind === "boolean") s += v.value ? 1 : 0;
        // strings ignored in SUM
      }
      return num(s);
    }),
  );
  add(
    fn("PRODUCT", "none", (args) => {
      let p = 1;
      let any = false;
      for (const v of flattenArgs(args)) {
        if (v.kind === "error") return v;
        if (v.kind === "number") {
          p *= v.value;
          any = true;
        }
      }
      return num(any ? p : 0);
    }),
  );
  add(fn("ABS", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    return n.kind === "number" ? num(Math.abs(n.value)) : n;
  }));
  add(fn("SQRT", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    if (n.value < 0) return err(ExcelErrorCode.Num);
    return num(Math.sqrt(n.value));
  }));
  add(fn("POWER", "none", (args) => {
    const a = excelCoerceNumber(args[0] ?? BLANK);
    const b = excelCoerceNumber(args[1] ?? BLANK);
    if (a.kind === "error") return a;
    if (b.kind === "error") return b;
    if (a.kind === "number" && b.kind === "number") return num(a.value ** b.value);
    return err(ExcelErrorCode.Value);
  }));
  add(fn("MOD", "none", (args) => {
    const a = excelCoerceNumber(args[0] ?? BLANK);
    const b = excelCoerceNumber(args[1] ?? BLANK);
    if (a.kind === "error") return a;
    if (b.kind === "error") return b;
    if (a.kind === "number" && b.kind === "number") {
      if (b.value === 0) return err(ExcelErrorCode.Div0);
      return num(((a.value % b.value) + b.value) % b.value);
    }
    return err(ExcelErrorCode.Value);
  }));
  add(fn("ROUND", "none", (args) => {
    const a = excelCoerceNumber(args[0] ?? BLANK);
    const b = excelCoerceNumber(args[1] ?? num(0));
    if (a.kind !== "number" || b.kind !== "number") return a.kind === "error" ? a : b;
    const f = 10 ** b.value;
    // Excel rounds half away from zero (Math.round rounds half toward +inf),
    // and corrects binary representation error at the .5 boundary (1.005 -> 1.01).
    const scaled = a.value * f;
    const corrected = scaled + Math.sign(scaled) * Math.max(1, Math.abs(scaled)) * 1e-12;
    return num((Math.sign(corrected) * Math.round(Math.abs(corrected))) / f);
  }));
  add(fn("INT", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    return n.kind === "number" ? num(Math.floor(n.value)) : n;
  }));
  add(fn("SIGN", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    return n.kind === "number" ? num(Math.sign(n.value)) : n;
  }));
  add(fn("PI", "none", () => num(Math.PI)));
  add(fn("SQRTPI", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    if (n.value < 0) return err(ExcelErrorCode.Num);
    return num(Math.sqrt(n.value * Math.PI));
  }));

  // Statistical
  add(
    fn("AVERAGE", "none", (args) => {
      let s = 0;
      let c = 0;
      for (const v of flattenArgs(args)) {
        if (v.kind === "error") return v;
        if (v.kind === "number") {
          s += v.value;
          c++;
        }
      }
      if (c === 0) return err(ExcelErrorCode.Div0);
      return num(s / c);
    }),
  );
  add(
    fn("COUNT", "none", (args) => {
      let c = 0;
      for (const v of flattenArgs(args)) {
        // Excel propagates an error contained in an argument (cell,
        // range or literal) instead of silently skipping it.
        if (v.kind === "error") return v;
        if (v.kind === "number") c++;
      }
      return num(c);
    }),
  );
  add(
    fn("COUNTA", "none", (args) => {
      let c = 0;
      for (const v of flattenArgs(args)) if (v.kind !== "blank") c++;
      return num(c);
    }),
  );
  add(
    fn("MIN", "none", (args) => {
      let m = Infinity;
      let any = false;
      for (const v of flattenArgs(args)) {
        if (v.kind === "error") return v;
        if (v.kind === "number") {
          m = Math.min(m, v.value);
          any = true;
        }
      }
      return num(any ? m : 0);
    }),
  );
  add(
    fn("MAX", "none", (args) => {
      let m = -Infinity;
      let any = false;
      for (const v of flattenArgs(args)) {
        if (v.kind === "error") return v;
        if (v.kind === "number") {
          m = Math.max(m, v.value);
          any = true;
        }
      }
      return num(any ? m : 0);
    }),
  );

  // Logical
  add(
    fn("IF", "none", (args) => {
      const c = excelCoerceBoolean(args[0] ?? BLANK);
      if (c.kind === "error") return c;
      if (c.kind === "boolean" && c.value) return args[1] ?? num(0);
      return args[2] ?? bool(false);
    }),
  );
  add(
    fn("AND", "none", (args) => {
      for (const v of flattenArgs(args)) {
        const b = excelCoerceBoolean(v);
        if (b.kind === "error") return b;
        if (b.kind === "boolean" && !b.value) return bool(false);
      }
      return bool(true);
    }),
  );
  add(
    fn("OR", "none", (args) => {
      for (const v of flattenArgs(args)) {
        const b = excelCoerceBoolean(v);
        if (b.kind === "error") return b;
        if (b.kind === "boolean" && b.value) return bool(true);
      }
      return bool(false);
    }),
  );
  add(
    fn("NOT", "none", (args) => {
      const b = excelCoerceBoolean(args[0] ?? BLANK);
      return b.kind === "boolean" ? bool(!b.value) : b;
    }),
  );
  add(fn("TRUE", "none", () => bool(true)));
  add(fn("FALSE", "none", () => bool(false)));
  add(
    fn("IFERROR", "none", (args) => {
      const v = args[0] ?? BLANK;
      if (v.kind === "error") return args[1] ?? BLANK;
      return v;
    }),
  );

  // Text
  add(
    fn("LEN", "none", (args) => {
      const s = args[0] ?? BLANK;
      if (s.kind === "error") return s;
      if (s.kind === "string") return num(s.value.length);
      if (s.kind === "number") return num(String(s.value).length);
      if (s.kind === "boolean") return num(s.value ? 4 : 5);
      return num(0);
    }),
  );
  add(
    fn("UPPER", "none", (args) => {
      const s = args[0] ?? BLANK;
      if (s.kind === "error") return s;
      if (s.kind === "string") return str(s.value.toUpperCase());
      return str(String((s as { value?: unknown }).value ?? ""));
    }),
  );
  add(
    fn("LOWER", "none", (args) => {
      const s = args[0] ?? BLANK;
      if (s.kind === "error") return s;
      if (s.kind === "string") return str(s.value.toLowerCase());
      return str(String((s as { value?: unknown }).value ?? "").toLowerCase());
    }),
  );
  add(
    fn("TRIM", "none", (args) => {
      const s = args[0] ?? BLANK;
      if (s.kind !== "string") return s.kind === "error" ? s : str("");
      return str(s.value.trim().replace(/\s+/g, " "));
    }),
  );
  add(
    fn("LEFT", "none", (args) => {
      const s = args[0];
      const n = excelCoerceNumber(args[1] ?? num(1));
      if (!s || s.kind === "error") return s ?? BLANK;
      if (n.kind !== "number") return n;
      const text = s.kind === "string" ? s.value : String((s as { value?: unknown }).value ?? "");
      return str(text.slice(0, Math.max(0, n.value)));
    }),
  );
  add(
    fn("RIGHT", "none", (args) => {
      const s = args[0];
      const n = excelCoerceNumber(args[1] ?? num(1));
      if (!s || s.kind === "error") return s ?? BLANK;
      if (n.kind !== "number") return n;
      const text = s.kind === "string" ? s.value : String((s as { value?: unknown }).value ?? "");
      return str(text.slice(Math.max(0, text.length - n.value)));
    }),
  );
  add(
    fn("MID", "none", (args) => {
      const s = args[0];
      const start = excelCoerceNumber(args[1] ?? num(1));
      const len = excelCoerceNumber(args[2] ?? num(0));
      if (!s || s.kind === "error") return s ?? BLANK;
      if (start.kind !== "number" || len.kind !== "number") return err(ExcelErrorCode.Value);
      const text = s.kind === "string" ? s.value : String((s as { value?: unknown }).value ?? "");
      return str(text.substr(Math.max(0, start.value - 1), Math.max(0, len.value)));
    }),
  );
  add(
    fn("CONCATENATE", "none", (args) => {
      let out: ExcelValue = str("");
      for (const a of args) out = excelConcat(out, a);
      return out;
    }),
  );
  add(
    fn("CONCAT", "none", (args) => {
      let out: ExcelValue = str("");
      for (const a of flattenArgs(args)) out = excelConcat(out, a);
      return out;
    }),
  );
  add(
    fn("TEXT", "none", (args) => {
      const v = args[0] ?? BLANK;
      const fmt = args[1] === undefined ? undefined : excelCoerceString(args[1]);
      if (!fmt || fmt.kind !== "string") return err(ExcelErrorCode.Value);
      if (v.kind === "error") return v;
      if (v.kind === "number") return str(formatWithExcelFormat(v.value, fmt.value));
      if (v.kind === "string") return str(formatTextWithExcelFormat(v.value, fmt.value));
      if (v.kind === "boolean") return str(v.value ? "TRUE" : "FALSE");
      return str("");
    }),
  );
  add(
    fn("VALUE", "none", (args) => excelCoerceNumber(args[0] ?? BLANK)),
  );
  add(
    fn("FIND", "none", (args) => {
      const find = args[0];
      const within = args[1];
      const start = excelCoerceNumber(args[2] ?? num(1));
      if (find?.kind !== "string" || within?.kind !== "string" || start.kind !== "number") {
        return err(ExcelErrorCode.Value);
      }
      const idx = within.value.indexOf(find.value, Math.max(0, start.value - 1));
      if (idx < 0) return err(ExcelErrorCode.Value);
      return num(idx + 1);
    }),
  );
  add(
    fn("SUBSTITUTE", "none", (args) => {
      const text = args[0];
      const oldT = args[1];
      const newT = args[2];
      const instance = args[3] !== undefined ? excelCoerceNumber(args[3]) : undefined;
      if (text?.kind !== "string" || oldT?.kind !== "string" || newT?.kind !== "string") {
        return err(ExcelErrorCode.Value);
      }
      if (instance !== undefined && instance.kind === "error") return instance;
      if (instance !== undefined && instance.kind !== "number") return err(ExcelErrorCode.Value);
      if (oldT.value.length === 0) return text;
      if (instance === undefined) return str(text.value.split(oldT.value).join(newT.value));
      const which = Math.floor(instance.value);
      if (which <= 0) return err(ExcelErrorCode.Value);
      let idx = -1;
      let pos = 0;
      for (let i = 0; i < which; i++) {
        idx = text.value.indexOf(oldT.value, pos);
        if (idx < 0) return text;
        pos = idx + oldT.value.length;
      }
      return str(
        text.value.slice(0, idx) + newT.value + text.value.slice(idx + oldT.value.length),
      );
    }),
  );

  // Lookup
  // Excel sort order for approximate matching: numbers < text (case-insensitive) < FALSE < TRUE.
  const orderOf = (v: ExcelValue): number => (v.kind === "number" ? 0 : v.kind === "string" ? 1 : v.kind === "boolean" ? 2 : 3);
  const compareForMatch = (a: ExcelValue, b: ExcelValue): number => {
    const oa = orderOf(a);
    const ob = orderOf(b);
    if (oa !== ob) return oa - ob;
    if (a.kind === "number" && b.kind === "number") return a.value - b.value;
    if (a.kind === "string" && b.kind === "string") return a.value.toLowerCase() < b.value.toLowerCase() ? -1 : a.value.toLowerCase() > b.value.toLowerCase() ? 1 : 0;
    if (a.kind === "boolean" && b.kind === "boolean") return (a.value ? 1 : 0) - (b.value ? 1 : 0);
    return 0;
  };
  // Returns the 0-based position for MATCH over a flat value list.
  const matchInList = (lookup: ExcelValue, values: ExcelValue[], matchType: number): number => {
    if (matchType === 0) {
      for (let i = 0; i < values.length; i++) {
        const cmp = excelCompare(lookup, values[i]!, "=");
        if (cmp.kind === "boolean" && cmp.value) return i;
      }
      return -1;
    }
    if (matchType === 1) {
      // Largest value <= lookup (list is expected in ascending order).
      let best = -1;
      for (let i = 0; i < values.length; i++) {
        if (compareForMatch(values[i]!, lookup) <= 0) best = i;
        else break;
      }
      return best;
    }
    // matchType === -1: smallest value >= lookup (list in descending order).
    let best = -1;
    for (let i = 0; i < values.length; i++) {
      if (compareForMatch(values[i]!, lookup) >= 0) best = i;
      else break;
    }
    return best;
  };
  add(
    fn("INDEX", "none", (args) => {
      const arr = args[0];
      if (!arr || arr.kind !== "array") return arr ?? err(ExcelErrorCode.Ref);
      const row = excelCoerceNumber(args[1] ?? num(1));
      if (row.kind !== "number") return err(ExcelErrorCode.Value);
      const hasCol = args[2] !== undefined && args[2].kind !== "omitted";
      const col = hasCol ? excelCoerceNumber(args[2]!) : num(1);
      if (col.kind !== "number") return err(ExcelErrorCode.Value);
      const { width, height, values } = arr;
      if (!hasCol) {
        // Single-index form: a one-row array is indexed by column, a one-column
        // array by row, and a 2-D array returns the whole row.
        if (height === 1) {
          const c = row.value - 1;
          return c >= 0 && c < width ? values[c]! : err(ExcelErrorCode.Ref);
        }
        if (width === 1) {
          const r = row.value - 1;
          return r >= 0 && r < height ? values[r]! : err(ExcelErrorCode.Ref);
        }
        const r = row.value - 1;
        if (r < 0 || r >= height) return err(ExcelErrorCode.Ref);
        return { kind: "array", width, height: 1, values: values.slice(r * width, (r + 1) * width) };
      }
      // row_num = 0 returns the whole column; column_num = 0 returns the whole row.
      if (row.value === 0 && col.value >= 1 && col.value <= width) {
        const out: ExcelValue[] = [];
        for (let r = 0; r < height; r++) out.push(values[r * width + (col.value - 1)]!);
        return { kind: "array", width: 1, height, values: out };
      }
      if (col.value === 0 && row.value >= 1 && row.value <= height) {
        return { kind: "array", width, height: 1, values: values.slice((row.value - 1) * width, row.value * width) };
      }
      const r = row.value - 1;
      const c = col.value - 1;
      if (r < 0 || r >= height || c < 0 || c >= width) return err(ExcelErrorCode.Ref);
      return values[r * width + c]!;
    }),
  );
  add(
    fn("MATCH", "none", (args) => {
      const lookup = args[0] ?? BLANK;
      const arr = args[1];
      if (!arr || arr.kind !== "array") return err(ExcelErrorCode.NA);
      const typeArg = args[2] === undefined || args[2].kind === "omitted" ? num(1) : excelCoerceNumber(args[2]);
      if (typeArg.kind !== "number") return err(ExcelErrorCode.Value);
      const matchType = typeArg.value === 0 ? 0 : typeArg.value > 0 ? 1 : -1;
      const pos = matchInList(lookup, arr.values, matchType);
      return pos < 0 ? err(ExcelErrorCode.NA) : num(pos + 1);
    }),
  );
  add(
    fn("VLOOKUP", "none", (args) => {
      const lookup = args[0] ?? BLANK;
      const table = args[1];
      const colIdx = excelCoerceNumber(args[2] ?? num(1));
      if (!table || table.kind !== "array" || colIdx.kind !== "number") return err(ExcelErrorCode.Ref);
      if (colIdx.value < 1 || colIdx.value > table.width) return err(ExcelErrorCode.Ref);
      const approx = args[3] !== undefined && args[3].kind !== "omitted"
        ? excelCoerceBoolean(args[3])
        : { kind: "boolean", value: true };
      const firstCol: ExcelValue[] = [];
      for (let r = 0; r < table.height; r++) firstCol.push(table.values[r * table.width] ?? BLANK);
      const isApprox = approx.kind === "boolean" ? approx.value : true;
      const pos = matchInList(lookup, firstCol, isApprox ? 1 : 0);
      if (pos < 0) return err(ExcelErrorCode.NA);
      return table.values[pos * table.width + (colIdx.value - 1)] ?? err(ExcelErrorCode.Ref);
    }),
  );
  add(
    fn("HLOOKUP", "none", (args) => {
      const lookup = args[0] ?? BLANK;
      const table = args[1];
      const rowIdx = excelCoerceNumber(args[2] ?? num(1));
      if (!table || table.kind !== "array" || rowIdx.kind !== "number") return err(ExcelErrorCode.Ref);
      if (rowIdx.value < 1 || rowIdx.value > table.height) return err(ExcelErrorCode.Ref);
      const approx = args[3] !== undefined && args[3].kind !== "omitted"
        ? excelCoerceBoolean(args[3])
        : { kind: "boolean", value: true };
      const firstRow: ExcelValue[] = [];
      for (let c = 0; c < table.width; c++) firstRow.push(table.values[c] ?? BLANK);
      const isApprox = approx.kind === "boolean" ? approx.value : true;
      const pos = matchInList(lookup, firstRow, isApprox ? 1 : 0);
      if (pos < 0) return err(ExcelErrorCode.NA);
      return table.values[(rowIdx.value - 1) * table.width + pos] ?? err(ExcelErrorCode.Ref);
    }),
  );
  add(
    fn("CHOOSE", "none", (args) => {
      const idx = excelCoerceNumber(args[0] ?? BLANK);
      if (idx.kind !== "number") return idx;
      const i = Math.floor(idx.value);
      if (i < 1 || i >= args.length) return err(ExcelErrorCode.Value);
      return args[i] ?? err(ExcelErrorCode.Value);
    }),
  );
  add(
    fn("XLOOKUP", "none", (args) => {
      const lookup = args[0] ?? BLANK;
      const lookupArr = args[1];
      const returnArr = args[2];
      if (!lookupArr || lookupArr.kind !== "array" || !returnArr || returnArr.kind !== "array") {
        return err(ExcelErrorCode.Value);
      }
      if (lookupArr.width > 1 && lookupArr.height > 1) return err(ExcelErrorCode.Value);
      const vertical = lookupArr.height >= lookupArr.width;
      const count = vertical ? lookupArr.height : lookupArr.width;
      if ((vertical && returnArr.height !== count) || (!vertical && returnArr.width !== count)) {
        return err(ExcelErrorCode.Value);
      }
      const matchModeValue = args[4] === undefined ? num(0) : excelCoerceNumber(args[4]);
      const searchModeValue = args[5] === undefined ? num(1) : excelCoerceNumber(args[5]);
      if (matchModeValue.kind !== "number" || searchModeValue.kind !== "number") return err(ExcelErrorCode.Value);
      const matchMode = Math.trunc(matchModeValue.value);
      const searchMode = Math.trunc(searchModeValue.value);
      if (![0, -1, 1, 2].includes(matchMode) || ![1, -1, 2, -2].includes(searchMode)) {
        return err(ExcelErrorCode.Value);
      }

      const itemAt = (index: number): ExcelValue =>
        vertical ? lookupArr.values[index]! : lookupArr.values[index]!;
      const compareValues = (a: ExcelValue, b: ExcelValue): number => {
        const eq = excelCompare(a, b, "=");
        if (eq.kind === "boolean" && eq.value) return 0;
        const lt = excelCompare(a, b, "<");
        if (lt.kind === "boolean" && lt.value) return -1;
        return 1;
      };
      const exactMatch = (candidate: ExcelValue): boolean => {
        if (matchMode === 2) {
          if (lookup.kind !== "string" || candidate.kind !== "string") return false;
          return matchesWildcardPattern(candidate.value, lookup.value);
        }
        const cmp = excelCompare(lookup, candidate, "=");
        return cmp.kind === "boolean" && cmp.value;
      };

      const reverse = searchMode === -1 || searchMode === -2;
      let found = -1;
      const indices = Array.from({ length: count }, (_, i) => reverse ? count - 1 - i : i);
      for (const i of indices) {
        if (exactMatch(itemAt(i))) {
          found = i;
          break;
        }
      }

      if (found < 0 && (matchMode === -1 || matchMode === 1)) {
        let bestIndex = -1;
        let bestDistance: number | undefined;
        for (const i of indices) {
          const cmp = compareValues(itemAt(i), lookup);
          const eligible = matchMode === -1 ? cmp < 0 : cmp > 0;
          if (!eligible) continue;
          const candidate = itemAt(i);
          // Numeric distance selects the closest approximate value. For text or
          // mixed types, retain the first eligible value in search order.
          const distance = lookup.kind === "number" && candidate.kind === "number"
            ? Math.abs(lookup.value - candidate.value)
            : 0;
          if (bestIndex < 0 || bestDistance === undefined || distance < bestDistance) {
            bestIndex = i;
            bestDistance = distance;
          }
        }
        found = bestIndex;
      }

      if (found < 0) return args[3] ?? err(ExcelErrorCode.NA);
      if (vertical) {
        const values: ExcelValue[] = [];
        for (let c = 0; c < returnArr.width; c++) values.push(returnArr.values[found * returnArr.width + c] ?? BLANK);
        return values.length === 1
          ? values[0]!
          : { kind: "array", width: values.length, height: 1, values };
      }
      const values: ExcelValue[] = [];
      for (let r = 0; r < returnArr.height; r++) values.push(returnArr.values[r * returnArr.width + found] ?? BLANK);
      return values.length === 1
        ? values[0]!
        : { kind: "array", width: 1, height: values.length, values };
    }),
  );

  // Date
  add(
    fn("DATE", "none", (args) => {
      const y = excelCoerceNumber(args[0] ?? BLANK);
      const m = excelCoerceNumber(args[1] ?? BLANK);
      const d = excelCoerceNumber(args[2] ?? BLANK);
      if (y.kind !== "number" || m.kind !== "number" || d.kind !== "number") return err(ExcelErrorCode.Value);
      const serial = serialFromDateParts1900(y.value, m.value, d.value);
      return serial === null ? err(ExcelErrorCode.Num) : num(serial);
    }),
  );
  add(fn("TODAY", "semi-volatile", (args, ctx) => {
    void args;
    return num(ctx.todaySerial());
  }));
  add(fn("NOW", "volatile", (args, ctx) => {
    void args;
    return num(ctx.todaySerial() + (Date.now() % 86400000) / 86400000);
  }));
  add(fn("YEAR", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    if (n.value < 0) return err(ExcelErrorCode.Num);
    const parts = serialToDateParts1900(n.value);
    return parts ? num(parts.year) : err(ExcelErrorCode.Num);
  }));
  add(fn("MONTH", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    if (n.value < 0) return err(ExcelErrorCode.Num);
    const parts = serialToDateParts1900(n.value);
    return parts ? num(parts.month) : err(ExcelErrorCode.Num);
  }));
  add(fn("DAY", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    if (n.value < 0) return err(ExcelErrorCode.Num);
    const parts = serialToDateParts1900(n.value);
    return parts ? num(parts.day) : err(ExcelErrorCode.Num);
  }));

  // Info
  add(fn("ISBLANK", "none", (args) => bool((args[0] ?? BLANK).kind === "blank")));
  add(fn("ISERROR", "none", (args) => bool((args[0] ?? BLANK).kind === "error")));
  add(fn("ISNUMBER", "none", (args) => bool((args[0] ?? BLANK).kind === "number")));
  add(fn("ISTEXT", "none", (args) => bool((args[0] ?? BLANK).kind === "string")));
  add(fn("N", "none", (args) => {
    // Excel's N: numbers pass through, TRUE->1 / FALSE->0, errors propagate,
    // and everything else (including numeric text) becomes 0.
    const v = args[0] ?? BLANK;
    if (v.kind === "error") return v;
    if (v.kind === "number") return v;
    if (v.kind === "boolean") return num(v.value ? 1 : 0);
    if (v.kind === "array") {
      const first = v.values[0] ?? BLANK;
      if (first.kind === "number") return first;
      if (first.kind === "boolean") return num(first.value ? 1 : 0);
      if (first.kind === "error") return first;
      return num(0);
    }
    return num(0);
  }));
  add(fn("NA", "none", () => err(ExcelErrorCode.NA)));

  // Dynamic array
  add(
    fn("FILTER", "none", (args) => {
      const arr = args[0];
      const include = args[1];
      if (!arr || arr.kind !== "array" || !include || include.kind !== "array") {
        return err(ExcelErrorCode.Value);
      }
      const out: ExcelValue[] = [];
      for (let i = 0; i < arr.height; i++) {
        const flag = include.values[i];
        const b = excelCoerceBoolean(flag ?? BLANK);
        if (b.kind === "boolean" && b.value) {
          for (let c = 0; c < arr.width; c++) out.push(arr.values[i * arr.width + c] ?? BLANK);
        }
      }
      if (out.length === 0) return args[2] ?? err(ExcelErrorCode.Calc);
      return { kind: "array", width: arr.width, height: out.length / arr.width, values: out };
    }),
  );
  add(
    fn("UNIQUE", "none", (args) => {
      const arr = args[0];
      if (!arr || arr.kind !== "array") return err(ExcelErrorCode.Value);
      const byColValue = args[1] === undefined ? bool(false) : excelCoerceBoolean(args[1]);
      const exactlyOnceValue = args[2] === undefined ? bool(false) : excelCoerceBoolean(args[2]);
      if (byColValue.kind !== "boolean" || exactlyOnceValue.kind !== "boolean") return err(ExcelErrorCode.Value);
      const byCol = byColValue.value;
      const unitCount = byCol ? arr.width : arr.height;
      const unitSize = byCol ? arr.height : arr.width;
      const unitAt = (index: number): ExcelValue[] => {
        const out: ExcelValue[] = [];
        for (let j = 0; j < unitSize; j++) {
          out.push(byCol ? arr.values[j * arr.width + index]! : arr.values[index * arr.width + j]!);
        }
        return out;
      };
      const counts = new Map<string, number>();
      const units: Array<{ key: string; values: ExcelValue[] }> = [];
      for (let i = 0; i < unitCount; i++) {
        const values = unitAt(i);
        const key = JSON.stringify(values);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        units.push({ key, values });
      }
      const seen = new Set<string>();
      const selected: ExcelValue[][] = [];
      for (const unit of units) {
        if (exactlyOnceValue.value ? counts.get(unit.key) !== 1 : seen.has(unit.key)) continue;
        seen.add(unit.key);
        selected.push(unit.values);
      }
      if (selected.length === 0) return err(ExcelErrorCode.Calc);
      const values: ExcelValue[] = [];
      if (byCol) {
        for (let r = 0; r < arr.height; r++) {
          for (const unit of selected) values.push(unit[r] ?? BLANK);
        }
        return { kind: "array", width: selected.length, height: arr.height, values };
      }
      for (const unit of selected) values.push(...unit);
      return { kind: "array", width: arr.width, height: selected.length, values };
    }),
  );

  add(
    fn("SORT", "none", (args) => {
      const arr = args[0];
      if (!arr || arr.kind !== "array") return err(ExcelErrorCode.Value);
      const sortIndexValue = args[1] === undefined ? num(1) : excelCoerceNumber(args[1]);
      const sortOrderValue = args[2] === undefined ? num(1) : excelCoerceNumber(args[2]);
      const byColValue = args[3] === undefined ? bool(false) : excelCoerceBoolean(args[3]);
      if (sortIndexValue.kind !== "number" || sortOrderValue.kind !== "number" || byColValue.kind !== "boolean") {
        return err(ExcelErrorCode.Value);
      }
      const sortIndex = Math.trunc(sortIndexValue.value);
      const sortOrder = Math.trunc(sortOrderValue.value);
      const byCol = byColValue.value;
      if (![1, -1].includes(sortOrder)) return err(ExcelErrorCode.Value);
      const dimension = byCol ? arr.width : arr.height;
      if (sortIndex < 1 || sortIndex > (byCol ? arr.height : arr.width)) return err(ExcelErrorCode.Value);
      const compareValues = (a: ExcelValue | undefined, b: ExcelValue | undefined): number => {
        const x = a ?? BLANK;
        const y = b ?? BLANK;
        const eq = excelCompare(x, y, "=");
        if (eq.kind === "boolean" && eq.value) return 0;
        const lt = excelCompare(x, y, "<");
        return lt.kind === "boolean" && lt.value ? -1 : 1;
      };
      const indexes = Array.from({ length: dimension }, (_, i) => i);
      indexes.sort((ai, bi) => {
        const av = byCol ? arr.values[(sortIndex - 1) * arr.width + ai] : arr.values[ai * arr.width + sortIndex - 1];
        const bv = byCol ? arr.values[(sortIndex - 1) * arr.width + bi] : arr.values[bi * arr.width + sortIndex - 1];
        return compareValues(av, bv) * sortOrder;
      });
      const values: ExcelValue[] = [];
      if (byCol) {
        for (let r = 0; r < arr.height; r++) {
          for (const c of indexes) values.push(arr.values[r * arr.width + c] ?? BLANK);
        }
      } else {
        for (const r of indexes) {
          for (let c = 0; c < arr.width; c++) values.push(arr.values[r * arr.width + c] ?? BLANK);
        }
      }
      return { kind: "array", width: arr.width, height: arr.height, values };
    }),
  );

  add(
    fn("SEQUENCE", "none", (args) => {
      const rows = excelCoerceNumber(args[0] ?? num(1));
      const cols = excelCoerceNumber(args[1] ?? num(1));
      const start = excelCoerceNumber(args[2] ?? num(1));
      const step = excelCoerceNumber(args[3] ?? num(1));
      if (rows.kind !== "number" || cols.kind !== "number" || start.kind !== "number" || step.kind !== "number") {
        return err(ExcelErrorCode.Value);
      }
      const values: ExcelValue[] = [];
      let v = start.value;
      for (let r = 0; r < rows.value; r++) {
        for (let c = 0; c < cols.value; c++) {
          values.push(num(v));
          v += step.value;
        }
      }
      return { kind: "array", width: cols.value, height: rows.value, values };
    }),
  );
  add(
    fn("RANDARRAY", "volatile", (args, ctx) => {
      const rows = excelCoerceNumber(args[0] ?? num(1));
      const cols = excelCoerceNumber(args[1] ?? num(1));
      const min = excelCoerceNumber(args[2] ?? num(0));
      const max = excelCoerceNumber(args[3] ?? num(1));
      const integerValue = args[4] === undefined ? bool(false) : excelCoerceBoolean(args[4]);
      if (rows.kind !== "number" || cols.kind !== "number" || min.kind !== "number" || max.kind !== "number" || integerValue.kind !== "boolean") {
        return err(ExcelErrorCode.Value);
      }
      if (min.value > max.value) return err(ExcelErrorCode.Value);
      const rh = Math.max(1, Math.floor(rows.value));
      const cw = Math.max(1, Math.floor(cols.value));
      const values: ExcelValue[] = [];
      for (let i = 0; i < rh * cw; i++) {
        const random = ctx.random();
        values.push(num(integerValue.value
          ? Math.floor(min.value + random * (max.value - min.value + 1))
          : min.value + random * (max.value - min.value)));
      }
      return { kind: "array", width: cw, height: rh, values };
    }),
  );

  add(
    fn("TOCOL", "none", (args) => {
      const arr = args[0];
      const input = arr?.kind === "array" ? arr : { kind: "array" as const, width: 1, height: 1, values: [arr ?? BLANK] };
      const ignoreValue = args[1] === undefined ? num(0) : excelCoerceNumber(args[1]);
      const scanValue = args[2] === undefined ? bool(false) : excelCoerceBoolean(args[2]);
      if (ignoreValue.kind !== "number" || scanValue.kind !== "boolean") return err(ExcelErrorCode.Value);
      const ignore = Math.trunc(ignoreValue.value);
      if (![0, 1, 2, 3].includes(ignore)) return err(ExcelErrorCode.Value);
      const keep = (v: ExcelValue): boolean =>
        !((ignore === 1 || ignore === 3) && (v.kind === "blank" || v.kind === "omitted")) &&
        !((ignore === 2 || ignore === 3) && v.kind === "error");
      const values: ExcelValue[] = [];
      if (scanValue.value) {
        for (let c = 0; c < input.width; c++) for (let r = 0; r < input.height; r++) {
          const v = input.values[r * input.width + c] ?? BLANK;
          if (keep(v)) values.push(v);
        }
      } else {
        for (const v of input.values) if (keep(v)) values.push(v);
      }
      return { kind: "array", width: 1, height: values.length, values };
    }),
  );
  add(
    fn("TOROW", "none", (args) => {
      const arr = args[0];
      const input = arr?.kind === "array" ? arr : { kind: "array" as const, width: 1, height: 1, values: [arr ?? BLANK] };
      const ignoreValue = args[1] === undefined ? num(0) : excelCoerceNumber(args[1]);
      const scanValue = args[2] === undefined ? bool(false) : excelCoerceBoolean(args[2]);
      if (ignoreValue.kind !== "number" || scanValue.kind !== "boolean") return err(ExcelErrorCode.Value);
      const ignore = Math.trunc(ignoreValue.value);
      if (![0, 1, 2, 3].includes(ignore)) return err(ExcelErrorCode.Value);
      const keep = (v: ExcelValue): boolean =>
        !((ignore === 1 || ignore === 3) && (v.kind === "blank" || v.kind === "omitted")) &&
        !((ignore === 2 || ignore === 3) && v.kind === "error");
      const values: ExcelValue[] = [];
      if (scanValue.value) {
        for (let c = 0; c < input.width; c++) for (let r = 0; r < input.height; r++) {
          const v = input.values[r * input.width + c] ?? BLANK;
          if (keep(v)) values.push(v);
        }
      } else {
        for (const v of input.values) if (keep(v)) values.push(v);
      }
      return { kind: "array", width: values.length, height: 1, values };
    }),
  );
  add(fn("RAND", "volatile", (_a, ctx) => num(ctx.random())));
  add(fn("RANDBETWEEN", "volatile", (args, ctx) => {
    const lo = excelCoerceNumber(args[0] ?? num(0));
    const hi = excelCoerceNumber(args[1] ?? num(1));
    if (lo.kind !== "number" || hi.kind !== "number") return err(ExcelErrorCode.Value);
    const r = ctx.random();
    return num(Math.floor(r * (hi.value - lo.value + 1)) + lo.value);
  }));

  // Additional math
  add(fn("ROUNDUP", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const d = excelCoerceNumber(args[1] ?? num(0));
    if (n.kind !== "number" || d.kind !== "number") return err(ExcelErrorCode.Value);
    const f = 10 ** Math.floor(d.value);
    return num(Math.sign(n.value) * Math.ceil(Math.abs(n.value) * f) / f);
  }));
  add(fn("ROUNDDOWN", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const d = excelCoerceNumber(args[1] ?? num(0));
    if (n.kind !== "number" || d.kind !== "number") return err(ExcelErrorCode.Value);
    const f = 10 ** Math.floor(d.value);
    return num(Math.sign(n.value) * Math.floor(Math.abs(n.value) * f) / f);
  }));
  add(fn("CEILING", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const sig = excelCoerceNumber(args[1] ?? num(1));
    if (n.kind !== "number" || sig.kind !== "number" || sig.value === 0) return err(ExcelErrorCode.Value);
    return num(Math.ceil(n.value / sig.value) * sig.value);
  }));
  add(fn("CEILING.MATH", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const sig = excelCoerceNumber(args[1] ?? num(1));
    if (n.kind !== "number" || sig.kind !== "number" || sig.value === 0) return err(ExcelErrorCode.Value);
    return num(Math.ceil(n.value / sig.value) * sig.value);
  }));
  add(fn("FLOOR", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const sig = excelCoerceNumber(args[1] ?? num(1));
    if (n.kind !== "number" || sig.kind !== "number" || sig.value === 0) return err(ExcelErrorCode.Value);
    return num(Math.floor(n.value / sig.value) * sig.value);
  }));
  add(fn("FLOOR.MATH", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const sig = excelCoerceNumber(args[1] ?? num(1));
    if (n.kind !== "number" || sig.kind !== "number" || sig.value === 0) return err(ExcelErrorCode.Value);
    return num(Math.floor(n.value / sig.value) * sig.value);
  }));
  add(fn("LOG", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const base = excelCoerceNumber(args[1] ?? num(10));
    if (n.kind !== "number" || base.kind !== "number") return err(ExcelErrorCode.Value);
    if (n.value <= 0 || base.value <= 0 || base.value === 1) return err(ExcelErrorCode.Num);
    return num(Math.log(n.value) / Math.log(base.value));
  }));
  add(fn("LOG10", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number" || n.value <= 0) return err(ExcelErrorCode.Num);
    return num(Math.log10(n.value));
  }));
  add(fn("LN", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number" || n.value <= 0) return err(ExcelErrorCode.Num);
    return num(Math.log(n.value));
  }));
  add(fn("EXP", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    return num(Math.exp(n.value));
  }));
  add(fn("FACT", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number" || n.value < 0) return err(ExcelErrorCode.Num);
    let f = 1;
    for (let i = 2; i <= Math.floor(n.value); i++) f *= i;
    return num(f);
  }));
  add(fn("COMBIN", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const k = excelCoerceNumber(args[1] ?? BLANK);
    if (n.kind !== "number" || k.kind !== "number") return err(ExcelErrorCode.Value);
    const ni = Math.floor(n.value);
    const ki = Math.floor(k.value);
    if (ki < 0 || ki > ni) return err(ExcelErrorCode.Num);
    let r = 1;
    for (let i = 0; i < ki; i++) r = (r * (ni - i)) / (i + 1);
    return num(Math.round(r));
  }));
  add(fn("EVEN", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    const v = Math.ceil(Math.abs(n.value));
    const r = v % 2 === 0 ? v : v + 1;
    return num(n.value >= 0 ? r : -r);
  }));
  add(fn("ODD", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    const v = Math.ceil(Math.abs(n.value));
    const r = v % 2 === 1 ? v : v + 1;
    return num(n.value >= 0 ? r : -r);
  }));
  add(fn("TRUNC", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const d = excelCoerceNumber(args[1] ?? num(0));
    if (n.kind !== "number" || d.kind !== "number") return err(ExcelErrorCode.Value);
    const f = 10 ** Math.floor(d.value);
    return num(Math.trunc(n.value * f) / f);
  }));

  // Additional statistical
  add(fn("MEDIAN", "none", (args) => {
    const nums: number[] = [];
    for (const v of flattenArgs(args)) if (v.kind === "number") nums.push(v.value);
    if (nums.length === 0) return err(ExcelErrorCode.Num);
    nums.sort((a, b) => a - b);
    const mid = Math.floor(nums.length / 2);
    return num(nums.length % 2 ? nums[mid]! : (nums[mid - 1]! + nums[mid]!) / 2);
  }));
  add(fn("LARGE", "none", (args) => {
    const arr = args[0];
    const k = excelCoerceNumber(args[1] ?? num(1));
    if (!arr || arr.kind !== "array" || k.kind !== "number") return err(ExcelErrorCode.Value);
    const nums = arr.values.filter((v) => v.kind === "number").map((v) => (v as { value: number }).value);
    nums.sort((a, b) => b - a);
    const i = Math.floor(k.value) - 1;
    return i >= 0 && i < nums.length ? num(nums[i]!) : err(ExcelErrorCode.Num);
  }));
  add(fn("SMALL", "none", (args) => {
    const arr = args[0];
    const k = excelCoerceNumber(args[1] ?? num(1));
    if (!arr || arr.kind !== "array" || k.kind !== "number") return err(ExcelErrorCode.Value);
    const nums = arr.values.filter((v) => v.kind === "number").map((v) => (v as { value: number }).value);
    nums.sort((a, b) => a - b);
    const i = Math.floor(k.value) - 1;
    return i >= 0 && i < nums.length ? num(nums[i]!) : err(ExcelErrorCode.Num);
  }));
  add(fn("RANK", "none", (args) => {
    const val = excelCoerceNumber(args[0] ?? BLANK);
    const arr = args[1];
    const order = excelCoerceNumber(args[2] ?? num(0));
    if (val.kind !== "number" || !arr || arr.kind !== "array") return err(ExcelErrorCode.Value);
    const nums = arr.values.filter((v) => v.kind === "number").map((v) => (v as { value: number }).value);
    const asc = order.kind === "number" && order.value !== 0;
    nums.sort((a, b) => (asc ? a - b : b - a));
    const idx = nums.indexOf(val.value);
    return idx >= 0 ? num(idx + 1) : err(ExcelErrorCode.NA);
  }));
  add(fn("RANK.EQ", "none", (args) => {
    const val = excelCoerceNumber(args[0] ?? BLANK);
    const arr = args[1];
    const order = excelCoerceNumber(args[2] ?? num(0));
    if (val.kind !== "number" || !arr || arr.kind !== "array") return err(ExcelErrorCode.Value);
    const nums = arr.values.filter((v) => v.kind === "number").map((v) => (v as { value: number }).value);
    const asc = order.kind === "number" && order.value !== 0;
    nums.sort((a, b) => (asc ? a - b : b - a));
    const idx = nums.indexOf(val.value);
    return idx >= 0 ? num(idx + 1) : err(ExcelErrorCode.NA);
  }));
  add(fn("STDEV", "none", (args) => {
    const nums: number[] = [];
    for (const v of flattenArgs(args)) if (v.kind === "number") nums.push(v.value);
    if (nums.length < 2) return err(ExcelErrorCode.Div0);
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    const variance = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (nums.length - 1);
    return num(Math.sqrt(variance));
  }));
  add(fn("STDEV.S", "none", (args) => {
    const nums: number[] = [];
    for (const v of flattenArgs(args)) if (v.kind === "number") nums.push(v.value);
    if (nums.length < 2) return err(ExcelErrorCode.Div0);
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    const variance = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (nums.length - 1);
    return num(Math.sqrt(variance));
  }));
  add(fn("VAR", "none", (args) => {
    const nums: number[] = [];
    for (const v of flattenArgs(args)) if (v.kind === "number") nums.push(v.value);
    if (nums.length < 2) return err(ExcelErrorCode.Div0);
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    return num(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (nums.length - 1));
  }));

  // COUNTIF / SUMIF / AVERAGEIF / COUNTIFS / SUMIFS / SUMPRODUCT
  add(fn("COUNTIF", "none", (args) => {
    const range = args[0];
    const criteria = args[1] ?? BLANK;
    if (!range || range.kind !== "array") return num(0);
    let count = 0;
    for (const v of range.values) if (matchesCriteria(v, criteria)) count++;
    return num(count);
  }));
  add(fn("COUNTIFS", "none", (args) => {
    if (args.length < 2 || args.length % 2 !== 0) return err(ExcelErrorCode.Value);
    const ranges: ExcelValue[][] = [];
    const criteria: ExcelValue[] = [];
    for (let i = 0; i < args.length; i += 2) {
      const r = args[i]!;
      ranges.push(r.kind === "array" ? r.values : [r]);
      criteria.push(args[i + 1] ?? BLANK);
    }
    const len = ranges[0]!.length;
    let count = 0;
    for (let i = 0; i < len; i++) {
      if (ranges.every((r, j) => matchesCriteria(r[i] ?? BLANK, criteria[j]!))) count++;
    }
    return num(count);
  }));
  add(fn("SUMIF", "none", (args) => {
    const range = args[0];
    const criteria = args[1] ?? BLANK;
    const sumRange = args[2] ?? range;
    if (!range || range.kind !== "array") return num(0);
    const sums = sumRange?.kind === "array" ? sumRange.values : range.values;
    let s = 0;
    for (let i = 0; i < range.values.length; i++) {
      if (matchesCriteria(range.values[i]!, criteria)) {
        const sv = sums[i];
        if (sv?.kind === "number") s += sv.value;
      }
    }
    return num(s);
  }));
  add(fn("SUMIFS", "none", (args) => {
    const sumRange = args[0];
    if (!sumRange || sumRange.kind !== "array") return num(0);
    if (args.length < 3 || (args.length - 1) % 2 !== 0) return err(ExcelErrorCode.Value);
    const ranges: ExcelValue[][] = [];
    const criteria: ExcelValue[] = [];
    for (let i = 1; i < args.length; i += 2) {
      const r = args[i]!;
      ranges.push(r.kind === "array" ? r.values : [r]);
      criteria.push(args[i + 1] ?? BLANK);
    }
    let s = 0;
    for (let i = 0; i < sumRange.values.length; i++) {
      if (ranges.every((r, j) => matchesCriteria(r[i] ?? BLANK, criteria[j]!))) {
        const sv = sumRange.values[i];
        if (sv?.kind === "number") s += sv.value;
      }
    }
    return num(s);
  }));
  add(fn("AVERAGEIF", "none", (args) => {
    const range = args[0];
    const criteria = args[1] ?? BLANK;
    const avgRange = args[2] ?? range;
    if (!range || range.kind !== "array") return err(ExcelErrorCode.Div0);
    const sums = avgRange?.kind === "array" ? avgRange.values : range.values;
    let s = 0;
    let c = 0;
    for (let i = 0; i < range.values.length; i++) {
      if (matchesCriteria(range.values[i]!, criteria)) {
        const sv = sums[i];
        if (sv?.kind === "number") { s += sv.value; c++; }
      }
    }
    return c ? num(s / c) : err(ExcelErrorCode.Div0);
  }));
  add(fn("SUMPRODUCT", "none", (args) => {
    const arrays = args.filter((a) => a?.kind === "array") as Extract<ExcelValue, { kind: "array" }>[];
    if (arrays.length === 0) return err(ExcelErrorCode.Value);
    const len = Math.min(...arrays.map((a) => a.values.length));
    let s = 0;
    for (let i = 0; i < len; i++) {
      let product = 1;
      for (const a of arrays) {
        const v = a.values[i];
        product *= v?.kind === "number" ? v.value : 0;
      }
      s += product;
    }
    return num(s);
  }));

  // Additional text
  add(fn("REPT", "none", (args) => {
    const s = args[0];
    const n = excelCoerceNumber(args[1] ?? num(0));
    if (!s || s.kind !== "string" || n.kind !== "number") return err(ExcelErrorCode.Value);
    if (n.value < 0) return err(ExcelErrorCode.Value);
    return str(s.value.repeat(Math.floor(n.value)));
  }));
  add(fn("EXACT", "none", (args) => {
    const a = args[0];
    const b = args[1];
    if (a?.kind === "string" && b?.kind === "string") return bool(a.value === b.value);
    return bool(false);
  }));
  add(fn("CLEAN", "none", (args) => {
    const s = args[0];
    if (!s || s.kind !== "string") return str("");
    return str(s.value.replace(/[\x00-\x1f]/g, ""));
  }));
  add(fn("CHAR", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    return str(String.fromCharCode(Math.floor(n.value)));
  }));
  add(fn("CODE", "none", (args) => {
    const s = args[0];
    if (!s || s.kind !== "string" || s.value.length === 0) return err(ExcelErrorCode.Value);
    return num(s.value.charCodeAt(0));
  }));
  add(fn("REPLACE", "none", (args) => {
    const s = args[0];
    const start = excelCoerceNumber(args[1] ?? num(1));
    const len = excelCoerceNumber(args[2] ?? num(0));
    const newText = args[3];
    if (!s || s.kind !== "string" || start.kind !== "number" || len.kind !== "number" || !newText || newText.kind !== "string") {
      return err(ExcelErrorCode.Value);
    }
    const i = Math.max(0, start.value - 1);
    return str(s.value.slice(0, i) + newText.value + s.value.slice(i + Math.max(0, len.value)));
  }));
  add(fn("SEARCH", "none", (args) => {
    const find = args[0];
    const within = args[1];
    const start = excelCoerceNumber(args[2] ?? num(1));
    if (find?.kind !== "string" || within?.kind !== "string" || start.kind !== "number") return err(ExcelErrorCode.Value);
    const idx = within.value.toLowerCase().indexOf(find.value.toLowerCase(), Math.max(0, start.value - 1));
    if (idx < 0) return err(ExcelErrorCode.Value);
    return num(idx + 1);
  }));
  add(fn("T", "none", (args) => {
    const v = args[0] ?? BLANK;
    return v.kind === "string" ? v : str("");
  }));
  add(fn("NUMBERVALUE", "none", (args) => {
    const textArg = args[0] ?? BLANK;
    if (textArg.kind === "number") return textArg;
    if (textArg.kind !== "string") return err(ExcelErrorCode.Value);
    const decRaw = args[1] === undefined || args[1].kind === "omitted" ? str(".") : excelCoerceString(args[1]);
    const grpRaw = args[2] === undefined || args[2].kind === "omitted" ? str(",") : excelCoerceString(args[2]);
    if (decRaw.kind !== "string" || grpRaw.kind !== "string" || decRaw.value.length !== 1) {
      return err(ExcelErrorCode.Value);
    }
    const decArg = decRaw;
    const grpArg = grpRaw;
    let s = textArg.value.trim();
    if (s === "") return num(0);
    // Trailing percent signs: each one divides by 100.
    let percentCount = 0;
    while (s.endsWith("%")) {
      percentCount++;
      s = s.slice(0, -1).trimEnd();
    }
    if (s.includes("%")) return err(ExcelErrorCode.Value);
    if (grpArg.value !== "" && grpArg.value !== decArg.value) {
      s = s.split(grpArg.value).join("");
    }
    if (decArg.value !== ".") s = s.split(decArg.value).join(".");
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return err(ExcelErrorCode.Value);
    const parsed = Number(s);
    if (!Number.isFinite(parsed)) return err(ExcelErrorCode.Value);
    return num(parsed / 100 ** percentCount);
  }));

  // Additional logical
  add(fn("IFS", "none", (args) => {
    for (let i = 0; i < args.length - 1; i += 2) {
      const cond = excelCoerceBoolean(args[i] ?? BLANK);
      if (cond.kind === "error") return cond;
      if (cond.kind === "boolean" && cond.value) return args[i + 1] ?? BLANK;
    }
    return err(ExcelErrorCode.NA);
  }));
  add(fn("SWITCH", "none", (args) => {
    const expr = args[0] ?? BLANK;
    for (let i = 1; i < args.length - 1; i += 2) {
      const cmp = excelCompare(expr, args[i]!, "=");
      if (cmp.kind === "boolean" && cmp.value) return args[i + 1] ?? BLANK;
    }
    return args.length % 2 === 0 ? args[args.length - 1] ?? err(ExcelErrorCode.NA) : err(ExcelErrorCode.NA);
  }));
  add(fn("IFNA", "none", (args) => {
    const v = args[0] ?? BLANK;
    if (v.kind === "error" && v.code === ExcelErrorCode.NA) return args[1] ?? BLANK;
    return v;
  }));
  add(fn("XOR", "none", (args) => {
    let trueCount = 0;
    for (const v of flattenArgs(args)) {
      const b = excelCoerceBoolean(v);
      if (b.kind === "error") return b;
      if (b.kind === "boolean" && b.value) trueCount++;
    }
    return bool(trueCount % 2 === 1);
  }));

  // Additional lookup
  add(fn("ROW", "none", (_args, ctx) => num(ctx.row + 1)));
  add(fn("COLUMN", "none", (_args, ctx) => num(ctx.column + 1)));
  add(fn("ROWS", "none", (args) => {
    const a = args[0];
    if (a?.kind === "array") return num(a.height);
    return num(1);
  }));
  add(fn("COLUMNS", "none", (args) => {
    const a = args[0];
    if (a?.kind === "array") return num(a.width);
    return num(1);
  }));
  add(fn("INDIRECT", "none", () => err(ExcelErrorCode.Ref)));
  add(fn("OFFSET", "none", () => err(ExcelErrorCode.Ref)));
  add(fn("TYPE", "none", (args) => {
    const v = args[0] ?? BLANK;
    if (v.kind === "number") return num(1);
    if (v.kind === "string") return num(2);
    if (v.kind === "boolean") return num(4);
    if (v.kind === "error") return num(16);
    if (v.kind === "array") return num(64);
    return num(1);
  }));
  add(fn("ISNA", "none", (args) => bool((args[0] ?? BLANK).kind === "error" && (args[0] as { code: string }).code === ExcelErrorCode.NA)));
  add(fn("ISLOGICAL", "none", (args) => bool((args[0] ?? BLANK).kind === "boolean")));
  add(fn("ISEVEN", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    return n.kind === "number" ? bool(Math.floor(n.value) % 2 === 0) : err(ExcelErrorCode.Value);
  }));
  add(fn("ISODD", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    return n.kind === "number" ? bool(Math.floor(n.value) % 2 === 1) : err(ExcelErrorCode.Value);
  }));

  // Trig
  add(fn("SIN", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(Math.sin(n.value)) : n; }));
  add(fn("COS", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(Math.cos(n.value)) : n; }));
  add(fn("TAN", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(Math.tan(n.value)) : n; }));
  add(fn("ASIN", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(Math.asin(n.value)) : n; }));
  add(fn("ACOS", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(Math.acos(n.value)) : n; }));
  add(fn("ATAN", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(Math.atan(n.value)) : n; }));
  add(fn("ATAN2", "none", (args) => {
    const x = excelCoerceNumber(args[0] ?? BLANK);
    const y = excelCoerceNumber(args[1] ?? BLANK);
    if (x.kind !== "number" || y.kind !== "number") return err(ExcelErrorCode.Value);
    return num(Math.atan2(y.value, x.value));
  }));
  add(fn("RADIANS", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(n.value * Math.PI / 180) : n; }));
  add(fn("DEGREES", "none", (args) => { const n = excelCoerceNumber(args[0] ?? BLANK); return n.kind === "number" ? num(n.value * 180 / Math.PI) : n; }));

  // Date extras
  add(fn("DATE", "none", (args) => {
    const y = excelCoerceNumber(args[0] ?? BLANK);
    const m = excelCoerceNumber(args[1] ?? BLANK);
    const d = excelCoerceNumber(args[2] ?? BLANK);
    if (y.kind !== "number" || m.kind !== "number" || d.kind !== "number") return err(ExcelErrorCode.Value);
    const serial = serialFromDateParts1900(y.value, m.value, d.value);
    return serial === null ? err(ExcelErrorCode.Num) : num(serial);
  }));
  add(fn("HOUR", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    const frac = n.value - Math.floor(n.value);
    return num(Math.floor(frac * 24) % 24);
  }));
  add(fn("MINUTE", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    const frac = n.value - Math.floor(n.value);
    return num(Math.floor(frac * 1440) % 60);
  }));
  add(fn("SECOND", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    if (n.kind !== "number") return n;
    const frac = n.value - Math.floor(n.value);
    return num(Math.floor(frac * 86400) % 60);
  }));
  add(fn("WEEKDAY", "none", (args) => {
    const n = excelCoerceNumber(args[0] ?? BLANK);
    const rtArg = args[1] !== undefined ? excelCoerceNumber(args[1]) : num(1);
    if (n.kind !== "number" || rtArg.kind !== "number") return n.kind !== "number" ? n : rtArg;
    const epoch = Date.UTC(1899, 11, 30);
    const d = new Date(epoch + n.value * 86400000);
    const wd = d.getUTCDay(); // 0=Sun ... 6=Sat
    const rt = Math.round(rtArg.value);
    switch (rt) {
      case 1:
      case 17:
        return num(wd + 1);
      case 2:
      case 11:
        return num(((wd + 6) % 7) + 1);
      case 3:
        return num((wd + 6) % 7);
      case 12:
        return num(((wd + 5) % 7) + 1);
      case 13:
        return num(((wd + 4) % 7) + 1);
      case 14:
        return num(((wd + 3) % 7) + 1);
      case 15:
        return num(((wd + 2) % 7) + 1);
      case 16:
        return num(((wd + 1) % 7) + 1);
      default:
        return err(ExcelErrorCode.Num);
    }
  }));
  add(fn("EOMONTH", "none", (args) => {
    const start = excelCoerceNumber(args[0] ?? BLANK);
    const months = excelCoerceNumber(args[1] ?? num(0));
    if (start.kind !== "number" || months.kind !== "number") return err(ExcelErrorCode.Value);
    const epoch = Date.UTC(1899, 11, 30);
    const d = new Date(epoch + start.value * 86400000);
    d.setUTCMonth(d.getUTCMonth() + months.value + 1, 0);
    return num(Math.round((d.getTime() - epoch) / 86400000));
  }));
  add(fn("DATEVALUE", "none", (args) => {
    const s = args[0];
    if (!s || s.kind !== "string") return err(ExcelErrorCode.Value);
    const d = Date.parse(s.value);
    if (isNaN(d)) return err(ExcelErrorCode.Value);
    return num(utcDateToSerial1900(new Date(d)));
  }));

  // Financial
  add(fn("PMT", "none", (args) => {
    const rate = excelCoerceNumber(args[0] ?? BLANK);
    const nper = excelCoerceNumber(args[1] ?? BLANK);
    const pv = excelCoerceNumber(args[2] ?? BLANK);
    if (rate.kind !== "number" || nper.kind !== "number" || pv.kind !== "number") return err(ExcelErrorCode.Value);
    if (rate.value === 0) return num(-pv.value / nper.value);
    const r = rate.value;
    return num((-pv.value * r * (1 + r) ** nper.value) / ((1 + r) ** nper.value - 1));
  }));

  registerExtraFunctions(add);
  registerFinancialFunctions(add);
  registerForecastFunctions(add);
  registerGoogleSheetsFunctions(add);
  registerStatisticalFunctions(add);
  registerDistributionFunctions(add);
  registerCompatibilityFunctions(add, reg);
  registerMissingFunctions(add, reg);
  registerDate2Functions(add);
  registerDatabaseFunctions(add);
  registerMath2Functions(add);
  registerEngineeringFunctions(add);
  registerFinancial2Functions(add);
  registerFormulaReplacementFunctions(add);
  registerFilterXmlFunction(add);

  return reg;
}
