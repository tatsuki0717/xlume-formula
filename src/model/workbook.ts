/**
 * Minimal workbook model with dynamic-array spill support.
 *
 * Maintains a static dependency graph for formula cells and recalculates
 * cells in topological order. Volatile functions (RAND, NOW, INDIRECT, ...)
 * are recalculated on every change. Dynamic-array spills trigger a full
 * recalc pass when their shape changes.
 */
import { parseFormula, type FormulaNode } from "../formula/ast.js";
import { parseA1 } from "./address.js";
import { FormulaEvaluator } from "../formula/evaluator.js";
import type { EvaluationContext } from "../formula/functions-types.js";
import { createBuiltinFunctions } from "../functions/builtins.js";
import { BLANK, err, ExcelErrorCode, num, type ArrayValue, type ExcelValue } from "./value.js";

interface WorkbookCellAddress {
  sheetId: number;
  row: number;
  column: number;
}

interface Sheet {
  id: number;
  name: string;
}

interface Cell {
  formula?: string;
  value?: ExcelValue;
}

interface RangeDependency {
  sheetId: number;
  startRow: number;
  startColumn: number;
  endRow: number;
  endColumn: number;
}

interface DependencyFlags {
  volatile: boolean;
  ranges: RangeDependency[];
}

function cellKey(row: number, col: number): string {
  return `${row}:${col}`;
}

function isEmptyValue(value: ExcelValue | undefined): boolean {
  if (value === undefined) return true;
  return value.kind === "blank" || value.kind === "omitted";
}

function valuesEqual(a: ExcelValue | undefined, b: ExcelValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "blank":
    case "omitted":
      return true;
    case "number":
      return (b as { value: number }).value === a.value;
    case "boolean":
      return (b as { value: boolean }).value === a.value;
    case "string":
      return (b as { value: string }).value === a.value;
    case "error":
      return (b as { code: ExcelErrorCode }).code === a.code;
    case "array":
      return (
        (b as { width: number; height: number; values: ExcelValue[] }).width === a.width &&
        (b as { width: number; height: number; values: ExcelValue[] }).height === a.height &&
        (b as { values: ExcelValue[] }).values.every((v, i) => valuesEqual(v, a.values[i]))
      );
    case "lambda":
      return false;
    case "sparkline":
      return JSON.stringify((b as { data: number[]; options: Record<string, unknown> }).data) === JSON.stringify(a.data);
    default:
      return false;
  }
}

export class Workbook {
  private functions = createBuiltinFunctions();
  private evaluator = new FormulaEvaluator(this.functions);

  private sheets = new Map<number, Sheet>();
  private cells = new Map<number, Map<string, Cell>>();
  private formulaCells = new Set<string>();

  // Map from "sheetId:row:col" to "sheetId:row:col" of the formula that spilled here.
  private spills = new Map<string, string>();
  /** Reverse spill index: origin key -> keys currently occupied by its spill. */
  private spillTargets = new Map<string, Set<string>>();
  /** Bounding rectangles of active spills, keyed by origin. */
  private spillRegions = new Map<string, RangeDependency>();
  // Named values/ranges. Names stored upper-case.
  private names = new Map<string, ExcelValue | FormulaNode>();

  /** Static dependency graph: key -> set of keys it depends on. */
  private deps = new Map<string, Set<string>>();
  /** Reverse dependency graph: key -> set of keys that depend on it. */
  private dependents = new Map<string, Set<string>>();
  /** Compact large-range dependencies, keyed by dependent formula cell. */
  private rangeDeps = new Map<string, RangeDependency[]>();
  /** Order-only dynamic precedents (not circular-reference evidence). */
  private orderDeps = new Map<string, Set<string>>();
  /** Cells actually read during the latest evaluation of each formula. */
  private runtimeCellDeps = new Map<string, Set<string>>();
  /** Large ranges actually read during the latest evaluation of each formula. */
  private runtimeCompactRangeDeps = new Map<string, RangeDependency[]>();
  /** All range reads retained for same-pass staleness checks. */
  private runtimeReadRanges = new Map<string, RangeDependency[]>();
  /** Monotonic clock used to detect values written after a reader completed. */
  private calculationClock = 0;
  private writeSequences = new Map<string, number>();
  private completionSequences = new Map<string, number>();
  private recentWrites: Array<{ address: WorkbookCellAddress; sequence: number }> = [];
  /** Formula cells that contain volatile functions. */
  private volatileCells = new Set<string>();
  /** Formula cells whose formula references their own cell (self-loop,
   * invisible in the dep graph because addDep drops self-edges). */
  private selfRefs = new Set<string>();
  /** True if a spill changed shape during the current recalc pass. */
  private spillChanged = false;
  /** Cells that are currently blocking a dynamic-array spill: blocker key -> origins. */
  private spillBlockers = new Map<string, Set<string>>();

  private nextSheetId = 1;

  /** Excel calculation options for circular references (calcPr iterate*). */
  private calcOptions = { iterateEnabled: false, iterateCount: 100, iterateDelta: 0.001 };

