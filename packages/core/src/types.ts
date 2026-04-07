export type FieldType = "string" | "number" | "boolean" | "id";

export type FieldDef = {
  name: string;
  type: FieldType;
  optional?: boolean;
};

export type FilterOp =
  | "eq" | "neq" | "gt" | "gte" | "lt" | "lte"
  | "in" | "exists" | "notExists";

export type FilterRule = {
  field: string;
  op: FilterOp;
  value?: string | number | boolean | null;
};

export type OperatorType =
  // Transform
  | "map"           // transform each row's fields
  | "flatMap"       // expand each row into 0..N rows
  | "filter"        // keep rows matching a predicate
  // Partition
  | "groupBy"       // partition rows by a field value
  | "distinct"      // deduplicate rows by a field (keep first)
  // Combine
  | "concat"        // union rows from multiple tables
  | "join"          // match rows across two tables (inner/left/right/full/cross/semi/anti)
  // Shape
  | "limit"         // keep top N rows per group
  | "sort"          // order rows by a field (asc/desc)
  | "pivot"         // transpose rows↔columns by a key+value field pair
  // Aggregate
  | "aggregate"     // compute sum/count/avg/min/max per group
  // Utility
  | "lookup"        // enrich rows by looking up a single related doc from another table
  | "window"        // rank/row_number/running total within a partition
  ;

export type JoinType = "inner" | "left" | "right" | "full" | "cross" | "semi" | "anti";

export type AggregateOp = "count" | "sum" | "avg" | "min" | "max" | "first" | "last" | "collect";

export type WindowFn = "row_number" | "rank" | "dense_rank" | "running_sum" | "running_avg" | "lag" | "lead";

export type SortDir = "asc" | "desc";

export type OperatorConfig = {
  // groupBy / distinct / sort / pivot / aggregate / window: which field
  field?: string;

  // map: select these fields
  fields?: string[];

  // flatMap: expand this array field
  arrayField?: string;

  // filter: declarative rules
  rules?: FilterRule[];

  // limit: max rows per group
  limit?: number;

  // sort: direction
  sortDir?: SortDir;

  // join: type + matching fields
  joinType?: JoinType;
  leftField?: string;
  rightField?: string;
  leftPrefix?: string;
  rightPrefix?: string;

  // lookup: enrich from another table (single match)
  lookupField?: string;       // field in source row to match on
  lookupTargetField?: string; // field in target table to match against
  lookupAs?: string;          // nest the result under this key (default: "lookup")

  // aggregate: operations per output field
  aggregates?: Array<{
    outputField: string;
    sourceField: string;
    op: AggregateOp;
  }>;
  aggregateGroupField?: string; // field to group by for aggregation

  // pivot: transpose rows into columns
  pivotKeyField?: string;   // field whose values become column names
  pivotValueField?: string; // field whose values fill those columns

  // window: function + partition + order
  windowFn?: WindowFn;
  partitionField?: string;
  orderField?: string;
  windowOutputField?: string; // where to put the computed value (default: "_window")
};

export type IndexDef = {
  name: string;
  fields: string[]; // compound index: ["field1", "field2"]
};

export type SourceTableDef = {
  name: string;
  fields: FieldDef[];
  indexes?: IndexDef[];
};

export type DerivedTableDef = {
  name: string;
  operator: OperatorType;
  source: string | string[];
  config: OperatorConfig;
  indexes?: IndexDef[]; // additional indexes beyond the default by_group/by_source
};

export type SchemaDef = {
  sources: SourceTableDef[];
  derived: DerivedTableDef[];
};

export type Change = {
  rowKey: string;
  groupKey: string | null;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
};
