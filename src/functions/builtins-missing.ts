/**
 * Additional missing Excel worksheet functions and stubs for out-of-scope/impossible
 * functions. These are registered by `src/functions/builtins.ts`.
 */
import {
  BLANK,
  bool,
  err,
  ExcelErrorCode,
  num,
  str,
  type ArrayValue,
  type ExcelValue,
} from "../model/value.js";
import { excelCoerceBoolean, excelCoerceNumber, excelCoerceString, excelCompare } from "../formula/coercion.js";
import { flattenArgs } from "../formula/evaluator.js";
import type { EvaluationContext, ExcelFunction, FunctionRegistry } from "../formula/functions-types.js";
import { columnIndexToLetters } from "../model/address.js";
import { toHan, toZen } from "./zenhan.js";
import { bahttext } from "./bahttext.js";

function fn(
  name: string,
  volatility: ExcelFunction["volatility"],
  evaluate: ExcelFunction["evaluate"],
): ExcelFunction {
  return { name, volatility, evaluate };
}

function toNumbers(values: ExcelValue[]): number[] {
  const out: number[] = [];
  for (const v of values) {
    const n = excelCoerceNumber(v);
    if (n.kind === "number") out.push(n.value);
  }
  return out;
}

function toArray2D(value: ExcelValue): ExcelValue[][] {
  if (value.kind !== "array") return [[value]];
  const rows: ExcelValue[][] = [];
  for (let r = 0; r < value.height; r++) {
    const row: ExcelValue[] = [];
    for (let c = 0; c < value.width; c++) {
      row.push(value.values[r * value.width + c] ?? BLANK);
    }
    rows.push(row);
  }
  return rows;
}

function fromArray2D(rows: ExcelValue[][]): ArrayValue {
  const height = rows.length;
  const width = height === 0 ? 0 : rows[0]!.length;
  const values: ExcelValue[] = [];
  for (const row of rows) {
    for (let c = 0; c < width; c++) {
      values.push(row[c] ?? BLANK);
    }
  }
  return { kind: "array", width, height, values };
}

function arrayToString(value: ExcelValue, strict: boolean): string {
  if (value.kind === "array") {
    const rows: string[] = [];
    for (let r = 0; r < value.height; r++) {
      const cells: string[] = [];
      for (let c = 0; c < value.width; c++) {
        const v = value.values[r * value.width + c] ?? BLANK;
        cells.push(arrayToString(v, strict));
      }
      rows.push(strict ? cells.join(",") : cells.join(","));
    }
    return strict ? "{" + rows.join(";") + "}" : rows.join(";");
  }
  if (value.kind === "string") {
    if (strict) return JSON.stringify(value.value);
    return value.value;
  }
  if (value.kind === "number") return String(value.value);
  if (value.kind === "boolean") return value.value ? "TRUE" : "FALSE";
  if (value.kind === "error") return value.code;
  return "";
}

function valueToText(value: ExcelValue, strict: boolean): string {
  if (value.kind === "array") return arrayToString(value, strict);
  if (value.kind === "string") return strict ? JSON.stringify(value.value) : value.value;
  if (value.kind === "number") return String(value.value);
  if (value.kind === "boolean") return value.value ? "TRUE" : "FALSE";
  if (value.kind === "error") return value.code;
  return "";
}

function determinant(m: number[][]): number {
  const n = m.length;
  if (n === 0) return 0;
  if (n === 1) return m[0]![0]!;
  let det = 0;
  for (let col = 0; col < n; col++) {
    const sub: number[][] = [];
    for (let i = 1; i < n; i++) {
      const row: number[] = [];
      for (let j = 0; j < n; j++) {
        if (j !== col) row.push(m[i]![j]!);
      }
      sub.push(row);
    }
    det += ((col % 2 === 0 ? 1 : -1) * m[0]![col]! * determinant(sub));
  }
  return det;
}

