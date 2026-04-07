/**
 * convex-helpers trigger integration.
 *
 * Registers triggers on source tables that automatically propagate
 * changes through the entire derived tables DAG — including joins.
 *
 * Usage:
 *   import { Triggers } from "convex-helpers/server/triggers";
 *   import { registerDerivedTriggers } from "@convex-dev/derived-tables/triggers";
 *
 *   const triggers = new Triggers<DataModel>();
 *   registerDerivedTriggers(triggers, schema);
 *
 *   // Wrap your mutations:
 *   export const createOrder = triggers.wrap(mutation({ ... }));
 */
import type { SchemaDef, Change, OperatorConfig } from "./types";
import { applyOperator, applyFlatMap } from "./operators";

type TriggerChange = {
  id: string;
  oldDoc: Record<string, unknown> | undefined;
  newDoc: Record<string, unknown> | undefined;
};

type DbQuery = {
  collect(): Promise<Array<Record<string, unknown>>>;
  first(): Promise<Record<string, unknown> | null>;
};

type MutationCtx = {
  db: {
    query(table: string): {
      withIndex(name: string, fn: (q: Record<string, (v: unknown) => unknown>) => unknown): DbQuery;
      filter(fn: (q: Record<string, unknown>) => unknown): DbQuery;
      collect(): Promise<Array<Record<string, unknown>>>;
    };
    insert(table: string, doc: Record<string, unknown>): Promise<unknown>;
    patch(id: unknown, fields: Record<string, unknown>): Promise<void>;
    delete(id: unknown): Promise<void>;
  };
};

type TriggersLike = {
  register(table: string, fn: (ctx: MutationCtx, change: TriggerChange) => Promise<void>): void;
};

export function registerDerivedTriggers(
  triggers: TriggersLike,
  schema: SchemaDef,
): void {
  for (const source of schema.sources) {
    triggers.register(source.name, async (ctx: MutationCtx, change: TriggerChange) => {
      await propagateFromSource(ctx, schema, source.name, {
        rowKey: change.id,
        groupKey: null,
        oldData: (change.oldDoc as Record<string, unknown>) ?? null,
        newData: (change.newDoc as Record<string, unknown>) ?? null,
      });
    });
  }
}

/** Resolve a source name to its actual Convex table name. */
function resolveTableName(schema: SchemaDef, name: string): string {
  if (schema.sources.some((s) => s.name === name)) return name;
  return `dt_${name}`;
}

async function propagateFromSource(
  ctx: MutationCtx,
  schema: SchemaDef,
  sourceName: string,
  change: Change,
  depth = 0,
): Promise<void> {
  if (depth > 20) throw new Error("Derived table propagation depth exceeded");

  const dependents = schema.derived.filter((d) => {
    const srcs = Array.isArray(d.source) ? d.source : [d.source];
    return srcs.includes(sourceName);
  });

  for (const dt of dependents) {
    const table = `dt_${dt.name}`;

    // ─── JOIN ───
    if (dt.operator === "join") {
      await processJoin(ctx, schema, dt, table, sourceName, change, depth);
      continue;
    }

    // ─── LOOKUP ───
    if (dt.operator === "lookup") {
      await processLookup(ctx, schema, dt, table, change, depth);
      continue;
    }

    // ─── AGGREGATE ───
    if (dt.operator === "aggregate") {
      await processAggregate(ctx, schema, dt, table, change, depth);
      continue;
    }

    // ─── PIVOT ───
    if (dt.operator === "pivot") {
      await processPivot(ctx, schema, dt, table, change, depth);
      continue;
    }

    // ─── WINDOW ───
    if (dt.operator === "window") {
      await processWindow(ctx, schema, dt, table, change, depth);
      continue;
    }

    // ─── FLATMAP ───
    if (dt.operator === "flatMap") {
      const result = applyFlatMap(dt.config, change);
      if (result.removedSourceKey) {
        const old = await ctx.db.query(table)
          .withIndex("by_source_row", (q) => q["eq"]("sourceRowKey", result.removedSourceKey))
          .collect();
        for (const row of old) {
          await ctx.db.delete(row["_id"]);
          await propagateFromSource(ctx, schema, dt.name, {
            rowKey: row["rowKey"] as string,
            groupKey: row["groupKey"] as string | null,
            oldData: row["data"] as Record<string, unknown>,
            newData: null,
          }, depth + 1);
        }
      }
      for (const nr of result.newRows) {
        await ctx.db.insert(table, { groupKey: change.groupKey, rowKey: nr.rowKey, sourceRowKey: change.rowKey, data: nr.data });
        await propagateFromSource(ctx, schema, dt.name, {
          rowKey: nr.rowKey, groupKey: change.groupKey, oldData: null, newData: nr.data,
        }, depth + 1);
      }
      continue;
    }

    // ─── LIMIT ───
    if (dt.operator === "limit") {
      await recomputeLimit(ctx, schema, dt, table, change, depth);
      continue;
    }

    // ─── SIMPLE OPERATORS ───
    const derivedChanges = applyOperator(dt.operator, dt.config, change);
    for (const dc of derivedChanges) {
      await writeDerivedChange(ctx, table, dc);
      await propagateFromSource(ctx, schema, dt.name, dc, depth + 1);
    }
  }
}

