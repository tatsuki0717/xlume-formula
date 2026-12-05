import { num, str, type ExcelValue } from "../model/value.js";
import { excelCompare } from "../formula/coercion.js";

function escapeRegExpChar(ch: string): string {
  return ch.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

export function matchesWildcardPattern(value: string, pattern: string): boolean {
  return wildcardPatternToRegExp(pattern).test(value);
}

function wildcardPatternToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length && ["*", "?", "~"].includes(pattern[i + 1]!)) {
      source += escapeRegExpChar(pattern[++i]!);
    } else if (ch === "*") {
      source += ".*";
    } else if (ch === "?") {
      source += ".";
    } else {
      source += escapeRegExpChar(ch);
    }
  }
  return new RegExp(source + "$", "i");
}

function hasWildcard(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length && ["*", "?", "~"].includes(pattern[i + 1]!)) {
      i++;
    } else if (ch === "*" || ch === "?") {
      return true;
    }
  }
  return false;
}

function unescapeWildcards(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "~" && i + 1 < pattern.length && ["*", "?", "~"].includes(pattern[i + 1]!)) {
      out += pattern[++i];
    } else {
      out += pattern[i];
    }
  }
  return out;
}

function criteriaNumber(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

function numericCellValue(cell: ExcelValue): number | undefined {
  if (cell.kind === "number") return cell.value;
  if (cell.kind === "string" && cell.value.trim() !== "") {
    const n = Number(cell.value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function criteriaCompare(cell: ExcelValue, target: ExcelValue, op: "=" | "<>" | "<" | ">" | "<=" | ">="): boolean {
  // COUNTIF-family criteria are looser than worksheet comparison operators:
  // numeric-looking text participates in numeric comparisons. This is why
  // criteria such as "=5" match both the number 5 and text "5" in Excel.
  if (target.kind === "number") {
    const n = numericCellValue(cell);
    if (n !== undefined) {
      const cmp = n < target.value ? -1 : n > target.value ? 1 : 0;
      switch (op) {
        case "=": return cmp === 0;
        case "<>": return cmp !== 0;
        case "<": return cmp < 0;
        case ">": return cmp > 0;
        case "<=": return cmp <= 0;
        case ">=": return cmp >= 0;
      }
    }
  }
  const cmp = excelCompare(cell, target, op);
  return cmp.kind === "boolean" && cmp.value;
}

/**
 * COUNTIF-family criteria matching.
 * Supports comparison prefixes, numeric text criteria, wildcards, and ~ escapes.
 */
export function matchesCriteria(cell: ExcelValue, criteria: ExcelValue): boolean {
  if (criteria.kind === "number") {
    return numericCellValue(cell) === criteria.value;
  }
  if (criteria.kind === "boolean") {
    return cell.kind === "boolean" && cell.value === criteria.value;
  }
  if (criteria.kind !== "string") return false;
  const s = criteria.value;
  const opMatch = /^(<>|<=|>=|<|>|=)(.*)$/.exec(s);
  if (opMatch) {
    const op = opMatch[1]!;
    const raw = opMatch[2]!;
    const numeric = criteriaNumber(raw);
    const target = numeric === undefined ? str(raw) : num(numeric);
    return criteriaCompare(cell, target, op as "=" | "<>" | "<" | ">" | "<=" | ">=");
  }
  const numeric = criteriaNumber(s);
  if (!hasWildcard(s) && numeric !== undefined) {
    return numericCellValue(cell) === numeric;
  }
  if (hasWildcard(s)) {
    const cellStr = cell.kind === "string" ? cell.value : cell.kind === "number" ? String(cell.value) : "";
    return wildcardPatternToRegExp(s).test(cellStr);
  }
  const cellStr = cell.kind === "string" ? cell.value : cell.kind === "number" ? String(cell.value) : "";
  return cellStr.toLowerCase() === unescapeWildcards(s).toLowerCase();
}
