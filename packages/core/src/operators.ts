import type { Change, FilterRule, OperatorConfig, OperatorType } from "./types";

function getField(data: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let v: unknown = data;
  for (const p of parts) {
    if (v == null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[p];
  }
  return v;
}

function pickFields(data: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f] = getField(data, f);
  return out;
}

function evaluateRules(data: Record<string, unknown>, rules: FilterRule[]): boolean {
  for (const r of rules) {
    const v = getField(data, r.field);
    switch (r.op) {
      case "eq": if (v !== r.value) return false; break;
      case "neq": if (v === r.value) return false; break;
      case "gt": if (typeof v !== "number" || typeof r.value !== "number" || !(v > r.value)) return false; break;
      case "gte": if (typeof v !== "number" || typeof r.value !== "number" || !(v >= r.value)) return false; break;
      case "lt": if (typeof v !== "number" || typeof r.value !== "number" || !(v < r.value)) return false; break;
      case "lte": if (typeof v !== "number" || typeof r.value !== "number" || !(v <= r.value)) return false; break;
      case "in": if (!Array.isArray(r.value) || !(r.value as unknown[]).includes(v)) return false; break;
      case "exists": if (v === null || v === undefined) return false; break;
      case "notExists": if (v !== null && v !== undefined) return false; break;
      default: return false;
    }
  }
  return true;
}

export function applyGroupBy(config: OperatorConfig, change: Change): Change[] {
  const field = config.field;
  if (!field) return [];
  const oldGK = change.oldData !== null ? JSON.stringify(getField(change.oldData, field)) : null;
  const newGK = change.newData !== null ? JSON.stringify(getField(change.newData, field)) : null;

  if (oldGK !== null && newGK !== null && oldGK === newGK) {
    return [{ rowKey: change.rowKey, groupKey: newGK, oldData: change.oldData, newData: change.newData }];
  }
  const out: Change[] = [];
  if (oldGK !== null && change.oldData !== null) out.push({ rowKey: change.rowKey, groupKey: oldGK, oldData: change.oldData, newData: null });
  if (newGK !== null && change.newData !== null) out.push({ rowKey: change.rowKey, groupKey: newGK, oldData: null, newData: change.newData });
  return out;
}

export function applyMap(config: OperatorConfig, change: Change): Change[] {
  let oldM: Record<string, unknown> | null = null;
  let newM: Record<string, unknown> | null = null;
  if (config.fields) {
    if (change.oldData) oldM = pickFields(change.oldData, config.fields);
    if (change.newData) newM = pickFields(change.newData, config.fields);
  } else {
    oldM = change.oldData; newM = change.newData;
  }
  if (!oldM && !newM) return [];
  return [{ rowKey: change.rowKey, groupKey: change.groupKey, oldData: oldM, newData: newM }];
}

export function applyFilter(config: OperatorConfig, change: Change): Change[] {
  const rules = config.rules ?? [];
  const oldP = change.oldData !== null && evaluateRules(change.oldData, rules);
  const newP = change.newData !== null && evaluateRules(change.newData, rules);
  if (!oldP && !newP) return [];
  return [{ rowKey: change.rowKey, groupKey: change.groupKey, oldData: oldP ? change.oldData : null, newData: newP ? change.newData : null }];
}

export function applyFlatMap(config: OperatorConfig, change: Change): { removedSourceKey: string | null; newRows: Array<{ rowKey: string; data: Record<string, unknown> }> } {
  const removedSourceKey = change.oldData !== null ? change.rowKey : null;
  const newRows: Array<{ rowKey: string; data: Record<string, unknown> }> = [];
  if (change.newData !== null && config.arrayField) {
    const arr = getField(change.newData, config.arrayField);
    if (Array.isArray(arr)) {
      for (let i = 0; i < arr.length; i++) {
        const item = typeof arr[i] === "object" && arr[i] !== null ? (arr[i] as Record<string, unknown>) : { value: arr[i] };
        newRows.push({ rowKey: `${change.rowKey}:${i}`, data: item });
      }
    }
  }
  return { removedSourceKey, newRows };
}

export function applyDistinct(config: OperatorConfig, change: Change): Change[] {
  // Distinct is handled in triggers.ts (needs to check existing rows).
  // Pure part: just pass through. The trigger deduplicates.
  return applyGroupBy(config, change);
}

export function applySort(_config: OperatorConfig, change: Change): Change[] {
  // Sort is a view-level concept. We store all rows; the sort field is used
  // at query time or maintained via the trigger recomputing order.
  // Pure part: passthrough. Trigger assigns sort-key.
  if (change.oldData === null && change.newData === null) return [];
  return [change];
}

export function applyOperator(type: OperatorType, config: OperatorConfig, change: Change): Change[] {
  switch (type) {
    case "groupBy":   return applyGroupBy(config, change);
    case "distinct":  return applyDistinct(config, change);
    case "map":       return applyMap(config, change);
    case "filter":    return applyFilter(config, change);
    case "sort":      return applySort(config, change);
    case "concat":    return [change];
    // These need DB access — handled in triggers.ts:
    case "join":
    case "lookup":
    case "aggregate":
    case "pivot":
    case "window":
      return [];
    default: return [];
  }
}