// =====================================================================
// JOIN — supports inner, left, right, full, cross, semi, anti
// =====================================================================

// Helpers shared across join logic
function getVal(row: Record<string, unknown>, field: string, isDerived: boolean): unknown {
  if (isDerived) return (row["data"] as Record<string, unknown> | undefined)?.[field];
  return row[field];
}
function getData(row: Record<string, unknown>, isDerived: boolean): Record<string, unknown> {
  if (isDerived) return (row["data"] as Record<string, unknown>) ?? {};
  const { _id, _creationTime, ...rest } = row;
  return rest;
}
function rowKey(row: Record<string, unknown>): string {
  return (row["rowKey"] as string) ?? (row["_id"] as string) ?? "";
}
function prefix(data: Record<string, unknown>, p: string): Record<string, unknown> {
  if (!p) return data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) out[`${p}${k}`] = v;
  return out;
}

async function processJoin(
  ctx: MutationCtx,
  schema: SchemaDef,
  dt: SchemaDef["derived"][number],
  table: string,
  changedSource: string,
  change: Change,
  depth: number,
): Promise<void> {
  const sources = Array.isArray(dt.source) ? dt.source : [dt.source];
  if (sources.length < 2) return;

  const [leftName, rightName] = sources;
  const cfg = dt.config;
  const lf = cfg.leftField ?? "id";
  const rf = cfg.rightField ?? "id";
  const jt = cfg.joinType ?? "inner";
  const lp = cfg.leftPrefix ?? "";
  const rp = cfg.rightPrefix ?? "";

  const leftTbl = resolveTableName(schema, leftName);
  const rightTbl = resolveTableName(schema, rightName);
  const lDerived = !schema.sources.some((s) => s.name === leftName);
  const rDerived = !schema.sources.some((s) => s.name === rightName);

  // ── Determine which left rows are affected by this change ──
  // For left-side changes: just the changed row
  // For right-side changes: all left rows whose join key matched old or new right key
  // For cross: every left row is affected

  let affectedLeftKeys: Set<string>;

  if (changedSource === leftName) {
    affectedLeftKeys = new Set([change.rowKey]);
  } else {
    // Right side changed — find left rows referencing old or new key
    const oldRightKey = change.oldData ? change.oldData[rf] : undefined;
    const newRightKey = change.newData ? change.newData[rf] : undefined;
    const allLeft = await ctx.db.query(leftTbl).collect();

    if (jt === "cross") {
      affectedLeftKeys = new Set(allLeft.map(rowKey));
    } else {
      affectedLeftKeys = new Set<string>();
      for (const lr of allLeft) {
        const lVal = getVal(lr, lf, lDerived);
        if (lVal === oldRightKey || lVal === newRightKey) affectedLeftKeys.add(rowKey(lr));
      }
    }
  }

  // ── For each affected left row: delete old output, recompute ──
  const allLeft = await ctx.db.query(leftTbl).collect();
  const allRight = await ctx.db.query(rightTbl).collect();

  for (const lKey of affectedLeftKeys) {
    // Delete existing joined rows for this left key
    const existing = await ctx.db.query(table)
      .withIndex("by_source_row", (q) => q["eq"]("sourceRowKey", lKey))
      .collect();
    for (const row of existing) {
      await ctx.db.delete(row["_id"]);
      await propagateFromSource(ctx, schema, dt.name, {
        rowKey: row["rowKey"] as string, groupKey: null,
        oldData: row["data"] as Record<string, unknown>, newData: null,
      }, depth + 1);
    }

    // Find the left row
    const leftRow = allLeft.find((r) => rowKey(r) === lKey);
    if (!leftRow) continue;
    const lData = getData(leftRow, lDerived);
    const lVal = getVal(leftRow, lf, lDerived);

    // Find matching right rows
    const matches = jt === "cross"
      ? allRight
      : allRight.filter((r) => getVal(r, rf, rDerived) === lVal);

    // ── Emit based on join type ──

    if (jt === "semi") {
      // Semi: emit left row if ANY right match exists (no right data merged)
      if (matches.length > 0) {
        const key = `${lKey}:_semi`;
        const data = { ...prefix(lData, lp) };
        await ctx.db.insert(table, { groupKey: null, rowKey: key, sourceRowKey: lKey, data });
        await propagateFromSource(ctx, schema, dt.name, { rowKey: key, groupKey: null, oldData: null, newData: data }, depth + 1);
      }
      continue;
    }

    if (jt === "anti") {
      // Anti: emit left row if NO right match exists
      if (matches.length === 0) {
        const key = `${lKey}:_anti`;
        const data = { ...prefix(lData, lp) };
        await ctx.db.insert(table, { groupKey: null, rowKey: key, sourceRowKey: lKey, data });
        await propagateFromSource(ctx, schema, dt.name, { rowKey: key, groupKey: null, oldData: null, newData: data }, depth + 1);
      }
      continue;
    }

    // inner / left / right / full / cross: emit merged rows for each match
    if (matches.length > 0) {
      for (const rr of matches) {
        const rKey = rowKey(rr);
        const mKey = `${lKey}:${rKey}`;
        const data = { ...prefix(lData, lp), ...prefix(getData(rr, rDerived), rp) };
        await ctx.db.insert(table, { groupKey: null, rowKey: mKey, sourceRowKey: lKey, data });
        await propagateFromSource(ctx, schema, dt.name, { rowKey: mKey, groupKey: null, oldData: null, newData: data }, depth + 1);
      }
    } else if (jt === "left" || jt === "full") {
      // No right match — emit left with null right
      const mKey = `${lKey}:_null`;
      const data = { ...prefix(lData, lp) };
      await ctx.db.insert(table, { groupKey: null, rowKey: mKey, sourceRowKey: lKey, data });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: mKey, groupKey: null, oldData: null, newData: data }, depth + 1);
    }
    // inner: no match = no output (already handled by not entering the block)
  }

  // ── Right/full join: emit unmatched right rows ──
  if (jt === "right" || jt === "full") {
    // Delete existing right-only rows (sourceRowKey starts with "_right:")
    const existingRightOnly = await ctx.db.query(table)
      .withIndex("by_source_row", (q) => q["eq"]("sourceRowKey", `_right:${change.rowKey}`))
      .collect();
    for (const row of existingRightOnly) {
      await ctx.db.delete(row["_id"]);
      await propagateFromSource(ctx, schema, dt.name, {
        rowKey: row["rowKey"] as string, groupKey: null,
        oldData: row["data"] as Record<string, unknown>, newData: null,
      }, depth + 1);
    }

    // For each right row: check if it has ANY left match
    for (const rr of allRight) {
      const rVal = getVal(rr, rf, rDerived);
      const hasLeftMatch = allLeft.some((lr) => getVal(lr, lf, lDerived) === rVal);
      if (!hasLeftMatch) {
        const rKey = rowKey(rr);
        const mKey = `_null:${rKey}`;
        const data = { ...prefix(getData(rr, rDerived), rp) };
        await ctx.db.insert(table, { groupKey: null, rowKey: mKey, sourceRowKey: `_right:${rKey}`, data });
        await propagateFromSource(ctx, schema, dt.name, { rowKey: mKey, groupKey: null, oldData: null, newData: data }, depth + 1);
      }
    }
  }
}

