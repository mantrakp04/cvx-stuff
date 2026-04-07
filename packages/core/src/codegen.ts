import type { SchemaDef, FieldDef, FieldType, DerivedTableDef, IndexDef } from "./types";

function fieldToValidator(ft: FieldType, optional?: boolean): string {
  const base = ft === "id" ? "v.string()" : `v.${ft}()`;
  return optional ? `v.optional(${base})` : base;
}

function emitIndexes(indexes: IndexDef[]): string[] {
  return indexes.map((idx) =>
    `    .index("${idx.name}", [${idx.fields.map((f) => `"${f}"`).join(", ")}])`,
  );
}

export function generateSchemaCode(schema: SchemaDef): string {
  const L: string[] = [];
  L.push(`import { defineSchema, defineTable } from "convex/server";`);
  L.push(`import { v } from "convex/values";`);
  L.push(``);

  L.push(`/** Full DAG definition — imported by convex/http.ts to serve at /schema */`);
  L.push(`export const DERIVED_TABLES_CONFIG = ${JSON.stringify(schema, null, 2)} as const;`);
  L.push(``);

  L.push(`export default defineSchema({`);

  // ── Source tables ──
  for (const src of schema.sources) {
    L.push(`  ${src.name}: defineTable({`);
    for (const f of src.fields) L.push(`    ${f.name}: ${fieldToValidator(f.type, f.optional)},`);
    const hasIndexes = src.indexes && src.indexes.length > 0;
    if (hasIndexes) {
      L.push(`  })`);
      L.push(...emitIndexes(src.indexes!));
      // close with comma after last index
      const last = L.length - 1;
      L[last] = L[last] + `,`;
    } else {
      L.push(`  }),`);
    }
    L.push(``);
  }

  // ── Derived tables ──
  for (const dt of schema.derived) {
    const fields = resolveFields(schema, dt);
    L.push(`  // ${dt.operator} from ${Array.isArray(dt.source) ? dt.source.join(", ") : dt.source}`);
    L.push(`  dt_${dt.name}: defineTable({`);
    L.push(`    groupKey: v.union(v.string(), v.null()),`);
    L.push(`    rowKey: v.string(),`);
    L.push(`    sourceRowKey: v.union(v.string(), v.null()),`);
    if (fields.length > 0) {
      L.push(`    data: v.object({`);
      for (const f of fields) L.push(`      ${f.name}: ${fieldToValidator(f.type, true)},`);
      L.push(`    }),`);
    } else {
      L.push(`    data: v.any(),`);
    }
    L.push(`  })`);
    // Default indexes every derived table gets
    L.push(`    .index("by_group_row", ["groupKey", "rowKey"])`);
    L.push(`    .index("by_group", ["groupKey"])`);
    L.push(`    .index("by_source_row", ["sourceRowKey"])`);
    // User-defined additional indexes
    if (dt.indexes && dt.indexes.length > 0) {
      L.push(...emitIndexes(dt.indexes));
    }
    // close with comma after last index
    const last = L.length - 1;
    L[last] = L[last] + `,`;
    L.push(``);
  }

  L.push(`});`);
  return L.join("\n");
}

function resolveFields(schema: SchemaDef, dt: DerivedTableDef): FieldDef[] {
  // Join: merge fields from both sources with optional prefixes
  if (dt.operator === "join") {
    const sources = Array.isArray(dt.source) ? dt.source : [dt.source];
    const lp = dt.config.leftPrefix ?? "";
    const rp = dt.config.rightPrefix ?? "";
    const leftFields = resolveSourceFields(schema, sources[0] ?? "").map((f) => ({
      ...f, name: `${lp}${f.name}`, optional: true,
    }));
    const rightFields = resolveSourceFields(schema, sources[1] ?? "").map((f) => ({
      ...f, name: `${rp}${f.name}`, optional: true,
    }));
    return [...leftFields, ...rightFields];
  }

  const src = Array.isArray(dt.source) ? dt.source[0] : dt.source;
  const parentFields = resolveSourceFields(schema, src);

  if (dt.operator === "map" && dt.config.fields)
    return parentFields.filter((f) => dt.config.fields!.includes(f.name));
  if (dt.operator === "flatMap") return [];
  return parentFields;
}

function resolveSourceFields(schema: SchemaDef, name: string): FieldDef[] {
  const parentDerived = schema.derived.find((d) => d.name === name);
  const parentSource = schema.sources.find((s) => s.name === name);
  if (parentDerived) return resolveFields(schema, parentDerived);
  return parentSource?.fields ?? [];
}

export function generateMetadataJson(schema: SchemaDef): string {
  return JSON.stringify(schema);
}
