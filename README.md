# convex-derived-tables

Incrementally maintained derived tables for Convex. A helper library + visual DAG builder + data studio.

## Architecture

**`packages/core`** (`@convex-dev/derived-tables`) — publishable npm package with:
- Operator logic: `groupBy`, `filter`, `map`, `flatMap`, `limit`, `concat`
- Schema codegen: generates typed `schema.ts` from a visual DAG definition
- Trigger integration: `convex-helpers` triggers that auto-propagate changes through the DAG
- Example schemas: Stripe-like billing example

**App** — Vite + React + TanStack Router studio with:
- **DAG Canvas** (`/`) — @xyflow/react node/edge builder for designing derived table pipelines
- **Studio** (`/studio`) — inspect the DAG, view schemas, see operator configs
- **HTTP endpoint** (`/schema`) — serves schema JSON with CORS for external tools

## Why?

| Without derived tables | With derived tables |
|---|---|
| Read "orders for customer X": scan all orders, filter — O(N) | Index lookup on `dt_ordersByCustomer` — O(log N) |
| Read "high-value orders grouped by customer": scan, filter, group — O(N) | Pre-computed — O(log N) |
| Read "top 10 per product": scan, group, sort, slice — O(N log N) | Pre-computed — O(K) |
| Write one order: O(1) | O(1) + O(D) propagation (D = 1-5 derived tables) |

Small write cost for constant-time reads regardless of dataset size.

## Quick Start

```bash
bun install
bunx convex dev    # deploy functions
bun dev            # start the UI
```

### Load the Stripe example

Click **"Load Stripe Example"** in the builder sidebar. This creates:
- 3 source tables: `customers`, `charges`, `subscriptions`
- 11 derived tables: `chargesByCustomer`, `chargesByStatus`, `highValueCharges`, `highValueByCustomer`, `activeSubscriptions`, `subsByPlan`, `customerDirectory`, `customersByRegion`, `activeCustomers`, `topChargesByCustomer`, `revenueEvents`

Shows groupBy chains, filters, maps, limits, and concat — all visualized as a DAG.

### Use the generated schema

1. Click **"Show schema.ts"** → **"Copy"**
2. Paste into `convex/schema.ts`
3. Run `bunx convex dev`
4. Switch to the **Studio** tab

## External URL support

Any Convex deployment with this package exposes a `/schema` HTTP endpoint. Paste a remote Convex HTTP URL into the builder sidebar, and it auto-fetches the schema via React Query with caching and refetching.

This means:
- Third-party users can link their Convex HTTP URL to use the builder
- The builder auto-refreshes when the remote schema changes
- Multiple teams can share schema definitions via URL

## Using the core package

### Install

```bash
bun add @convex-dev/derived-tables convex-helpers
```

### Auto-propagation with triggers

```ts
// convex/triggers.ts
import { Triggers } from "convex-helpers/server/triggers";
import { mutation } from "./_generated/server";
import { registerDerivedTriggers } from "@convex-dev/derived-tables/triggers";
import type { DataModel } from "./_generated/dataModel";

const schema = { sources: [...], derived: [...] };
const triggers = new Triggers<DataModel>();
registerDerivedTriggers(triggers, schema);

// Wrap your mutations — triggers fire automatically
export const createOrder = triggers.wrap(
  mutation({
    handler: async (ctx, args) => {
      await ctx.db.insert("orders", data);
      // derived tables update automatically!
    },
  })
);
```

### Manual propagation

```ts
import { applyOperator } from "@convex-dev/derived-tables";

const changes = applyOperator("groupBy", { field: "customerId" }, {
  rowKey: "order-1",
  groupKey: null,
  oldData: null,
  newData: { customerId: "c1", amount: 1500 },
});
// Write `changes` to your dt_* tables
```

### Schema codegen

```ts
import { generateSchemaCode } from "@convex-dev/derived-tables";

const code = generateSchemaCode({
  sources: [{ name: "orders", fields: [{ name: "customerId", type: "string" }] }],
  derived: [{ name: "byCustomer", operator: "groupBy", source: "orders", config: { field: "customerId" } }],
});
// `code` is a complete convex/schema.ts string
```

## Operators

| Op | Config | Behavior |
|---|---|---|
| `groupBy` | `{ field }` | Partition rows by field value |
| `filter` | `{ rules: [{ field, op, value }] }` | Keep matching rows. Ops: eq, neq, gt, gte, lt, lte, in, exists, notExists |
| `map` | `{ fields: [...] }` | Select/project specific fields |
| `flatMap` | `{ arrayField }` | Expand array field into individual rows |
| `limit` | `{ limit: N }` | Keep top N rows per group |
| `concat` | (multiple sources) | Merge rows from multiple upstream tables |

Operators chain: `charges` → `highValueCharges` (filter) → `highValueByCustomer` (groupBy). Changes propagate through the entire DAG.

## Project structure

```
packages/core/          @convex-dev/derived-tables (npm)
  src/
    types.ts            Shared types
    operators.ts        Pure operator logic
    codegen.ts          Schema code generation
    triggers.ts         convex-helpers trigger integration
    examples.ts         Stripe-like example schema
convex/
  schema.ts             Generated schema (paste from builder)
  http.ts               /schema HTTP endpoint (CORS)
  metadata.ts           DAG metadata CRUD
src/
  routes/
    index.tsx           DAG canvas builder (@xyflow/react)
    studio.tsx           Data studio
```