// =====================================================================
// LOOKUP — enrich each source row with a single doc from another table
// =====================================================================
async function processLookup(
  ctx: MutationCtx, schema: SchemaDef,
  dt: SchemaDef["derived"][number], table: string,
  change: Change, depth: number,
): Promise<void> {
  const cfg = dt.config;
  const sources = Array.isArray(dt.source) ? dt.source : [dt.source];
  const targetName = sources[1] ?? sources[0];
  const targetTbl = resolveTableName(schema, targetName);
  const tDerived = !schema.sources.some((s) => s.name === targetName);
  const srcField = cfg.lookupField ?? "id";
  const tgtField = cfg.lookupTargetField ?? "id";
  const nestKey = cfg.lookupAs ?? "lookup";

  // Delete old
  if (change.oldData !== null) {
    const old = await ctx.db.query(table)
      .withIndex("by_group_row", (q) => q["eq"]("groupKey", change.groupKey)["eq"]("rowKey", change.rowKey)).first();
    if (old) { await ctx.db.delete(old["_id"]); await propagateFromSource(ctx, schema, dt.name, { rowKey: change.rowKey, groupKey: change.groupKey, oldData: old["data"] as Record<string, unknown>, newData: null }, depth + 1); }
  }
  // Insert new
  if (change.newData !== null) {
    const lookupVal = change.newData[srcField];
    const allTarget = await ctx.db.query(targetTbl).collect();
    const match = allTarget.find((r) => getVal(r, tgtField, tDerived) === lookupVal);
    const enriched = { ...change.newData, [nestKey]: match ? getData(match, tDerived) : null };
    await ctx.db.insert(table, { groupKey: change.groupKey, rowKey: change.rowKey, sourceRowKey: change.rowKey, data: enriched });
    await propagateFromSource(ctx, schema, dt.name, { rowKey: change.rowKey, groupKey: change.groupKey, oldData: null, newData: enriched }, depth + 1);
  }
}

