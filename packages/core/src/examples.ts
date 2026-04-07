import type { SchemaDef } from "./types";

/**
 * Based on the get-convex/stripe component.
 * Demonstrates all operator types with real Stripe billing data.
 */
export const STRIPE_EXAMPLE: SchemaDef = {
  sources: [
    {
      name: "customers",
      fields: [
        { name: "stripeCustomerId", type: "string" },
        { name: "email", type: "string", optional: true },
        { name: "name", type: "string", optional: true },
        { name: "plan", type: "string", optional: true },
        { name: "userId", type: "string", optional: true },
      ],
      indexes: [
        { name: "by_stripe_id", fields: ["stripeCustomerId"] },
        { name: "by_email", fields: ["email"] },
        { name: "by_user_id", fields: ["userId"] },
      ],
    },
    {
      name: "payments",
      fields: [
        { name: "stripeCustomerId", type: "string" },
        { name: "amount", type: "number" },
        { name: "currency", type: "string" },
        { name: "status", type: "string" },
        { name: "created", type: "number" },
        { name: "userId", type: "string", optional: true },
      ],
      indexes: [
        { name: "by_customer", fields: ["stripeCustomerId"] },
        { name: "by_status", fields: ["status", "created"] },
        { name: "by_user_id", fields: ["userId"] },
      ],
    },
    {
      name: "subscriptions",
      fields: [
        { name: "stripeSubscriptionId", type: "string" },
        { name: "stripeCustomerId", type: "string" },
        { name: "status", type: "string" },
        { name: "priceId", type: "string" },
        { name: "cancelAtPeriodEnd", type: "boolean" },
        { name: "orgId", type: "string", optional: true },
        { name: "userId", type: "string", optional: true },
      ],
      indexes: [
        { name: "by_stripe_sub_id", fields: ["stripeSubscriptionId"] },
        { name: "by_customer", fields: ["stripeCustomerId"] },
        { name: "by_org_id", fields: ["orgId"] },
        { name: "by_user_id", fields: ["userId"] },
      ],
    },
    {
      name: "invoices",
      fields: [
        { name: "stripeInvoiceId", type: "string" },
        { name: "stripeCustomerId", type: "string" },
        { name: "stripeSubscriptionId", type: "string", optional: true },
        { name: "status", type: "string" },
        { name: "amountDue", type: "number" },
        { name: "amountPaid", type: "number" },
        { name: "created", type: "number" },
      ],
      indexes: [
        { name: "by_stripe_inv_id", fields: ["stripeInvoiceId"] },
        { name: "by_customer", fields: ["stripeCustomerId"] },
        { name: "by_subscription", fields: ["stripeSubscriptionId"] },
      ],
    },
  ],
  derived: [
    // ── groupBy ──
    {
      name: "paymentsByCustomer",
      operator: "groupBy",
      source: "payments",
      config: { field: "stripeCustomerId" },
    },
    {
      name: "subsByCustomer",
      operator: "groupBy",
      source: "subscriptions",
      config: { field: "stripeCustomerId" },
    },
    {
      name: "invoicesByCustomer",
      operator: "groupBy",
      source: "invoices",
      config: { field: "stripeCustomerId" },
    },
    {
      name: "subsByOrg",
      operator: "groupBy",
      source: "subscriptions",
      config: { field: "orgId" },
    },
    {
      name: "paymentsByUser",
      operator: "groupBy",
      source: "payments",
      config: { field: "userId" },
    },
    // ── filter ──
    {
      name: "successfulPayments",
      operator: "filter",
      source: "payments",
      config: { rules: [{ field: "status", op: "eq", value: "succeeded" }] },
    },
    {
      name: "activeSubs",
      operator: "filter",
      source: "subscriptions",
      config: { rules: [{ field: "status", op: "eq", value: "active" }] },
    },
    {
      name: "cancelingSubs",
      operator: "filter",
      source: "subscriptions",
      config: { rules: [{ field: "cancelAtPeriodEnd", op: "eq", value: true }] },
    },
    // ── chains off filter ──
    {
      name: "activeSubsByPlan",
      operator: "groupBy",
      source: "activeSubs",
      config: { field: "priceId" },
    },
    // ── aggregate ──
    {
      name: "revenueByCustomer",
      operator: "aggregate",
      source: "successfulPayments",
      config: {
        aggregateGroupField: "stripeCustomerId",
        aggregates: [
          { outputField: "totalRevenue", sourceField: "amount", op: "sum" },
          { outputField: "paymentCount", sourceField: "amount", op: "count" },
          { outputField: "avgPayment", sourceField: "amount", op: "avg" },
          { outputField: "lastPayment", sourceField: "created", op: "max" },
        ],
      },
    },
    {
      name: "revenueByCurrency",
      operator: "aggregate",
      source: "successfulPayments",
      config: {
        aggregateGroupField: "currency",
        aggregates: [
          { outputField: "total", sourceField: "amount", op: "sum" },
          { outputField: "count", sourceField: "amount", op: "count" },
        ],
      },
    },
    // ── limit ──
    {
      name: "topPayments",
      operator: "limit",
      source: "paymentsByCustomer",
      config: { limit: 5 },
    },
    // ── join ──
    {
      name: "paymentsWithCustomer",
      operator: "join",
      source: ["successfulPayments", "customers"],
      config: {
        joinType: "left",
        leftField: "stripeCustomerId",
        rightField: "stripeCustomerId",
        rightPrefix: "cust_",
      },
    },
    {
      name: "invoicesWithSub",
      operator: "join",
      source: ["invoices", "subscriptions"],
      config: {
        joinType: "left",
        leftField: "stripeSubscriptionId",
        rightField: "stripeSubscriptionId",
      },
    },
    // ── lookup ──
    {
      name: "subsWithCustomerInfo",
      operator: "lookup",
      source: ["activeSubs", "customers"],
      config: {
        lookupField: "stripeCustomerId",
        lookupTargetField: "stripeCustomerId",
        lookupAs: "customer",
      },
    },
    // ── map ──
    {
      name: "customerDirectory",
      operator: "map",
      source: "customers",
      config: { fields: ["name", "email", "plan"] },
    },
    // ── distinct ──
    {
      name: "uniqueCurrencies",
      operator: "distinct",
      source: "payments",
      config: { field: "currency" },
    },
    // ── window ──
    {
      name: "paymentRanks",
      operator: "window",
      source: "successfulPayments",
      config: {
        windowFn: "rank",
        partitionField: "stripeCustomerId",
        orderField: "amount",
        windowOutputField: "amountRank",
      },
    },
    // ── concat ──
    {
      name: "billingTimeline",
      operator: "concat",
      source: ["successfulPayments", "invoicesByCustomer"],
      config: {},
    },
  ],
};