  setCalculationOptions(options: Partial<{ iterateEnabled: boolean; iterateCount: number; iterateDelta: number }>): void {
    if (options.iterateEnabled !== undefined) this.calcOptions.iterateEnabled = options.iterateEnabled;
    if (options.iterateCount !== undefined) this.calcOptions.iterateCount = Math.max(1, Math.floor(options.iterateCount));
    if (options.iterateDelta !== undefined) this.calcOptions.iterateDelta = Math.max(0, options.iterateDelta);
  }

  getCalculationOptions(): { iterateEnabled: boolean; iterateCount: number; iterateDelta: number } {
    return { ...this.calcOptions };
  }

  /** Formula cells that participate in a dependency cycle. */
  circularReferences(): Array<{ sheetId: number; row: number; column: number }> {
    return [...this.findCycleCells(this.formulaCells)].map((key) => this.parseGlobalKey(key));
  }

  /** Cells in `scope` that can reach themselves through the dependency graph. */
  private findCycleCells(scope: Set<string>): Set<string> {
    const cycles = new Set<string>();
    for (const start of scope) {
      if (!this.formulaCells.has(start)) continue;
      if (this.selfRefs.has(start)) {
        cycles.add(start);
        continue;
      }
      // DFS from start's dependencies looking for a path back to start.
      const seen = new Set<string>();
      const stack = [...this.formulaDeps(start)];
      while (stack.length > 0) {
        const k = stack.pop()!;
        if (k === start) {
          cycles.add(start);
          break;
        }
        if (seen.has(k)) continue;
        seen.add(k);
        if (this.formulaCells.has(k)) for (const d of this.formulaDeps(k)) stack.push(d);
      }
    }
    return cycles;
  }

  addSheet(name?: string): number {
    const id = this.nextSheetId++;
    this.sheets.set(id, { id, name: name ?? `Sheet${id}` });
    this.cells.set(id, new Map());
    return id;
  }

  sheetId(name: string): number | undefined {
    for (const sheet of this.sheets.values()) {
      if (sheet.name.toLowerCase() === name.toLowerCase()) return sheet.id;
    }
    return undefined;
  }

  defineName(name: string, value: ExcelValue | FormulaNode): void {
    this.names.set(name.toUpperCase(), value);
    // Name resolution is part of dependency collection, so changing a name can
    // change the graph itself. Rebuild and recalculate conservatively.
    for (const key of this.formulaCells) this.rebuildDeps(key);
    this.recalcAll();
  }

  setFormula(sheetId: number, row: number, col: number, formula: string): void {
    const cell = this.ensureCell(sheetId, row, col);
    cell.formula = formula;
    cell.value = undefined;
    const key = this.globalKey(sheetId, row, col);
    this.formulaCells.add(key);
    this.clearSpill(sheetId, row, col);
    this.rebuildDeps(key);
    const dirty = [key, ...this.spillOwnerFor(key), ...this.blockerOrigins(key)];
    this.recalcDirty(dirty);
  }

  setValue(sheetId: number, row: number, col: number, value: ExcelValue): void {
    const cell = this.ensureCell(sheetId, row, col);
    const key = this.globalKey(sheetId, row, col);
    cell.formula = undefined;
    cell.value = value;
    this.formulaCells.delete(key);
    this.clearSpill(sheetId, row, col);
    this.rebuildDeps(key);
    const dirty = [key, ...this.spillOwnerFor(key), ...this.blockerOrigins(key)];
    this.recalcDirty(dirty);
  }

  private spillOwnerFor(key: string): string[] {
    const owner = this.spills.get(key);
    return owner ? [owner] : [];
  }

  private blockerOrigins(key: string): string[] {
    return [...(this.spillBlockers.get(key) ?? [])];
  }

  getValue(sheetId: number, row: number, col: number): ExcelValue {
    return this.getCell(sheetId, row, col);
  }

  getFormulaText(sheetId: number, row: number, col: number): string | undefined {
    const cell = this.cells.get(sheetId)?.get(cellKey(row, col));
    return cell?.formula;
  }

  /** Recalculate all formula cells (useful for explicit full recalc). */
  recalc(): void {
    this.recalcAll();
  }

  private recalcAll(): void {
    this.recalcDirty([...this.formulaCells]);
  }