// =====================================================================
// AGGREGATE — compute sum/count/avg/min/max per group
// =====================================================================
async function processAggregate(
  ctx: MutationCtx, schema: SchemaDef,
  dt: SchemaDef["derived"][number], table: string,
  change: Change, depth: number,
): Promise<void> {
  const cfg = dt.config;
  const gField = cfg.aggregateGroupField ?? cfg.field ?? "_all";
  const aggDefs = cfg.aggregates ?? [];
  const sources = Array.isArray(dt.source) ? dt.source : [dt.source];
  const srcTbl = resolveTableName(schema, sources[0]);

  // Determine affected group key
  const oldGK = change.oldData ? JSON.stringify((change.oldData as Record<string, unknown>)[gField] ?? "_all") : null;
  const newGK = change.newData ? JSON.stringify((change.newData as Record<string, unknown>)[gField] ?? "_all") : null;
  const affectedGroups = new Set<string>();
  if (oldGK) affectedGroups.add(oldGK);
  if (newGK) affectedGroups.add(newGK);

  const srcDerived = !schema.sources.some((s) => s.name === sources[0]);

  for (const gk of affectedGroups) {
    // Get all source rows for this group
    const allSrc = await ctx.db.query(srcTbl).collect();
    const groupRows = allSrc.filter((r) => {
      const v = srcDerived ? (r["data"] as Record<string, unknown>)?.[gField] : r[gField];
      return JSON.stringify(v ?? "_all") === gk;
    });

    // Compute aggregates
    const result: Record<string, unknown> = { _groupKey: JSON.parse(gk) };
    for (const agg of aggDefs) {
      const vals = groupRows.map((r) => {
        const d = srcDerived ? (r["data"] as Record<string, unknown>) : r;
        return d?.[agg.sourceField];
      });
      const nums = vals.filter((v): v is number => typeof v === "number");
      switch (agg.op) {
        case "count": result[agg.outputField] = vals.length; break;
        case "sum": result[agg.outputField] = nums.reduce((a, b) => a + b, 0); break;
        case "avg": result[agg.outputField] = nums.length > 0 ? nums.reduce((a, b) => a + b, 0) / nums.length : null; break;
        case "min": result[agg.outputField] = nums.length > 0 ? Math.min(...nums) : null; break;
        case "max": result[agg.outputField] = nums.length > 0 ? Math.max(...nums) : null; break;
        case "first": result[agg.outputField] = vals[0] ?? null; break;
        case "last": result[agg.outputField] = vals[vals.length - 1] ?? null; break;
        case "collect": result[agg.outputField] = vals; break;
      }
    }

    // Upsert the aggregate row
    const existingRow = await ctx.db.query(table)
      .withIndex("by_group_row", (q) => q["eq"]("groupKey", gk)["eq"]("rowKey", gk)).first();
    if (existingRow) {
      const oldData = existingRow["data"] as Record<string, unknown>;
      await ctx.db.patch(existingRow["_id"], { data: result });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: gk, groupKey: gk, oldData, newData: result }, depth + 1);
    } else if (groupRows.length > 0) {
      await ctx.db.insert(table, { groupKey: gk, rowKey: gk, sourceRowKey: null, data: result });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: gk, groupKey: gk, oldData: null, newData: result }, depth + 1);
    }
  }
}

