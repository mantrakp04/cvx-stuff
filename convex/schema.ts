import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/** Full DAG definition — imported by convex/http.ts to serve at /schema */
export const DERIVED_TABLES_CONFIG = {
  "sources": [
    {
      "name": "orders",
      "fields": [
        { "name": "customerId", "type": "string" }
      ]
    }
  ],
  "derived": [
    {
      "name": "test",
      "operator": "groupBy",
      "source": "orders",
      "config": { "field": "customerId" }
    }
  ]
} as const;

export default defineSchema({
  orders: defineTable({
    customerId: v.string(),
  }),

  // groupBy from orders
  dt_test: defineTable({
    groupKey: v.union(v.string(), v.null()),
    rowKey: v.string(),
    sourceRowKey: v.union(v.string(), v.null()),
    data: v.object({
      customerId: v.optional(v.string()),
    }),
  })
    .index("by_group_row", ["groupKey", "rowKey"])
    .index("by_group", ["groupKey"])
    .index("by_source_row", ["sourceRowKey"]),
});