function inverseMatrix(m: number[][]): number[][] | undefined {
  const n = m.length;
  if (n === 0) return undefined;
  // Augment with identity
  const aug: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row: number[] = [...m[i]!];
    for (let j = 0; j < n; j++) row.push(i === j ? 1 : 0);
    aug.push(row);
  }
  // Gaussian elimination
  for (let i = 0; i < n; i++) {
    let pivot = aug[i]![i]!;
    if (Math.abs(pivot) < 1e-12) {
      // Find row to swap
      let swap = -1;
      for (let r = i + 1; r < n; r++) {
        if (Math.abs(aug[r]![i]!) > 1e-12) {
          swap = r;
          break;
        }
      }
      if (swap === -1) return undefined;
      [aug[i], aug[swap]] = [aug[swap]!, aug[i]!];
      pivot = aug[i]![i]!;
    }
    for (let j = 0; j < 2 * n; j++) aug[i]![j]! /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const factor = aug[r]![i]!;
      if (Math.abs(factor) > 1e-12) {
        for (let j = 0; j < 2 * n; j++) {
          aug[r]![j] = (aug[r]![j] ?? 0) - factor * (aug[i]![j] ?? 0);
        }
      }
    }
  }
  const inv: number[][] = [];
  for (let i = 0; i < n; i++) {
    inv.push(aug[i]!.slice(n, 2 * n));
  }
  return inv;
}

function regexFor(pattern: string, caseInsensitive: boolean, global = false): RegExp {
  // Strip leading and trailing / if present
  let p = pattern;
  if (p.startsWith("/") && p.endsWith("/")) p = p.slice(1, -1);
  return new RegExp(p, `${global ? "g" : ""}${caseInsensitive ? "i" : ""}`);
}

interface RegexMatch {
  index: number;
  text: string;
  groups: Array<string | undefined>;
  namedGroups?: Record<string, string | undefined>;
}

function regexCaseInsensitive(pattern: string, caseSensitivity: number): { pattern: string; insensitive: boolean } {
  let p = pattern;
  let insensitive = caseSensitivity === 1;
  if (p.startsWith("(?i)") || p.startsWith("(?i-)")) {
    insensitive = true;
    p = p.replace(/^\(\?i-?\)/, "");
  }
  return { pattern: p, insensitive };
}

function collectRegexMatches(text: string, pattern: string, caseSensitivity: number): RegexMatch[] {
  const parsed = regexCaseInsensitive(pattern, caseSensitivity);
  const re = regexFor(parsed.pattern, parsed.insensitive, true);
  const matches: RegexMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    matches.push({
      index: m.index,
      text: m[0],
      groups: Array.from(m.slice(1)),
      namedGroups: m.groups,
    });
    if (m[0] === "") re.lastIndex++;
  }
  return matches;
}

function expandRegexReplacement(template: string, match: RegexMatch): string {
  return template.replace(/\$(\$|\d+|<([^>]+)>)/g, (token, ref: string, named: string | undefined) => {
    if (ref === "$") return "$";
    if (named !== undefined) return match.namedGroups?.[named] ?? "";
    const index = Number(ref);
    if (index === 0) return match.text;
    return match.groups[index - 1] ?? "";
  });
}

function replaceRegexMatches(text: string, matches: RegexMatch[], occurrence: number, replacement: string): string {
  let selected: RegexMatch[];
  if (occurrence === 0) selected = matches;
  else if (occurrence > 0) selected = matches[occurrence - 1] ? [matches[occurrence - 1]!] : [];
  else {
    const index = matches.length + occurrence;
    selected = index >= 0 && index < matches.length ? [matches[index]!] : [];
  }
  let out = "";
  let cursor = 0;
  for (const match of selected) {
    out += text.slice(cursor, match.index);
    out += expandRegexReplacement(replacement, match);
    cursor = match.index + match.text.length;
  }
  return out + text.slice(cursor);
}

function requireNumber(
  arg: ExcelValue | undefined,
  defaultValue: number,
): { ok: true; value: number } | { ok: false; error: ExcelValue } {
  if (arg === undefined) return { ok: true, value: defaultValue };
  const n = excelCoerceNumber(arg);
  if (n.kind === "number") return { ok: true, value: n.value };
  return { ok: false, error: n };
}

function normalizeRowsCols(rows: number, max: number): { start: number; end: number } {
  if (rows >= 0) return { start: 0, end: Math.min(rows, max) - 1 };
  return { start: Math.max(0, max + rows), end: max - 1 };
}

function isOmittedArg(arg: ExcelValue | undefined): boolean {
  return arg === undefined || arg.kind === "omitted";
}

/** TAKE semantics: keep the first n (or last |n| when negative) entries. */
function normalizeTake(n: number, max: number): { start: number; end: number } {
  return normalizeRowsCols(n, max);
}