// =====================================================================
// PIVOT — transpose rows into columns by key/value field pair
// =====================================================================
async function processPivot(
  ctx: MutationCtx, schema: SchemaDef,
  dt: SchemaDef["derived"][number], table: string,
  change: Change, depth: number,
): Promise<void> {
  const cfg = dt.config;
  const keyField = cfg.pivotKeyField ?? "key";
  const valField = cfg.pivotValueField ?? "value";
  const gField = cfg.field ?? "_all"; // group pivot by this field
  const sources = Array.isArray(dt.source) ? dt.source : [dt.source];
  const srcTbl = resolveTableName(schema, sources[0]);
  const srcDerived = !schema.sources.some((s) => s.name === sources[0]);

  // Determine affected pivot group
  const getGK = (data: Record<string, unknown> | null) => data ? JSON.stringify(data[gField] ?? "_all") : null;
  const affectedGroups = new Set<string>();
  const oldGK = getGK(change.oldData); if (oldGK) affectedGroups.add(oldGK);
  const newGK = getGK(change.newData); if (newGK) affectedGroups.add(newGK);

  for (const gk of affectedGroups) {
    const allSrc = await ctx.db.query(srcTbl).collect();
    const groupRows = allSrc.filter((r) => {
      const d = srcDerived ? (r["data"] as Record<string, unknown>) : r;
      return JSON.stringify(d?.[gField] ?? "_all") === gk;
    });

    // Build pivoted row: { [keyFieldValue]: valueFieldValue }
    const pivoted: Record<string, unknown> = { _groupKey: JSON.parse(gk) };
    for (const r of groupRows) {
      const d = srcDerived ? (r["data"] as Record<string, unknown>) : r;
      const k = String(d?.[keyField] ?? "");
      if (k) pivoted[k] = d?.[valField];
    }

    const existingRow = await ctx.db.query(table)
      .withIndex("by_group_row", (q) => q["eq"]("groupKey", gk)["eq"]("rowKey", gk)).first();
    if (existingRow) {
      await ctx.db.patch(existingRow["_id"], { data: pivoted });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: gk, groupKey: gk, oldData: existingRow["data"] as Record<string, unknown>, newData: pivoted }, depth + 1);
    } else if (groupRows.length > 0) {
      await ctx.db.insert(table, { groupKey: gk, rowKey: gk, sourceRowKey: null, data: pivoted });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: gk, groupKey: gk, oldData: null, newData: pivoted }, depth + 1);
    }
  }
}