  private recalcDirty(changedKeys: string[]): void {
    const dirty = new Set<string>();
    for (const key of changedKeys) {
      this.addWithDependents(key, dirty);
    }
    for (const key of this.volatileCells) {
      dirty.add(key);
      this.addWithDependents(key, dirty);
    }

    // Circular references (C-007): with iteration off, Excel pins cycle
    // cells to 0 and calculates everything else against that. With
    // iteration on, cycle cells are re-evaluated until the largest change
    // in a pass falls below iterateDelta, at most iterateCount passes.
    let cycleCells = this.findCycleCells(dirty);
    if (cycleCells.size > 0 && !this.calcOptions.iterateEnabled) {
      this.pinCycleCells(cycleCells, dirty);
    }

    const maxPasses = this.calcOptions.iterateEnabled
      ? Math.max(1, this.calcOptions.iterateCount)
      : Math.max(1, this.formulaCells.size + 1);
    let active = new Set(dirty);
    this.recentWrites = [];

    for (let pass = 0; pass < maxPasses && active.size > 0; pass++) {
      this.spillChanged = false;
      const order = this.topologicalOrder(active);
      const passChanges = new Map<string, number>();
      const evaluated: string[] = [];
      for (const key of order) {
        if (!this.formulaCells.has(key)) continue;
        const { sheetId, row, column } = this.parseGlobalKey(key);
        const cell = this.cells.get(sheetId)?.get(cellKey(row, column));
        if (!cell) continue;
        const oldValue = cell.value;
        const newValue = this.evaluateCell(sheetId, row, column);
        evaluated.push(key);
        if (!valuesEqual(oldValue, newValue)) {
          cell.value = newValue;
          this.markCellWritten(key);
          passChanges.set(
            key,
            oldValue?.kind === "number" && newValue.kind === "number"
              ? Math.abs(newValue.value - oldValue.value)
              : Number.POSITIVE_INFINITY,
          );
          for (const dep of this.dependents.get(key) ?? []) dirty.add(dep);
        }
      }

      // INDIRECT/OFFSET reads are data-dependent, so a dynamic cycle can be
      // discovered only after evaluating a pass. Add those edges before
      // deciding whether circular cells must be pinned or iterated.
      cycleCells = this.findCycleCells(dirty);
      const iterate = this.calcOptions.iterateEnabled && cycleCells.size > 0;
      if (cycleCells.size > 0 && !this.calcOptions.iterateEnabled) {
        this.pinCycleCells(cycleCells, dirty);
      }

      let cycleMaxChange = 0;
      for (const key of cycleCells) {
        cycleMaxChange = Math.max(cycleMaxChange, passChanges.get(key) ?? 0);
      }
      const stale = this.staleReaders(evaluated, cycleCells);
      const nextActive = new Set<string>(stale);
      if (iterate) {
        for (const key of cycleCells) nextActive.add(key);
      }
      if (this.spillChanged) {
        for (const key of this.formulaCells) nextActive.add(key);
      }
      for (const key of nextActive) dirty.add(key);

      if (nextActive.size === 0) break;
      if (iterate && stale.size === 0 && cycleMaxChange < this.calcOptions.iterateDelta && !this.spillChanged) break;
      active = nextActive;
    }
  }

  private pinCycleCells(cycleCells: Set<string>, dirty: Set<string>): void {
    for (const key of cycleCells) {
      const { sheetId, row, column } = this.parseGlobalKey(key);
      const cell = this.cells.get(sheetId)?.get(cellKey(row, column));
      if (cell && !valuesEqual(cell.value, num(0))) {
        cell.value = num(0);
        this.markCellWritten(key);
      }
      dirty.delete(key);
    }
  }

  private markCellWritten(key: string): void {
    const sequence = ++this.calculationClock;
    this.writeSequences.set(key, sequence);
    this.recentWrites.push({ address: this.parseGlobalKey(key), sequence });
  }

  private staleReaders(evaluated: string[], cycleCells: Set<string>): Set<string> {
    const stale = new Set<string>();
    const writes = this.recentWrites;
    for (const key of evaluated) {
      // Cycle cells are either pinned (iteration off) or intentionally
      // re-evaluated (iteration on), not merely reordered and retried.
      if (cycleCells.has(key)) continue;
      const completed = this.completionSequences.get(key);
      if (completed === undefined) continue;
      let isStale = false;
      for (const dep of this.runtimeCellDeps.get(key) ?? []) {
        const owner = this.spills.get(dep) ?? dep;
        if ((this.writeSequences.get(owner) ?? 0) > completed) {
          isStale = true;
          break;
        }
      }
      if (!isStale) {
        for (const range of this.runtimeReadRanges.get(key) ?? []) {
          if (
            writes.some(
              (write) =>
                write.sequence > completed &&
                this.rangeContains(range, write.address.row, write.address.column, write.address.sheetId),
            ) ||
            [...this.spillRegions].some(
              ([owner, region]) =>
                this.rangesIntersect(range, region) && (this.writeSequences.get(owner) ?? 0) > completed,
            )
          ) {
            isStale = true;
            break;
          }
        }
      }
      if (isStale) stale.add(key);
    }
    return stale;
  }