/** DROP semantics: remove the first n (or last |n| when negative) entries and keep the rest. */
function normalizeDrop(n: number, max: number): { start: number; end: number } {
  if (n >= 0) return { start: Math.min(n, max), end: max - 1 };
  return { start: 0, end: Math.max(0, max + n) - 1 };
}

export function registerMissingFunctions(add: (f: ExcelFunction) => void, reg: FunctionRegistry): void {
  // Byte-string aliases (ASCII only; full-width handling is locale-specific and deferred)
  for (const [alias, target] of [
    ["FINDB", "FIND"],
    ["SEARCHB", "SEARCH"],
    ["LEFTB", "LEFT"],
    ["RIGHTB", "RIGHT"],
    ["MIDB", "MID"],
    ["LENB", "LEN"],
    ["REPLACEB", "REPLACE"],
  ] as const) {
    reg.alias(alias, target);
  }

  // Lookup & reference
  add(
    fn("ADDRESS", "none", (args) => {
      const rowArg = excelCoerceNumber(args[0] ?? BLANK);
      const colArg = excelCoerceNumber(args[1] ?? BLANK);
      const absArg = requireNumber(args[2], 1);
      const a1Arg = requireNumber(args[3], 1);
      const sheetArg = args[4];
      if (rowArg.kind !== "number" || colArg.kind !== "number" || !absArg.ok || !a1Arg.ok) {
        return err(ExcelErrorCode.Value);
      }
      const row = rowArg.value;
      const col = colArg.value;
      if (row < 1 || col < 1) return err(ExcelErrorCode.Value);
      const abs = Math.trunc(absArg.value);
      const a1 = a1Arg.value !== 0;
      const absCol = abs === 1 || abs === 3 || abs === 5 || abs === 7;
      const absRow = abs === 1 || abs === 2 || abs === 5 || abs === 6;
      let ref = "";
      if (a1) {
        const colStr = columnIndexToLetters(col - 1);
        if (absCol) ref += "$";
        ref += colStr;
        if (absRow) ref += "$";
        ref += String(row);
      } else {
        if (absRow) ref += "R" + row;
        else ref += "R[" + row + "]";
        if (absCol) ref += "C" + col;
        else ref += "C[" + col + "]";
      }
      if (sheetArg && sheetArg.kind !== "blank") {
        const sheetText = excelCoerceString(sheetArg);
        if (sheetText.kind === "error") return sheetText;
        if (sheetText.kind !== "string") return err(ExcelErrorCode.Value);
        const s = sheetText.value;
        if (s.includes(" ")) ref = `'${s}'!${ref}`;
        else ref = `${s}!${ref}`;
      }
      return str(ref);
    }),
  );

  add(
    fn("AREAS", "none", (args) => {
      if (args.length === 0) return err(ExcelErrorCode.Value);
      return num(1);
    }),
  );

  // Information
  add(
    fn("ERROR.TYPE", "none", (args) => {
      const v = args[0];
      if (!v || v.kind !== "error") return err(ExcelErrorCode.NA);
      const map: Record<string, number> = {
        [ExcelErrorCode.Null]: 1,
        [ExcelErrorCode.Div0]: 2,
        [ExcelErrorCode.Value]: 3,
        [ExcelErrorCode.Ref]: 4,
        [ExcelErrorCode.Name]: 5,
        [ExcelErrorCode.Num]: 6,
        [ExcelErrorCode.NA]: 7,
        [ExcelErrorCode.GettingData]: 8,
      };
      return num(map[v.code] ?? 8);
    }),
  );

  add(
    fn("ISERR", "none", (args) => {
      const v = args[0] ?? BLANK;
      if (v.kind === "error" && v.code !== ExcelErrorCode.NA) return bool(true);
      return bool(false);
    }),
  );

  add(
    fn("ISNONTEXT", "none", (args) => {
      const v = args[0] ?? BLANK;
      return bool(v.kind !== "string");
    }),
  );

  add(
    fn("SHEET", "none", () => num(1)));

  add(
    fn("SHEETS", "none", () => num(1)));

  // Math: matrix and percent-of
  add(
    fn("MDETERM", "none", (args) => {
      const a = args[0];
      if (!a || a.kind !== "array") return err(ExcelErrorCode.Value);
      const rows = toArray2D(a);
      if (rows.length === 0 || rows.some((r) => r.length !== rows.length)) return err(ExcelErrorCode.Value);
      const m: number[][] = [];
      for (const row of rows) {
        const nums: number[] = [];
        for (const v of row) {
          const n = excelCoerceNumber(v);
          if (n.kind !== "number") return err(ExcelErrorCode.Value);
          nums.push(n.value);
        }
        m.push(nums);
      }
      return num(determinant(m));
    }),
  );

  add(
    fn("MINVERSE", "none", (args) => {
      const a = args[0];
      if (!a || a.kind !== "array") return err(ExcelErrorCode.Value);
      const rows = toArray2D(a);
      if (rows.length === 0 || rows.some((r) => r.length !== rows.length)) return err(ExcelErrorCode.Value);
      const m: number[][] = [];
      for (const row of rows) {
        const nums: number[] = [];
        for (const v of row) {
          const n = excelCoerceNumber(v);
          if (n.kind !== "number") return err(ExcelErrorCode.Value);
          nums.push(n.value);
        }
        m.push(nums);
      }
      const inv = inverseMatrix(m);
      if (!inv) return err(ExcelErrorCode.Num);
      const outRows: ExcelValue[][] = inv.map((row) => row.map((v) => num(v)));
      return fromArray2D(outRows);
    }),
  );

  add(
    fn("PERCENTOF", "none", (args) => {
      function sumValues(values: ExcelValue[]): { ok: true; value: number } | { ok: false; error: ExcelValue } {
        let total = 0;
        for (const v of values) {
          if (v.kind === "error") return { ok: false, error: v };
          const n = excelCoerceNumber(v);
          if (n.kind !== "number") return { ok: false, error: n };
          total += n.value;
        }
        return { ok: true, value: total };
      }
      const subset = flattenArgs(args[0] ? [args[0]] : []);
      const all = flattenArgs(args[1] ? [args[1]] : []);
      const sumSubset = sumValues(subset);
      if (!sumSubset.ok) return sumSubset.error;
      const sumAll = sumValues(all);
      if (!sumAll.ok) return sumAll.error;
      if (sumAll.value === 0) return err(ExcelErrorCode.Div0);
      return num(sumSubset.value / sumAll.value);
    }),
  );

  // Text: regex and modern text extraction
  add(
    fn("REGEXTEST", "none", (args) => {
      const text = excelCoerceString(args[0] ?? BLANK);
      const pattern = excelCoerceString(args[1] ?? BLANK);
      const caseSensitivity = requireNumber(args[2], 0);
      if (text.kind !== "string" || pattern.kind !== "string" || !caseSensitivity.ok) return err(ExcelErrorCode.Value);
      if (caseSensitivity.value !== 0 && caseSensitivity.value !== 1) return err(ExcelErrorCode.Value);
      try {
        const parsed = regexCaseInsensitive(pattern.value, caseSensitivity.value);
        return bool(regexFor(parsed.pattern, parsed.insensitive).test(text.value));
      } catch {
        return err(ExcelErrorCode.Value);
      }
    }),
  );

  add(
    fn("REGEXEXTRACT", "none", (args) => {
      const text = excelCoerceString(args[0] ?? BLANK);
      const pattern = excelCoerceString(args[1] ?? BLANK);
      const returnMode = requireNumber(args[2], 0);
      const caseSensitivity = requireNumber(args[3], 0);
      if (text.kind !== "string" || pattern.kind !== "string" || !returnMode.ok || !caseSensitivity.ok) {
        return err(ExcelErrorCode.Value);
      }
      if (![0, 1, 2].includes(returnMode.value) || ![0, 1].includes(caseSensitivity.value)) {
        return err(ExcelErrorCode.Value);
      }
      try {
        const matches = collectRegexMatches(text.value, pattern.value, caseSensitivity.value);
        if (matches.length === 0) return err(ExcelErrorCode.NA);
        if (returnMode.value === 0) return str(matches[0]!.text);
        if (returnMode.value === 1) {
          return {
            kind: "array",
            width: matches.length,
            height: 1,
            values: matches.map((match) => str(match.text)),
          };
        }
        const groups = matches[0]!.groups.map((group) => str(group ?? ""));
        if (groups.length === 0) return err(ExcelErrorCode.NA);
        return { kind: "array", width: groups.length, height: 1, values: groups };
      } catch {
        return err(ExcelErrorCode.Value);
      }
    }),
  );

  add(
    fn("REGEXREPLACE", "none", (args) => {
      const text = excelCoerceString(args[0] ?? BLANK);
      const pattern = excelCoerceString(args[1] ?? BLANK);
      const replacement = excelCoerceString(args[2] ?? BLANK);
      const occurrence = requireNumber(args[3], 0);
      const caseSensitivity = requireNumber(args[4], 0);
      if (text.kind !== "string" || pattern.kind !== "string" || replacement.kind !== "string" || !occurrence.ok || !caseSensitivity.ok) {
        return err(ExcelErrorCode.Value);
      }
      if (![0, 1].includes(caseSensitivity.value)) return err(ExcelErrorCode.Value);
      try {
        const matches = collectRegexMatches(text.value, pattern.value, caseSensitivity.value);
        return str(replaceRegexMatches(text.value, matches, Math.trunc(occurrence.value), replacement.value));
      } catch {
        return err(ExcelErrorCode.Value);
      }
    }),
  );

  add(
    fn("ARRAYTOTEXT", "none", (args) => {
      const value = args[0] ?? BLANK;
      const format = requireNumber(args[1], 0);
      if (!format.ok) return err(ExcelErrorCode.Value);
      return str(arrayToString(value, format.value !== 0));
    }),
  );

  add(
    fn("VALUETOTEXT", "none", (args) => {
      const value = args[0] ?? BLANK;
      const format = requireNumber(args[1], 0);
      if (!format.ok) return err(ExcelErrorCode.Value);
      return str(valueToText(value, format.value !== 0));
    }),
  );

  add(
    fn("ENCODEURL", "none", (args) => {
      if (args.length === 0) return err(ExcelErrorCode.Value);
      const text = excelCoerceString(args[0] ?? BLANK);
      if (text.kind !== "string") return err(ExcelErrorCode.Value);
      return str(encodeURIComponent(text.value));
    }),
  );

  // Dynamic array helpers
  add(
    fn("DROP", "none", (args) => {
      const arr = args[0];
      const rowsArg = requireNumber(args[1], 0);
      const colsArg = requireNumber(args[2], 0);
      if (!arr || arr.kind !== "array" || !rowsArg.ok || !colsArg.ok) return err(ExcelErrorCode.Value);
      const rows = toArray2D(arr);
      const height = rows.length;
      const width = height === 0 ? 0 : rows[0]!.length;
      // An omitted rows/columns argument drops nothing on that axis.
      const rDrop = isOmittedArg(args[1]) ? normalizeDrop(0, height) : normalizeDrop(rowsArg.value, height);
      const cDrop = isOmittedArg(args[2]) ? normalizeDrop(0, width) : normalizeDrop(colsArg.value, width);
      if (rDrop.start > rDrop.end || cDrop.start > cDrop.end) return err(ExcelErrorCode.Calc);
      const out: ExcelValue[][] = [];
      for (let r = rDrop.start; r <= rDrop.end; r++) {
        const row: ExcelValue[] = [];
        for (let c = cDrop.start; c <= cDrop.end; c++) row.push(rows[r]![c] ?? BLANK);
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  add(
    fn("TAKE", "none", (args) => {
      const arr = args[0];
      const rowsArg = requireNumber(args[1], 0);
      const colsArg = requireNumber(args[2], 0);
      if (!arr || arr.kind !== "array" || !rowsArg.ok || !colsArg.ok) return err(ExcelErrorCode.Value);
      const rows = toArray2D(arr);
      const height = rows.length;
      const width = height === 0 ? 0 : rows[0]!.length;
      // An omitted rows/columns argument keeps the whole axis; an explicit 0 is #CALC! in Excel.
      if ((!isOmittedArg(args[1]) && rowsArg.value === 0) || (!isOmittedArg(args[2]) && colsArg.value === 0)) {
        return err(ExcelErrorCode.Calc);
      }
      const rTake = isOmittedArg(args[1]) ? normalizeTake(height, height) : normalizeTake(rowsArg.value, height);
      const cTake = isOmittedArg(args[2]) ? normalizeTake(width, width) : normalizeTake(colsArg.value, width);
      if (rTake.start > rTake.end || cTake.start > cTake.end) return err(ExcelErrorCode.Calc);
      const out: ExcelValue[][] = [];
      for (let r = rTake.start; r <= rTake.end; r++) {
        const row: ExcelValue[] = [];
        for (let c = cTake.start; c <= cTake.end; c++) row.push(rows[r]![c] ?? BLANK);
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  add(
    fn("EXPAND", "none", (args) => {
      const arr = args[0];
      const rowsArg = requireNumber(args[1], 0);
      const colsArg = requireNumber(args[2], 0);
      const pad = args[3] ?? err(ExcelErrorCode.NA);
      if (!arr || arr.kind !== "array" || !rowsArg.ok || !colsArg.ok) return err(ExcelErrorCode.Value);
      const rows = toArray2D(arr);
      const height = args[1] === undefined ? arr.height : Math.max(0, rowsArg.value);
      const width = args[2] === undefined ? arr.width : Math.max(0, colsArg.value);
      if (height < arr.height || width < arr.width) return err(ExcelErrorCode.Value);
      const out: ExcelValue[][] = [];
      for (let r = 0; r < height; r++) {
        const row: ExcelValue[] = [];
        for (let c = 0; c < width; c++) {
          row.push(rows[r]?.[c] ?? pad);
        }
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  add(
    fn("CHOOSECOLS", "none", (args) => {
      const arr = args[0];
      if (!arr || arr.kind !== "array") return err(ExcelErrorCode.Value);
      const rows = toArray2D(arr);
      const height = rows.length;
      const width = height === 0 ? 0 : rows[0]!.length;
      const cols: number[] = [];
      for (let i = 1; i < args.length; i++) {
        const n = requireNumber(args[i], 0);
        if (!n.ok) return err(ExcelErrorCode.Value);
        let c = n.value;
        if (c < 0) c = width + c + 1;
        if (c < 1 || c > width) return err(ExcelErrorCode.Value);
        cols.push(c - 1);
      }
      const out: ExcelValue[][] = [];
      for (let r = 0; r < height; r++) {
        const row: ExcelValue[] = cols.map((c) => rows[r]![c] ?? BLANK);
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  add(
    fn("CHOOSEROWS", "none", (args) => {
      const arr = args[0];
      if (!arr || arr.kind !== "array") return err(ExcelErrorCode.Value);
      const rows = toArray2D(arr);
      const height = rows.length;
      const width = height === 0 ? 0 : rows[0]!.length;
      const selected: number[] = [];
      for (let i = 1; i < args.length; i++) {
        const n = requireNumber(args[i], 0);
        if (!n.ok) return err(ExcelErrorCode.Value);
        let r = n.value;
        if (r < 0) r = height + r + 1;
        if (r < 1 || r > height) return err(ExcelErrorCode.Value);
        selected.push(r - 1);
      }
      const out: ExcelValue[][] = selected.map((r) => rows[r]!.slice(0, width));
      return fromArray2D(out);
    }),
  );

  add(
    fn("TRIMRANGE", "none", (args) => {
      const arr = args[0];
      const rowsArg = requireNumber(args[1], 0);
      const colsArg = requireNumber(args[2], 0);
      if (!arr || arr.kind !== "array" || !rowsArg.ok || !colsArg.ok) return err(ExcelErrorCode.Value);
      const rows = toArray2D(arr);
      let top = 0;
      let bottom = rows.length - 1;
      let left = 0;
      let right = rows.length === 0 ? -1 : rows[0]!.length - 1;
      // Trim empty rows from top/bottom
      while (top <= bottom && rows[top]!.every((v) => v.kind === "blank")) top++;
      while (bottom >= top && rows[bottom]!.every((v) => v.kind === "blank")) bottom--;
      // Trim empty columns from left/right
      while (left <= right && rows.every((row) => (row[left] ?? BLANK).kind === "blank")) left++;
      while (right >= left && rows.every((row) => (row[right] ?? BLANK).kind === "blank")) right--;
      const out: ExcelValue[][] = [];
      for (let r = top; r <= bottom; r++) {
        const row: ExcelValue[] = [];
        for (let c = left; c <= right; c++) row.push(rows[r]![c] ?? BLANK);
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  add(
    fn("WRAPROWS", "none", (args) => {
      const value = args[0];
      const wrap = requireNumber(args[1], 0);
      const pad = args[2] ?? err(ExcelErrorCode.NA);
      if (!value || !wrap.ok || wrap.value <= 0) return err(ExcelErrorCode.Value);
      const values = flattenArgs([value]);
      const width = wrap.value;
      const height = Math.ceil(values.length / width);
      const out: ExcelValue[][] = [];
      for (let r = 0; r < height; r++) {
        const row: ExcelValue[] = [];
        for (let c = 0; c < width; c++) {
          row.push(values[r * width + c] ?? pad);
        }
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  add(
    fn("WRAPCOLS", "none", (args) => {
      const value = args[0];
      const wrap = requireNumber(args[1], 0);
      const pad = args[2] ?? err(ExcelErrorCode.NA);
      if (!value || !wrap.ok || wrap.value <= 0) return err(ExcelErrorCode.Value);
      const values = flattenArgs([value]);
      const wrapCount = wrap.value;
      const height = wrapCount;
      const width = Math.ceil(values.length / wrapCount);
      const out: ExcelValue[][] = [];
      for (let r = 0; r < height; r++) {
        const row: ExcelValue[] = [];
        for (let c = 0; c < width; c++) {
          row.push(values[c * wrapCount + r] ?? pad);
        }
        out.push(row);
      }
      return fromArray2D(out);
    }),
  );

  // Financial bond / forecasting functions that require dedicated bond-math / ETS implementations
  const financialStubNames: string[] = [];
  for (const name of financialStubNames) {
    add(fn(name, "none", () => err(ExcelErrorCode.NA)));
  }

  // Stubs for functions that require external data, locale handling, or LAMBDA support
  add(
    fn("ISREF", "none", (args) => {
      if (args.length === 0) return err(ExcelErrorCode.Value);
      const v = args[0] ?? BLANK;
      return bool(v.kind === "error" && v.code === ExcelErrorCode.Ref);
    }),
  );

  add(
    fn("INFO", "volatile", (args) => {
      if (args.length === 0) return err(ExcelErrorCode.Value);
      const info = excelCoerceString(args[0] ?? BLANK);
      if (info.kind !== "string") return err(ExcelErrorCode.Value);
      const key = info.value.toLowerCase();
      const proc = (globalThis as { process?: { cwd?: () => string; platform?: string; arch?: string } }).process;
      switch (key) {
        case "directory":
          return str(proc?.cwd?.() ?? "");
        case "numfile":
          return num(1);
        case "origin":
          return str("$A:$A$1048576");
        case "osversion":
          return str(proc ? `${proc.platform ?? "unknown"} (${proc.arch ?? "unknown"})` : "unknown");
        case "recalc":
          return str("Automatic");
        case "release":
          return str("16.0");
        case "system":
          return str("pcdos");
        default:
          return err(ExcelErrorCode.NA);
      }
    }),
  );

  // Euro fixed conversion rates (EU Council Regulation). EUR = 1.
  const euroRates: Record<string, number> = {
    EUR: 1,
    BEF: 40.3399,
    DEM: 1.95583,
    EEK: 15.6466,
    ESP: 166.386,
    FIM: 5.94573,
    FRF: 6.55957,
    GRD: 340.75,
    IEP: 0.787564,
    ITL: 1936.27,
    LTL: 3.4528,
    LUF: 40.3399,
    LVL: 0.702804,
    MTL: 0.4293,
    NLG: 2.20371,
    ATS: 13.7603,
    PTE: 200.482,
    SIT: 239.64,
    SKK: 30.126,
    CYP: 0.585274,
  };
  const euroPrecision: Record<string, { calc: number; display: number }> = {
    BEF: { calc: 0, display: 0 },
    LUF: { calc: 0, display: 0 },
    DEM: { calc: 2, display: 2 },
    ESP: { calc: 0, display: 0 },
    FRF: { calc: 2, display: 2 },
    IEP: { calc: 2, display: 2 },
    ITL: { calc: 0, display: 0 },
    NLG: { calc: 2, display: 2 },
    ATS: { calc: 2, display: 2 },
    PTE: { calc: 0, display: 2 },
    FIM: { calc: 2, display: 2 },
    GRD: { calc: 0, display: 2 },
    SIT: { calc: 2, display: 2 },
    EUR: { calc: 2, display: 2 },
  };

  add(
    fn("EUROCONVERT", "none", (args) => {
      const nArg = args[0] ? excelCoerceNumber(args[0]) : BLANK;
      if (nArg.kind !== "number") return err(ExcelErrorCode.Value);
      const srcArg = args[1] ? excelCoerceString(args[1]) : BLANK;
      if (srcArg.kind !== "string") return err(ExcelErrorCode.Value);
      const tgtArg = args[2] ? excelCoerceString(args[2]) : BLANK;
      if (tgtArg.kind !== "string") return err(ExcelErrorCode.Value);
      const src = srcArg.value.toUpperCase();
      const tgt = tgtArg.value.toUpperCase();
      const srcRate = euroRates[src];
      const tgtRate = euroRates[tgt];
      if (srcRate === undefined || tgtRate === undefined || srcRate <= 0 || tgtRate <= 0) {
        return err(ExcelErrorCode.Value);
      }
      if (src === tgt) return num(nArg.value);

      const fullPrec = args[3] ? excelCoerceBoolean(args[3]) : bool(false);
      if (fullPrec.kind === "error") return fullPrec;
      const triArg = args[4] ? excelCoerceNumber(args[4]) : BLANK;
      const triDigits = triArg.kind === "number" ? triArg.value : undefined;

      let euros: number;
      if (src === "EUR") {
        euros = nArg.value;
      } else {
        euros = nArg.value / srcRate;
      }
      if (triDigits !== undefined && triDigits >= 3) {
        const factor = 10 ** Math.floor(triDigits);
        euros = Math.round(euros * factor) / factor;
      }

      let result: number;
      if (tgt === "EUR") {
        result = euros;
      } else {
        result = euros * tgtRate;
      }

      if (fullPrec.kind === "boolean" && fullPrec.value) {
        return num(result);
      }

      const precision = euroPrecision[tgt]?.display ?? euroPrecision[src]?.display ?? 2;
      const rounded = Math.round(result * 10 ** precision) / 10 ** precision;
      return num(rounded);
    }),
  );

  add(fn("ASC", "none", (args) => {
    const s = args[0] ? excelCoerceString(args[0]) : BLANK;
    if (s.kind !== "string") return s;
    return str(toHan(s.value));
  }));

  add(fn("DBCS", "none", (args) => {
    const s = args[0] ? excelCoerceString(args[0]) : BLANK;
    if (s.kind !== "string") return s;
    return str(toZen(s.value));
  }));
  // JIS is the Excel name for the same half-width -> full-width conversion.
  if (reg.get("DBCS")) reg.alias("JIS", "DBCS");

  add(fn("BAHTTEXT", "none", (args) => {
    if (args.length === 0) return BLANK;
    const n = excelCoerceNumber(args[0]!);
    if (n.kind !== "number") return n;
    try {
      return str(bahttext(n.value));
    } catch {
      return err(ExcelErrorCode.Num);
    }
  }));

  add(fn("WEBSERVICE", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("IMAGE", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("TRANSLATE", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("STOCKHISTORY", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("PHONETIC", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("RTD", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("REGISTER.ID", "none", (args) => {
    if (args.length < 2) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  add(fn("CALL", "none", (args) => {
    if (args.length === 0) return err(ExcelErrorCode.Value);
    return err(ExcelErrorCode.NA);
  }));

  const cubeNames = [
    "CUBEVALUE", "CUBEMEMBER", "CUBEMEMBERPROPERTY",
    "CUBEKPIMEMBER", "CUBERANKEDMEMBER", "CUBESET", "CUBESETCOUNT",
  ];
  for (const name of cubeNames) {
    add(fn(name, "none", () => err(ExcelErrorCode.NA)));
  }

  // Functions handled directly by the evaluator; these placeholders keep the
  // registry complete so that catalog coverage checks pass.
  const evaluatorFunctions = [
    "CELL", "FORMULATEXT", "ISFORMULA",
    "LAMBDA", "LET", "MAKEARRAY", "MAP", "REDUCE", "SCAN",
    "BYCOL", "BYROW", "ISOMITTED",
    "GROUPBY", "PIVOTBY",
  ];
  for (const name of evaluatorFunctions) {
    // CELL can report formatting/workbook state that is not represented in
    // the dependency graph, so Excel treats it as volatile. LAMBDA bodies are
    // evaluated at their call sites, whose precedents are likewise dynamic.
    const volatile = name === "CELL" || name === "LAMBDA";
    add(fn(name, volatile ? "volatile" : "none", () => err(ExcelErrorCode.NA)));
  }

  const stubNames: string[] = [
    // Functions that cannot be implemented in a pure JS worksheet engine.
    // External/API functions are not wired into the core engine.
  ];
  for (const name of stubNames) {
    add(fn(name, "none", () => err(ExcelErrorCode.NA)));
  }
}