// =====================================================================
// WINDOW — rank / row_number / running totals within a partition
// =====================================================================
async function processWindow(
  ctx: MutationCtx, schema: SchemaDef,
  dt: SchemaDef["derived"][number], table: string,
  change: Change, depth: number,
): Promise<void> {
  const cfg = dt.config;
  const partField = cfg.partitionField ?? cfg.field;
  const orderField = cfg.orderField ?? cfg.field ?? "rowKey";
  const fn = cfg.windowFn ?? "row_number";
  const outField = cfg.windowOutputField ?? "_window";
  const sources = Array.isArray(dt.source) ? dt.source : [dt.source];
  const srcTbl = resolveTableName(schema, sources[0]);
  const srcDerived = !schema.sources.some((s) => s.name === sources[0]);

  const getD = (r: Record<string, unknown>) => srcDerived ? (r["data"] as Record<string, unknown>) ?? {} : (() => { const { _id, _creationTime, ...rest } = r; return rest; })();
  const getPartKey = (r: Record<string, unknown>) => partField ? JSON.stringify(getD(r)[partField] ?? "_all") : "_all";

  // Determine affected partitions
  const partitions = new Set<string>();
  if (change.oldData) partitions.add(JSON.stringify(change.oldData[partField ?? ""] ?? "_all"));
  if (change.newData) partitions.add(JSON.stringify(change.newData[partField ?? ""] ?? "_all"));

  for (const pk of partitions) {
    // Clear existing window rows for this partition
    const existing = await ctx.db.query(table)
      .withIndex("by_group", (q) => q["eq"]("groupKey", pk)).collect();
    for (const row of existing) {
      await ctx.db.delete(row["_id"]);
      await propagateFromSource(ctx, schema, dt.name, { rowKey: row["rowKey"] as string, groupKey: pk, oldData: row["data"] as Record<string, unknown>, newData: null }, depth + 1);
    }

    // Get all source rows for this partition, sorted by orderField
    const allSrc = await ctx.db.query(srcTbl).collect();
    const partRows = allSrc.filter((r) => getPartKey(r) === pk);
    partRows.sort((a, b) => {
      const av = getD(a)[orderField]; const bv = getD(b)[orderField];
      if (typeof av === "number" && typeof bv === "number") return av - bv;
      return String(av ?? "").localeCompare(String(bv ?? ""));
    });

    // Compute window values
    let runningSum = 0; let runningCount = 0;
    for (let i = 0; i < partRows.length; i++) {
      const r = partRows[i];
      const d = getD(r);
      const rk = rowKey(r);
      const orderVal = typeof d[orderField] === "number" ? (d[orderField] as number) : 0;
      runningSum += orderVal;
      runningCount++;

      let windowVal: unknown;
      switch (fn) {
        case "row_number": windowVal = i + 1; break;
        case "rank": {
          // Find how many rows have a strictly smaller orderVal
          const smaller = partRows.filter((pr, pi) => pi < i && getD(pr)[orderField] !== d[orderField]).length;
          windowVal = smaller + 1; break;
        }
        case "dense_rank": {
          const uniqueVals = [...new Set(partRows.slice(0, i + 1).map((pr) => JSON.stringify(getD(pr)[orderField])))];
          windowVal = uniqueVals.length; break;
        }
        case "running_sum": windowVal = runningSum; break;
        case "running_avg": windowVal = runningSum / runningCount; break;
        case "lag": windowVal = i > 0 ? getD(partRows[i - 1])[orderField] : null; break;
        case "lead": windowVal = i < partRows.length - 1 ? getD(partRows[i + 1])[orderField] : null; break;
        default: windowVal = null;
      }

      const enriched = { ...d, [outField]: windowVal };
      await ctx.db.insert(table, { groupKey: pk, rowKey: rk, sourceRowKey: rk, data: enriched });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: rk, groupKey: pk, oldData: null, newData: enriched }, depth + 1);
    }
  }
}