  private addWithDependents(key: string, set: Set<string>): void {
    const stack = [key];
    const expanded = new Set<string>();
    while (stack.length > 0) {
      const k = stack.pop()!;
      if (expanded.has(k)) continue;
      expanded.add(k);
      set.add(k);
      for (const dep of this.dependents.get(k) ?? []) {
        if (!expanded.has(dep)) stack.push(dep);
      }
      // References to spilled cells are stored at their physical coordinates,
      // but their values are owned by the spill origin. Fan out directly to
      // formulas that reference those coordinates instead of making every
      // spill cell a graph node and rescanning all compact range dependencies
      // for each one.
      const spillRegion = this.spillRegions.get(k);
      if (spillRegion) {
        for (const [formulaKey, ranges] of this.rangeDeps) {
          if (ranges.some((range) => this.rangesIntersect(range, spillRegion)) && !expanded.has(formulaKey)) {
            stack.push(formulaKey);
          }
        }
        for (const spillKey of this.spillTargets.get(k) ?? []) {
          for (const dep of this.dependents.get(spillKey) ?? []) {
            if (!expanded.has(dep)) stack.push(dep);
          }
        }
      }
      const address = this.parseGlobalKey(k);
      for (const dep of this.rangeDependentsOf(address)) {
        if (!expanded.has(dep)) stack.push(dep);
      }
    }
  }