// =====================================================================
// WRITE + LIMIT helpers
// =====================================================================
async function writeDerivedChange(ctx: MutationCtx, table: string, ch: Change): Promise<void> {
  if (ch.oldData !== null && ch.newData === null) {
    const row = await ctx.db.query(table)
      .withIndex("by_group_row", (q) => q["eq"]("groupKey", ch.groupKey)["eq"]("rowKey", ch.rowKey))
      .first();
    if (row) await ctx.db.delete(row["_id"]);
  } else if (ch.newData !== null) {
    const row = await ctx.db.query(table)
      .withIndex("by_group_row", (q) => q["eq"]("groupKey", ch.groupKey)["eq"]("rowKey", ch.rowKey))
      .first();
    if (row) {
      await ctx.db.patch(row["_id"], { data: ch.newData });
    } else {
      await ctx.db.insert(table, { groupKey: ch.groupKey, rowKey: ch.rowKey, sourceRowKey: null, data: ch.newData });
    }
  }
}

async function recomputeLimit(
  ctx: MutationCtx,
  schema: SchemaDef,
  dt: SchemaDef["derived"][number],
  table: string,
  change: Change,
  depth: number,
): Promise<void> {
  const limitN = dt.config.limit ?? 0;
  const gk = change.groupKey;

  const current = await ctx.db.query(table)
    .withIndex("by_group", (q) => q["eq"]("groupKey", gk))
    .collect();
  const currentByKey = new Map(current.map((r) => [r["rowKey"] as string, r]));

  const rowMap = new Map<string, Record<string, unknown>>();
  for (const r of current) rowMap.set(r["rowKey"] as string, r["data"] as Record<string, unknown>);
  if (change.oldData !== null) rowMap.delete(change.rowKey);
  if (change.newData !== null) rowMap.set(change.rowKey, change.newData);

  const keepKeys = new Set([...rowMap.keys()].sort().slice(0, limitN));

  for (const r of current) {
    const key = r["rowKey"] as string;
    if (!keepKeys.has(key)) {
      await ctx.db.delete(r["_id"]);
      await propagateFromSource(ctx, schema, dt.name, {
        rowKey: key, groupKey: gk, oldData: r["data"] as Record<string, unknown>, newData: null,
      }, depth + 1);
    }
  }

  for (const key of keepKeys) {
    const data = rowMap.get(key)!;
    const existing = currentByKey.get(key);
    if (!existing) {
      await ctx.db.insert(table, { groupKey: gk, rowKey: key, sourceRowKey: key, data });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: key, groupKey: gk, oldData: null, newData: data }, depth + 1);
    } else if (JSON.stringify(existing["data"]) !== JSON.stringify(data)) {
      await ctx.db.patch(existing["_id"], { data });
      await propagateFromSource(ctx, schema, dt.name, { rowKey: key, groupKey: gk, oldData: existing["data"] as Record<string, unknown>, newData: data }, depth + 1);
    }
  }
}