  private topologicalOrder(keys: Set<string>): string[] {
    const result: string[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();

    const depCache = new Map<string, Set<string>>();
    const visit = (k: string) => {
      if (visited.has(k)) return;
      if (visiting.has(k)) return; // cycle — skip
      visiting.add(k);
      for (const dep of this.orderingDeps(k, depCache)) {
        if (keys.has(dep)) visit(dep);
      }
      visiting.delete(k);
      visited.add(k);
      result.push(k);
    };

    for (const k of keys) visit(k);
    return result;
  }

  private rebuildDeps(key: string): void {
    this.removeDeps(key);
    const { sheetId, row, column } = this.parseGlobalKey(key);
    const cell = this.cells.get(sheetId)?.get(cellKey(row, column));
    if (!cell?.formula) return;
    try {
      const node = parseFormula(cell.formula);
      const flags: DependencyFlags = { volatile: false, ranges: [] };
      const deps = this.collectDeps(node, sheetId, row, column, new Set<string>(), flags);
      if (deps.has(key)) this.selfRefs.add(key);
      else this.selfRefs.delete(key);
      for (const dep of deps) this.addDep(key, dep);
      if (flags.ranges.length > 0) this.rangeDeps.set(key, flags.ranges);
      else this.rangeDeps.delete(key);
      if (flags.volatile) this.volatileCells.add(key);
      else this.volatileCells.delete(key);
    } catch {
      // Invalid formula will fail during evaluateCell; leave graph empty.
    }
  }

  private collectDeps(
    node: FormulaNode,
    sheetId: number,
    row: number,
    col: number,
    deps: Set<string>,
    flags: DependencyFlags,
  ): Set<string> {
    switch (node.kind) {
      case "reference":
        this.addReferenceDep(node, sheetId, row, col, deps);
        break;
      case "range":
        this.addRangeDep(node, sheetId, deps, flags);
        break;
      case "name": {
        const resolved = this.names.get(node.name.toUpperCase());
        if (resolved && typeof resolved === "object" && "kind" in resolved) {
          this.collectDeps(resolved as FormulaNode, sheetId, row, col, deps, flags);
        }
        break;
      }
      case "function": {
        const upper = node.name.toUpperCase();
        const volatility = this.functions.get(upper)?.volatility;
        if (volatility === "volatile" || volatility === "semi-volatile") flags.volatile = true;
        if (upper === "OFFSET") {
          // OFFSET's first argument supplies only the anchor position. Its
          // value is not read; the returned cells are the value dependencies.
          this.addOffsetDeps(node, sheetId, deps, flags);
          for (const arg of node.args.slice(1)) this.collectDeps(arg, sheetId, row, col, deps, flags);
        } else if (upper === "INDIRECT") {
          this.addIndirectOrderDeps(node, sheetId, row, col);
          for (const arg of node.args) this.collectDeps(arg, sheetId, row, col, deps, flags);
        } else if (upper === "LAMBDA") {
          // A LAMBDA body is not executed where it is defined. Unqualified
          // references are interpreted at the call site, so collecting them
          // against the definition sheet creates false circular references.
          for (const arg of node.args.slice(0, -1)) this.collectDeps(arg, sheetId, row, col, deps, flags);
        } else {
          for (const arg of node.args) this.collectDeps(arg, sheetId, row, col, deps, flags);
        }
        break;
      }
      case "binary":
        this.collectDeps(node.left, sheetId, row, col, deps, flags);
        this.collectDeps(node.right, sheetId, row, col, deps, flags);
        break;
      case "union":
        for (const item of node.items) this.collectDeps(item, sheetId, row, col, deps, flags);
        break;
      case "intersection": {
        // Only the intersected rectangle is a real precedent. Collecting both
        // operands would make formulas such as A1=(A1:B2 B2:C3) look circular
        // even though the intersection itself is just B2.
        const rect = this.referenceRectFromNode(node, sheetId);
        if (rect) this.addRectDep(rect, deps, flags);
        break;
      }
      case "unary":
        this.collectDeps(node.expr, sheetId, row, col, deps, flags);
        break;
      case "call":
        this.collectDeps(node.callee, sheetId, row, col, deps, flags);
        for (const arg of node.args) this.collectDeps(arg, sheetId, row, col, deps, flags);
        break;
      case "array":
        for (const r of node.rows) for (const item of r) this.collectDeps(item, sheetId, row, col, deps, flags);
        break;
      case "spill":
      case "implicitIntersection":
        this.collectDeps(node.expr, sheetId, row, col, deps, flags);
        break;
      case "structured":
      case "external":
      case "literal":
      case "missing":
        break;
    }
    return deps;
  }

  private constantNumber(node: FormulaNode | undefined): number | undefined {
    if (!node) return undefined;
    if (node.kind === "literal" && typeof node.value === "number") return node.value;
    if (node.kind === "unary") {
      const inner = this.constantNumber(node.expr);
      if (inner === undefined) return undefined;
      if (node.op === "-") return -inner;
      if (node.op === "+") return inner;
      if (node.op === "%") return inner / 100;
    }
    return undefined;
  }

  private offsetArgumentNumber(node: FormulaNode | undefined, defaultValue: number): number | undefined {
    if (!node || node.kind === "missing") return defaultValue;
    return this.constantNumber(node);
  }

  private addIndirectOrderDeps(
    node: Extract<FormulaNode, { kind: "function" }>,
    sheetId: number,
    row: number,
    col: number,
  ): void {
    const textNode = node.args[0];
    if (!textNode || textNode.kind !== "literal" || typeof textNode.value !== "string") return;
    const styleNode = node.args[1];
    if (
      styleNode?.kind === "literal" &&
      (styleNode.value === false || styleNode.value === 0)
    ) return;
    let text = textNode.value.trim();
    let sheet = sheetId;
    const bang = text.lastIndexOf("!");
    if (bang >= 0) {
      const resolved = this.sheetId(text.slice(0, bang).replace(/^'|'$/g, "").replace(/''/g, "'"));
      if (resolved === undefined) return;
      sheet = resolved;
      text = text.slice(bang + 1);
    }
    if (text.includes(":")) return;
    try {
      const address = parseA1(text);
      const from = this.globalKey(sheetId, row, col);
      const to = this.globalKey(sheet, address.row, address.column);
      let set = this.orderDeps.get(from);
      if (!set) this.orderDeps.set(from, set = new Set());
      set.add(to);
    } catch {
      // No statically known ordering hint.
    }
  }

  private addOffsetDeps(
    node: Extract<FormulaNode, { kind: "function" }>,
    sheetId: number,
    deps: Set<string>,
    flags: DependencyFlags,
  ): void {
    const base = node.args[0];
    if (!base) return;
    const rect = this.referenceRectFromNode(base, sheetId);
    if (!rect) return;
    const rows = this.offsetArgumentNumber(node.args[1], 0);
    const columns = this.offsetArgumentNumber(node.args[2], 0);
    const height = this.offsetArgumentNumber(node.args[3], rect.endRow - rect.startRow + 1);
    const width = this.offsetArgumentNumber(node.args[4], rect.endColumn - rect.startColumn + 1);
    if (rows === undefined || columns === undefined || height === undefined || width === undefined) return;
    const startRow = rect.startRow + Math.trunc(rows);
    const startColumn = rect.startColumn + Math.trunc(columns);
    if (startRow < 0 || startColumn < 0) return;
    this.addRectDep({
      sheetId: rect.sheetId,
      startRow,
      startColumn,
      endRow: startRow + Math.abs(Math.trunc(height)) - 1,
      endColumn: startColumn + Math.abs(Math.trunc(width)) - 1,
    }, deps, flags);
  }

  private referenceRectFromNode(
    node: FormulaNode,
    sheetId: number,
    depth = 0,
  ): { sheetId: number; startRow: number; startColumn: number; endRow: number; endColumn: number } | undefined {
    if (depth > 8) return undefined;
    const resolveSheet = (sheet: string | undefined): number | undefined => {
      if (sheet === undefined) return sheetId;
      return this.sheetId(sheet);
    };
    if (node.kind === "reference") {
      const id = resolveSheet(node.sheet);
      if (id === undefined) return undefined;
      return {
        sheetId: id,
        startRow: node.address.row,
        startColumn: node.address.column,
        endRow: node.address.row,
        endColumn: node.address.column,
      };
    }
    if (node.kind === "range") {
      const id = resolveSheet(node.sheet);
      if (id === undefined) return undefined;
      return { sheetId: id, ...node.range };
    }
    if (node.kind === "intersection") {
      const left = this.referenceRectFromNode(node.left, sheetId, depth + 1);
      const right = this.referenceRectFromNode(node.right, sheetId, depth + 1);
      if (!left || !right || left.sheetId !== right.sheetId) return undefined;
      const startRow = Math.max(left.startRow, right.startRow);
      const endRow = Math.min(left.endRow, right.endRow);
      const startColumn = Math.max(left.startColumn, right.startColumn);
      const endColumn = Math.min(left.endColumn, right.endColumn);
      if (startRow > endRow || startColumn > endColumn) return undefined;
      return { sheetId: left.sheetId, startRow, startColumn, endRow, endColumn };
    }
    if (node.kind === "name") {
      const resolved = this.names.get(node.name.toUpperCase());
      if (resolved && typeof resolved === "object" && "kind" in resolved) {
        return this.referenceRectFromNode(resolved as FormulaNode, sheetId, depth + 1);
      }
    }
    return undefined;
  }

  private addReferenceDep(
    node: Extract<FormulaNode, { kind: "reference" }>,
    sheetId: number,
    _row: number,
    _col: number,
    deps: Set<string>,
  ): void {
    let id = sheetId;
    if (node.sheet) {
      const resolved = this.sheetId(node.sheet);
      if (resolved !== undefined) id = resolved;
      else return;
    }
    const key = this.globalKey(id, node.address.row, node.address.column);
    deps.add(key);
  }

  private addRangeDep(
    node: Extract<FormulaNode, { kind: "range" }>,
    sheetId: number,
    deps: Set<string>,
    flags: DependencyFlags,
  ): void {
    let id = sheetId;
    if (node.sheet) {
      const resolved = this.sheetId(node.sheet);
      if (resolved !== undefined) id = resolved;
      else return;
    }
    this.addRectDep({ sheetId: id, ...node.range }, deps, flags);
  }

  private addRectDep(range: RangeDependency, deps: Set<string>, flags: DependencyFlags): void {
    const rows = range.endRow - range.startRow + 1;
    const columns = range.endColumn - range.startColumn + 1;
    if (rows <= 0 || columns <= 0) return;
    // Small ranges stay as exact cell edges so circular-reference diagnostics
    // remain precise. Large ranges are stored as rectangles instead of
    // materializing potentially millions of graph edges.
    if (rows * columns <= 1024) {
      for (let r = range.startRow; r <= range.endRow; r++) {
        for (let c = range.startColumn; c <= range.endColumn; c++) {
          deps.add(this.globalKey(range.sheetId, r, c));
        }
      }
      return;
    }
    flags.ranges.push(range);
  }

  private rangesIntersect(a: RangeDependency, b: RangeDependency): boolean {
    return (
      a.sheetId === b.sheetId &&
      a.startRow <= b.endRow &&
      a.endRow >= b.startRow &&
      a.startColumn <= b.endColumn &&
      a.endColumn >= b.startColumn
    );
  }

  private rangeContains(range: RangeDependency, row: number, column: number, sheetId: number): boolean {
    return (
      range.sheetId === sheetId &&
      row >= range.startRow &&
      row <= range.endRow &&
      column >= range.startColumn &&
      column <= range.endColumn
    );
  }

  private rangeDependentsOf(address: WorkbookCellAddress): string[] {
    const out: string[] = [];
    for (const [formulaKey, ranges] of this.rangeDeps) {
      if (ranges.some((range) => this.rangeContains(range, address.row, address.column, address.sheetId))) {
        out.push(formulaKey);
      }
    }
    return out;
  }

  private orderingDeps(key: string, cache?: Map<string, Set<string>>): Set<string> {
    const out = new Set(this.formulaDeps(key, cache));
    for (const dep of this.orderDeps.get(key) ?? []) out.add(this.spills.get(dep) ?? dep);
    return out;
  }

  private formulaDeps(key: string, cache?: Map<string, Set<string>>): Set<string> {
    const cached = cache?.get(key);
    if (cached) return cached;
    const out = new Set<string>();
    for (const dep of this.deps.get(key) ?? []) {
      out.add(this.spills.get(dep) ?? dep);
    }
    for (const dep of this.runtimeCellDeps.get(key) ?? []) {
      out.add(this.spills.get(dep) ?? dep);
    }
    const ranges = [...(this.rangeDeps.get(key) ?? []), ...(this.runtimeCompactRangeDeps.get(key) ?? [])];
    if (ranges.length > 0) {
      for (const formulaKey of this.formulaCells) {
        const address = this.parseGlobalKey(formulaKey);
        if (ranges.some((range) => this.rangeContains(range, address.row, address.column, address.sheetId))) {
          out.add(formulaKey);
        }
      }
      // A compact range can start inside a spill even when the spill origin is
      // outside the range. Order the owner before formulas over that range.
      for (const [owner, region] of this.spillRegions) {
        if (ranges.some((range) => this.rangesIntersect(range, region))) out.add(owner);
      }
    }
    cache?.set(key, out);
    return out;
  }

  private addDep(from: string, to: string): void {
    if (from === to) return;
    let set = this.deps.get(from);
    if (!set) {
      set = new Set<string>();
      this.deps.set(from, set);
    }
    set.add(to);

    let rev = this.dependents.get(to);
    if (!rev) {
      rev = new Set<string>();
      this.dependents.set(to, rev);
    }
    rev.add(from);
  }

  private removeDeps(key: string): void {
    const deps = this.deps.get(key);
    if (deps) {
      for (const dep of deps) this.dependents.get(dep)?.delete(key);
      this.deps.delete(key);
    }
    this.volatileCells.delete(key);
    this.selfRefs.delete(key);
    this.rangeDeps.delete(key);
    this.orderDeps.delete(key);
    this.runtimeCellDeps.delete(key);
    this.runtimeCompactRangeDeps.delete(key);
    this.runtimeReadRanges.delete(key);
    this.completionSequences.delete(key);
  }

  private ensureCell(sheetId: number, row: number, col: number): Cell {
    let sheet = this.cells.get(sheetId);
    if (!sheet) {
      sheet = new Map();
      this.cells.set(sheetId, sheet);
    }
    const key = cellKey(row, col);
    let cell = sheet.get(key);
    if (!cell) {
      cell = {};
      sheet.set(key, cell);
    }
    return cell;
  }

  private globalKey(sheetId: number, row: number, col: number): string {
    return `${sheetId}:${row}:${col}`;
  }

  private parseGlobalKey(key: string): WorkbookCellAddress {
    const parts = key.split(":").map(Number);
    return { sheetId: parts[0]!, row: parts[1]!, column: parts[2]! };
  }

  private resolveSheet(sheet: number | string | undefined): number | undefined {
    if (sheet === undefined) return undefined;
    if (typeof sheet === "number") return sheet;
    return this.sheetId(sheet);
  }

  private getCell(sheet: number | string | undefined, row: number, col: number): ExcelValue {
    const sheetId = this.resolveSheet(sheet);
    if (sheetId === undefined) return err(ExcelErrorCode.Ref);

    const sheetCells = this.cells.get(sheetId);
    if (!sheetCells) return BLANK;

    const key = cellKey(row, col);
    const cell = sheetCells.get(key);
    if (cell && (cell.formula !== undefined || !isEmptyValue(cell.value))) {
      const v = cell.value ?? BLANK;
      if (v.kind === "array") return v.values[0] ?? BLANK;
      return v;
    }

    const spillOrigin = this.spills.get(this.globalKey(sheetId, row, col));
    if (spillOrigin) {
      const origin = this.parseGlobalKey(spillOrigin);
      const originCell = this.cells.get(origin.sheetId)?.get(cellKey(origin.row, origin.column));
      if (originCell?.value?.kind === "array") {
        const arr = originCell.value;
        const r = row - origin.row;
        const c = col - origin.column;
        if (r >= 0 && r < arr.height && c >= 0 && c < arr.width) {
          return arr.values[r * arr.width + c] ?? BLANK;
        }
      }
    }

    return BLANK;
  }

  private getRangeValues(
    sheet: number | string | undefined,
    startRow: number,
    startCol: number,
    endRow: number,
    endCol: number,
  ): ExcelValue[] {
    const out: ExcelValue[] = [];
    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        out.push(this.getCell(sheet, r, c));
      }
    }
    return out;
  }

  private contextFor(
    sheetId: number,
    row: number,
    col: number,
    recorder?: {
      cell(key: string): void;
      range(range: RangeDependency): void;
    },
  ): EvaluationContext {
    const sheetName = this.sheets.get(sheetId)?.name;
    return {
      sheetId,
      sheetName,
      row,
      column: col,
      getCell: (s, r, c) => {
        const value = this.getCell(s, r, c);
        const id = this.resolveSheet(s);
        if (recorder && id !== undefined && r >= 0 && c >= 0) recorder.cell(this.globalKey(id, r, c));
        return value;
      },
      getRangeValues: (s, sr, sc, er, ec) => {
        const values = this.getRangeValues(s, sr, sc, er, ec);
        const id = this.resolveSheet(s);
        if (recorder && id !== undefined && er >= sr && ec >= sc) {
          recorder.range({ sheetId: id, startRow: sr, startColumn: sc, endRow: er, endColumn: ec });
        }
        return values;
      },
      getFormulaText: (s, r, c) => {
        const id = this.resolveSheet(s);
        return id === undefined ? undefined : this.getFormulaText(id, r, c);
      },
      getSpillRange: (s, r, c) => {
        const id = this.resolveSheet(s);
        if (id === undefined) return undefined;
        const cell = this.cells.get(id)?.get(cellKey(r, c));
        if (cell?.value?.kind !== "array") return undefined;
        return {
          startRow: r,
          startColumn: c,
          endRow: r + cell.value.height - 1,
          endColumn: c + cell.value.width - 1,
        };
      },
      resolveName: (name) => this.names.get(name.toUpperCase()),
      resolveTableColumn: () => [],
      todaySerial: () => {
        const now = new Date();
        const epoch = Date.UTC(1899, 11, 30);
        const serial = Math.floor((now.getTime() - epoch) / 86400000);
        return serial >= 60 ? serial + 1 : serial;
      },
      random: () => Math.random(),
    };
  }

  private evaluateCell(sheetId: number, row: number, col: number): ExcelValue {
    const cell = this.cells.get(sheetId)?.get(cellKey(row, col));
    if (!cell || !cell.formula) return cell?.value ?? BLANK;
    const key = this.globalKey(sheetId, row, col);
    const readCells = new Set<string>();
    const readRanges: RangeDependency[] = [];
    const recorder = {
      cell: (readKey: string) => readCells.add(readKey),
      range: (range: RangeDependency) => readRanges.push(range),
    };
    try {
      const node = parseFormula(cell.formula);
      const ctx = this.contextFor(sheetId, row, col, recorder);
      const value = this.evaluator.evaluate(node, ctx);
      if (value.kind === "array") {
        return this.applySpill(sheetId, row, col, value);
      }
      this.clearSpill(sheetId, row, col);
      return value;
    } catch {
      return err(ExcelErrorCode.Value);
    } finally {
      this.commitRuntimeReads(key, readCells, readRanges);
    }
  }

  private commitRuntimeReads(key: string, readCells: Set<string>, readRanges: RangeDependency[]): void {
    const cellDeps = new Set(readCells);
    const compactRanges: RangeDependency[] = [];
    for (const range of readRanges) {
      const rows = range.endRow - range.startRow + 1;
      const columns = range.endColumn - range.startColumn + 1;
      if (rows <= 0 || columns <= 0) continue;
      if (rows * columns <= 1024) {
        for (let r = range.startRow; r <= range.endRow; r++) {
          for (let c = range.startColumn; c <= range.endColumn; c++) {
            cellDeps.add(this.globalKey(range.sheetId, r, c));
          }
        }
      } else {
        compactRanges.push(range);
      }
    }
    if (cellDeps.size > 0) this.runtimeCellDeps.set(key, cellDeps);
    else this.runtimeCellDeps.delete(key);
    if (compactRanges.length > 0) this.runtimeCompactRangeDeps.set(key, compactRanges);
    else this.runtimeCompactRangeDeps.delete(key);
    if (readRanges.length > 0) this.runtimeReadRanges.set(key, readRanges);
    else this.runtimeReadRanges.delete(key);
    this.completionSequences.set(key, ++this.calculationClock);
  }

  private applySpill(sheetId: number, row: number, col: number, arr: ArrayValue): ExcelValue {
    const endRow = row + arr.height - 1;
    const endCol = col + arr.width - 1;
    const originKey = this.globalKey(sheetId, row, col);
    const sheet = this.cells.get(sheetId);

    // Desired spill area (excluding the origin cell).
    const desired = new Set<string>();
    for (let r = row; r <= endRow; r++) {
      for (let c = col; c <= endCol; c++) {
        if (r === row && c === col) continue;
        desired.add(this.globalKey(sheetId, r, c));
      }
    }

    // Check for blockers.
    for (const key of desired) {
      const parts = this.parseGlobalKey(key);
      const existing = sheet?.get(cellKey(parts.row, parts.column));
      if (existing && (existing.formula !== undefined || !isEmptyValue(existing.value))) {
        this.addSpillBlocker(key, originKey);
        this.clearSpill(sheetId, row, col);
        return err(ExcelErrorCode.Spill);
      }
      const otherSpillOwner = this.spills.get(key);
      if (otherSpillOwner && otherSpillOwner !== originKey) {
        this.addSpillBlocker(key, originKey);
        this.clearSpill(sheetId, row, col);
        return err(ExcelErrorCode.Spill);
      }
    }

    const oldKeys = this.spillTargets.get(originKey) ?? new Set<string>();
    const changed = oldKeys.size !== desired.size || ![...desired].every((k) => oldKeys.has(k));
    if (!changed) return arr;

    this.clearSpill(sheetId, row, col);
    if (desired.size > 0) {
      this.spillTargets.set(originKey, new Set(desired));
      this.spillRegions.set(originKey, {
        sheetId,
        startRow: row,
        startColumn: col,
        endRow,
        endColumn: endCol,
      });
    }
    for (const key of desired) this.spills.set(key, originKey);
    this.spillChanged = true;
    return arr;
  }

  private addSpillBlocker(blockerKey: string, originKey: string): void {
    let set = this.spillBlockers.get(blockerKey);
    if (!set) {
      set = new Set<string>();
      this.spillBlockers.set(blockerKey, set);
    }
    set.add(originKey);
  }

  private clearSpill(sheetId: number, row: number, col: number): void {
    const originKey = this.globalKey(sheetId, row, col);
    const removed = this.spillTargets.get(originKey);
    if (!removed || removed.size === 0) return;
    this.spillTargets.delete(originKey);
    this.spillRegions.delete(originKey);
    for (const key of removed) this.spills.delete(key);
    this.spillChanged = true;
    // Blockers for this origin are no longer blocked by this origin.
    for (const [key, set] of this.spillBlockers.entries()) {
      set.delete(originKey);
      if (set.size === 0) this.spillBlockers.delete(key);
    }
  }
}
