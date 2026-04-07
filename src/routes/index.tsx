import { createRoute } from "@tanstack/react-router";
import { rootRoute } from "./__root";
import { useState, useCallback, useEffect, useMemo, type CSSProperties } from "react";
import { useQuery as useRQ } from "@tanstack/react-query";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  type Node,
  type Edge,
  Handle,
  Position,
  useNodesState,
  useEdgesState,
  MarkerType,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "../xyflow-dark.css";
import type {
  SchemaDef, SourceTableDef, DerivedTableDef,
  FieldDef, FieldType, OperatorType, FilterRule, IndexDef,
} from "@convex-dev/derived-tables";
import {
  generateSchemaCode, STRIPE_EXAMPLE,
} from "@convex-dev/derived-tables";

// =====================================================================
//  DESIGN TOKENS
// =====================================================================
const C = {
  bg:       "#08090a",
  surface:  "#101214",
  border:   "#1e2228",
  border2:  "#2a3038",
  text:     "#c8cdd4",
  textDim:  "#5a6270",
  textMute: "#363d48",
  green:    "#34d399",
  blue:     "#60a5fa",
  amber:    "#fbbf24",
  rose:     "#fb7185",
  purple:   "#a78bfa",
  pink:     "#f472b6",
  cyan:     "#22d3ee",
  teal:     "#2dd4bf",
} as const;

const OP_COLOR: Record<string, string> = {
  source:  C.green,
  groupBy: C.blue,
  filter:  C.amber,
  map:     C.purple,
  flatMap: C.pink,
  limit:   C.rose,
  concat:    C.cyan,
  join:      C.teal,
  distinct:  "#a3e635",
  sort:      "#94a3b8",
  aggregate: "#f97316",
  lookup:    "#06b6d4",
  pivot:     "#ec4899",
  window:    "#8b5cf6",
};

const css = {
  mono: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, monospace",
};

// =====================================================================
//  SUGIYAMA-STYLE DAG LAYOUT
// =====================================================================
function layoutDag(
  schema: SchemaDef,
  deployedNames?: Set<string>,
): { nodes: Node[]; edges: Edge[] } {
  if (schema.sources.length === 0 && schema.derived.length === 0) {
    return { nodes: [], edges: [] };
  }

  // 1. Build adjacency
  const allNames = [
    ...schema.sources.map((s) => s.name),
    ...schema.derived.map((d) => d.name),
  ];
  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  for (const n of allNames) { children.set(n, []); parents.set(n, []); }
  for (const d of schema.derived) {
    const srcs = Array.isArray(d.source) ? d.source : [d.source];
    parents.set(d.name, srcs);
    for (const s of srcs) children.get(s)?.push(d.name);
  }

  // 2. Topological levels via BFS
  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const n of allNames) {
    if ((parents.get(n) ?? []).length === 0) { level.set(n, 0); queue.push(n); }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const cl = level.get(cur)!;
    for (const ch of children.get(cur) ?? []) {
      const best = Math.max(level.get(ch) ?? 0, cl + 1);
      level.set(ch, best);
      if (!queue.includes(ch)) queue.push(ch);
    }
  }
  // Ensure everything got a level
  for (const n of allNames) if (!level.has(n)) level.set(n, 0);

  // 3. Group by level
  const maxLevel = Math.max(...[...level.values()], 0);
  const layers: string[][] = Array.from({ length: maxLevel + 1 }, () => []);
  for (const n of allNames) layers[level.get(n)!].push(n);

  // 4. Barycenter ordering to minimize crossings (2 sweeps)
  const pos = new Map<string, number>(); // y-slot within level
  // Initial: sort alphabetically
  for (const layer of layers) {
    layer.sort();
    layer.forEach((n, i) => pos.set(n, i));
  }
  // Forward sweep
  for (let l = 1; l <= maxLevel; l++) {
    layers[l].sort((a, b) => {
      const ap = parents.get(a) ?? [];
      const bp = parents.get(b) ?? [];
      const aAvg = ap.length > 0 ? ap.reduce((s, p) => s + (pos.get(p) ?? 0), 0) / ap.length : 0;
      const bAvg = bp.length > 0 ? bp.reduce((s, p) => s + (pos.get(p) ?? 0), 0) / bp.length : 0;
      return aAvg - bAvg;
    });
    layers[l].forEach((n, i) => pos.set(n, i));
  }
  // Backward sweep
  for (let l = maxLevel - 1; l >= 0; l--) {
    layers[l].sort((a, b) => {
      const ac = children.get(a) ?? [];
      const bc = children.get(b) ?? [];
      const aAvg = ac.length > 0 ? ac.reduce((s, c) => s + (pos.get(c) ?? 0), 0) / ac.length : pos.get(a) ?? 0;
      const bAvg = bc.length > 0 ? bc.reduce((s, c) => s + (pos.get(c) ?? 0), 0) / bc.length : pos.get(b) ?? 0;
      return aAvg - bAvg;
    });
    layers[l].forEach((n, i) => pos.set(n, i));
  }

  // 5. Assign coordinates — use a grid within each level if too tall
  const NODE_W = 200;
  const COL_GAP = 60;
  const ROW_H = 64;
  const MAX_PER_COL = 7;

  const nodePos = new Map<string, { x: number; y: number }>();
  let xOffset = 0;

  for (let l = 0; l <= maxLevel; l++) {
    const layer = layers[l];
    const subCols = Math.ceil(layer.length / MAX_PER_COL);
    const subColWidth = NODE_W + COL_GAP;

    for (let si = 0; si < subCols; si++) {
      const chunk = layer.slice(si * MAX_PER_COL, (si + 1) * MAX_PER_COL);
      const totalH = (chunk.length - 1) * ROW_H;
      const startY = -totalH / 2;
      chunk.forEach((n, i) => {
        nodePos.set(n, { x: xOffset + si * subColWidth, y: startY + i * ROW_H });
      });
    }

    xOffset += subCols * subColWidth + COL_GAP;
  }

  // 6. Build nodes + edges
  const nodes: Node[] = [];
  const edges: Edge[] = [];

  for (const n of allNames) {
    const src = schema.sources.find((s) => s.name === n);
    const dt = schema.derived.find((d) => d.name === n);
    const isNew = deployedNames ? !deployedNames.has(n) : false;
    const p = nodePos.get(n)!;
    nodes.push({
      id: n,
      type: src ? "sourceNode" : "derivedNode",
      position: p,
      data: src
        ? { label: n, fields: src.fields, indexes: src.indexes, isNew }
        : { label: n, operator: dt!.operator, config: dt!.config, isNew },
    });
    if (dt) {
      const srcs = Array.isArray(dt.source) ? dt.source : [dt.source];
      for (const s of srcs) {
        edges.push({
          id: `${s}→${n}`,
          source: s,
          target: n,
          type: "smoothstep",
          animated: false,
          markerEnd: { type: MarkerType.ArrowClosed, width: 10, height: 10, color: `${OP_COLOR[dt.operator] ?? C.textDim}88` },
          style: { stroke: OP_COLOR[dt.operator] ?? C.textDim, strokeWidth: 1, opacity: 0.35 },
        });
      }
    }
  }

  return { nodes, edges };
}

// =====================================================================
//  CUSTOM NODES — compact, scannable at any zoom
// =====================================================================
const nodeShell: CSSProperties = {
  fontFamily: css.mono,
  fontSize: "10px",
  borderRadius: "4px",
  padding: "6px 10px",
  width: "180px",
};

function SourceNode({ data }: { data: { label: string; fields: FieldDef[]; indexes?: IndexDef[]; isNew?: boolean } }) {
  const accent = C.green;
  const fieldCount = data.fields.length;
  const idxCount = data.indexes?.length ?? 0;
  return (
    <div style={{
      ...nodeShell,
      background: `${accent}0a`,
      border: `1px solid ${data.isNew ? C.amber + "50" : accent + "25"}`,
    }}>
      <Handle type="source" position={Position.Right} style={{ background: accent, width: 6, height: 6, border: `2px solid ${C.bg}` }} />
      <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
        <span style={{ fontWeight: 700, color: accent, fontSize: "11px" }}>{data.label}</span>
        {data.isNew && <StatusBadge />}
      </div>
      <div style={{ color: C.textDim, fontSize: "9px", marginTop: "2px" }}>
        {fieldCount} fields{idxCount > 0 ? ` · ${idxCount} idx` : ""}
      </div>
    </div>
  );
}

function DerivedNode({ data }: { data: { label: string; operator: OperatorType; config: Record<string, unknown>; isNew?: boolean } }) {
  const accent = OP_COLOR[data.operator] ?? C.textDim;
  // Show only the most important config value, not the whole thing
  const summary = summarizeConfig(data.operator, data.config);

  return (
    <div style={{
      ...nodeShell,
      background: `${accent}08`,
      border: `1px solid ${data.isNew ? C.amber + "50" : accent + "20"}`,
    }}>
      <Handle type="target" position={Position.Left} style={{ background: accent, width: 6, height: 6, border: `2px solid ${C.bg}` }} />
      <Handle type="source" position={Position.Right} style={{ background: accent, width: 6, height: 6, border: `2px solid ${C.bg}` }} />
      <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
        <span style={{
          fontSize: "7px", padding: "1px 4px", borderRadius: "2px", fontWeight: 700,
          background: `${accent}20`, color: accent, letterSpacing: "0.05em", textTransform: "uppercase",
          flexShrink: 0,
        }}>{data.operator}</span>
        <span style={{ fontWeight: 600, color: C.text, fontSize: "10px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{data.label}</span>
        {data.isNew && <StatusBadge />}
      </div>
      {summary && (
        <div style={{ fontSize: "8px", color: C.textDim, marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{summary}</div>
      )}
    </div>
  );
}

/** One-line summary of the config — just the key detail, not everything. */
function summarizeConfig(op: string, config: Record<string, unknown>): string {
  switch (op) {
    case "groupBy":
    case "distinct":
    case "sort":
      return config.field ? `by ${config.field}` : "";
    case "filter":
      if (Array.isArray(config.rules) && config.rules.length > 0) {
        const r = config.rules[0] as Record<string, unknown>;
        return `${r.field} ${r.op} ${r.value ?? ""}${config.rules.length > 1 ? ` +${config.rules.length - 1}` : ""}`;
      }
      return "";
    case "map":
      return Array.isArray(config.fields) ? `${config.fields.length} fields` : "";
    case "flatMap":
      return config.arrayField ? `expand ${config.arrayField}` : "";
    case "limit":
      return config.limit ? `top ${config.limit}` : "";
    case "join":
      return `${config.joinType ?? "inner"} on ${config.leftField ?? "?"}`;
    case "lookup":
      return `via ${config.lookupField ?? "?"}`;
    case "aggregate":
      return Array.isArray(config.aggregates) ? `${config.aggregates.length} metrics` : "";
    case "window":
      return `${config.windowFn ?? "?"} by ${config.orderField ?? "?"}`;
    case "concat":
      return "";
    default:
      return "";
  }
}

function StatusBadge() {
  return (
    <span style={{
      fontSize: "7px", padding: "0px 4px", borderRadius: "2px",
      background: `${C.amber}20`, color: C.amber, border: `1px solid ${C.amber}30`,
      fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", lineHeight: "14px",
    }}>new</span>
  );
}

const nodeTypes = { sourceNode: SourceNode, derivedNode: DerivedNode };

// =====================================================================
//  COLLAPSIBLE SECTION
// =====================================================================
function Section({ title, color, defaultOpen = false, badge, children }: {
  title: string; color: string; defaultOpen?: boolean; badge?: string; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{
      borderBottom: `1px solid ${C.border}`,
    }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "8px 12px", background: "transparent", border: "none",
          cursor: "pointer", fontFamily: css.mono, fontSize: "10px", color: C.textDim,
        }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <span style={{ color: open ? color : C.textDim, transition: "color 0.15s", fontSize: "8px" }}>{open ? "▼" : "▶"}</span>
          <span style={{ color: open ? color : C.textDim, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", transition: "color 0.15s" }}>
            {title}
          </span>
        </span>
        {badge && (
          <span style={{ fontSize: "9px", padding: "0 5px", borderRadius: "3px", background: `${color}15`, color, border: `1px solid ${color}25` }}>{badge}</span>
        )}
      </button>
      {open && (
        <div style={{ padding: "0 12px 10px" }}>
          {children}
        </div>
      )}
    </div>
  );
}

// =====================================================================
//  FORM PRIMITIVES
// =====================================================================
const formInput: CSSProperties = {
  width: "100%", padding: "5px 8px", background: C.bg, border: `1px solid ${C.border}`,
  borderRadius: "3px", color: C.text, fontFamily: css.mono, fontSize: "11px",
  outline: "none",
};
const formSelect: CSSProperties = { ...formInput, appearance: "none" as CSSProperties["appearance"] };
const formLabel: CSSProperties = { display: "block", color: C.textDim, fontSize: "9px", marginTop: "6px", marginBottom: "2px", letterSpacing: "0.05em", textTransform: "uppercase" };

function Btn({ color, children, onClick, full }: { color: string; children: React.ReactNode; onClick: () => void; full?: boolean }) {
  return (
    <button onClick={onClick} style={{
      padding: "4px 10px", border: `1px solid ${color}30`, background: `${color}10`,
      color, borderRadius: "3px", cursor: "pointer", fontFamily: css.mono, fontSize: "10px",
      fontWeight: 600, letterSpacing: "0.03em", width: full ? "100%" : undefined, marginTop: "6px",
      transition: "all 0.1s",
    }}>
      {children}
    </button>
  );
}

// =====================================================================
//  SIDEBAR FORMS
// =====================================================================
function AddSourceForm({ allNames, onAdd }: { allNames: string[]; onAdd: (t: SourceTableDef) => void }) {
  const [name, setName] = useState("");
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [fn, setFn] = useState("");
  const [ft, setFt] = useState<FieldType>("string");
  const [indexes, setIndexes] = useState<Array<{ name: string; fields: string[] }>>([]);
  const [idxName, setIdxName] = useState("");
  const [idxFields, setIdxFields] = useState("");

  return (
    <>
      <label style={formLabel}>name</label>
      <input style={formInput} value={name} onChange={(e) => setName(e.target.value)} placeholder="orders" />
      <label style={formLabel}>fields</label>
      <div style={{ display: "flex", gap: "3px" }}>
        <input style={{ ...formInput, flex: 1 }} value={fn} onChange={(e) => setFn(e.target.value)} placeholder="field name" />
        <select style={{ ...formSelect, width: "70px", flex: "none" }} value={ft} onChange={(e) => setFt(e.target.value as FieldType)}>
          <option value="string">str</option><option value="number">num</option><option value="boolean">bool</option>
        </select>
        <Btn color={C.green} onClick={() => { if (fn) { setFields([...fields, { name: fn, type: ft }]); setFn(""); } }}>+</Btn>
      </div>
      {fields.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "2px", marginTop: "4px" }}>
          {fields.map((f, i) => (
            <span key={i} style={{
              fontSize: "9px", padding: "1px 5px", borderRadius: "2px",
              background: `${C.green}10`, color: `${C.green}99`, border: `1px solid ${C.green}20`,
              cursor: "pointer",
            }} onClick={() => setFields(fields.filter((_, j) => j !== i))}>
              {f.name}:{f.type} ×
            </span>
          ))}
        </div>
      )}
      <label style={formLabel}>indexes</label>
      <div style={{ display: "flex", gap: "3px" }}>
        <input style={{ ...formInput, flex: 1 }} value={idxName} onChange={(e) => setIdxName(e.target.value)} placeholder="by_email" />
        <input style={{ ...formInput, flex: 1 }} value={idxFields} onChange={(e) => setIdxFields(e.target.value)} placeholder="email, name" />
        <Btn color={C.blue} onClick={() => {
          if (idxName && idxFields) {
            setIndexes([...indexes, { name: idxName, fields: idxFields.split(",").map((s) => s.trim()).filter(Boolean) }]);
            setIdxName(""); setIdxFields("");
          }
        }}>+</Btn>
      </div>
      {indexes.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "2px", marginTop: "4px" }}>
          {indexes.map((idx, i) => (
            <span key={i} style={{
              fontSize: "9px", padding: "1px 5px", borderRadius: "2px",
              background: `${C.blue}10`, color: `${C.blue}99`, border: `1px solid ${C.blue}20`,
              cursor: "pointer",
            }} onClick={() => setIndexes(indexes.filter((_, j) => j !== i))}>
              {idx.name}[{idx.fields.join(",")}] ×
            </span>
          ))}
        </div>
      )}
      <Btn color={C.green} full onClick={() => {
        if (name && fields.length > 0 && !allNames.includes(name)) {
          onAdd({ name, fields, indexes: indexes.length > 0 ? indexes : undefined });
          setName(""); setFields([]); setIndexes([]);
        }
      }}>add source table</Btn>
    </>
  );
}

function AddDerivedForm({ allNames, onAdd }: { allNames: string[]; onAdd: (d: DerivedTableDef) => void }) {
  const [name, setName] = useState("");
  const [op, setOp] = useState<OperatorType>("groupBy");
  const [source, setSource] = useState("");
  const [field, setField] = useState("");
  const [selFields, setSelFields] = useState("");
  const [arrayField, setArrayField] = useState("");
  const [limitN, setLimitN] = useState(10);
  const [rules, setRules] = useState<FilterRule[]>([]);
  const [rf, setRf] = useState(""); const [ro, setRo] = useState<FilterRule["op"]>("gte"); const [rv, setRv] = useState("");
  // join state
  const [rightSource, setRightSource] = useState("");
  const [leftField, setLeftField] = useState("");
  const [rightField, setRightField] = useState("");
  const [joinType, setJoinType] = useState<"inner" | "left">("inner");
  const [leftPrefix, setLeftPrefix] = useState("");
  const [rightPrefix, setRightPrefix] = useState("");

  const needsRightSource = op === "join" || op === "concat" || op === "lookup";

  const submit = () => {
    if (!name || !source || allNames.includes(name)) return;
    if (needsRightSource && !rightSource) return;
    const config: DerivedTableDef["config"] = {};
    if (op === "groupBy" || op === "distinct") config.field = field;
    if (op === "map") config.fields = selFields.split(",").map((s) => s.trim()).filter(Boolean);
    if (op === "filter") config.rules = rules;
    if (op === "flatMap") config.arrayField = arrayField;
    if (op === "limit") config.limit = limitN;
    if (op === "sort") { config.field = field; config.sortDir = "asc"; }
    if (op === "aggregate") { config.aggregateGroupField = field; config.aggregates = []; }
    if (op === "lookup") { config.lookupField = leftField; config.lookupTargetField = rightField; }
    if (op === "pivot") { config.pivotKeyField = leftField; config.pivotValueField = rightField; config.field = field; }
    if (op === "window") { config.partitionField = field; config.orderField = leftField; config.windowFn = "row_number"; }
    if (op === "join") {
      config.joinType = joinType;
      config.leftField = leftField;
      config.rightField = rightField;
      if (leftPrefix) config.leftPrefix = leftPrefix;
      if (rightPrefix) config.rightPrefix = rightPrefix;
    }
    const src = needsRightSource ? [source, rightSource] : source;
    onAdd({ name, operator: op, source: src, config });
    setName(""); setField(""); setRules([]); setLeftField(""); setRightField(""); setRightSource("");
  };

  return (
    <>
      <label style={formLabel}>name</label>
      <input style={formInput} value={name} onChange={(e) => setName(e.target.value)} placeholder="ordersByCustomer" />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px" }}>
        <div>
          <label style={formLabel}>operator</label>
          <select style={formSelect} value={op} onChange={(e) => setOp(e.target.value as OperatorType)}>
            {(["groupBy","filter","map","flatMap","limit","concat","join","distinct","sort","aggregate","lookup","pivot","window"] as const).map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        </div>
        <div>
          <label style={formLabel}>{needsRightSource ? "left source" : "source"}</label>
          <select style={formSelect} value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">...</option>
            {allNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </div>
      {needsRightSource && (
        <div>
          <label style={formLabel}>right source</label>
          <select style={formSelect} value={rightSource} onChange={(e) => setRightSource(e.target.value)}>
            <option value="">...</option>
            {allNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      )}
      {(op === "groupBy" || op === "distinct") && <><label style={formLabel}>{op} field</label><input style={formInput} value={field} onChange={(e) => setField(e.target.value)} /></>}
      {op === "map" && <><label style={formLabel}>fields (comma-sep)</label><input style={formInput} value={selFields} onChange={(e) => setSelFields(e.target.value)} /></>}
      {op === "flatMap" && <><label style={formLabel}>array field</label><input style={formInput} value={arrayField} onChange={(e) => setArrayField(e.target.value)} /></>}
      {op === "limit" && <><label style={formLabel}>limit</label><input style={formInput} type="number" value={limitN} onChange={(e) => setLimitN(parseInt(e.target.value) || 0)} /></>}
      {op === "sort" && <><label style={formLabel}>sort field</label><input style={formInput} value={field} onChange={(e) => setField(e.target.value)} /></>}
      {op === "aggregate" && <><label style={formLabel}>group by field</label><input style={formInput} value={field} onChange={(e) => setField(e.target.value)} placeholder="customerId" /><p style={{ fontSize: "8px", color: C.textDim, marginTop: "2px" }}>Configure aggregates (sum, count, etc.) in the generated config</p></>}
      {op === "lookup" && <><label style={formLabel}>lookup field (in source)</label><input style={formInput} value={leftField} onChange={(e) => setLeftField(e.target.value)} placeholder="customerId" /><label style={formLabel}>target field (in right table)</label><input style={formInput} value={rightField} onChange={(e) => setRightField(e.target.value)} placeholder="name" /></>}
      {op === "pivot" && <><label style={formLabel}>key field (becomes columns)</label><input style={formInput} value={leftField} onChange={(e) => setLeftField(e.target.value)} placeholder="metric" /><label style={formLabel}>value field</label><input style={formInput} value={rightField} onChange={(e) => setRightField(e.target.value)} placeholder="value" /><label style={formLabel}>group by</label><input style={formInput} value={field} onChange={(e) => setField(e.target.value)} placeholder="customerId" /></>}
      {op === "window" && <><label style={formLabel}>partition field</label><input style={formInput} value={field} onChange={(e) => setField(e.target.value)} placeholder="customerId" /><label style={formLabel}>order field</label><input style={formInput} value={leftField} onChange={(e) => setLeftField(e.target.value)} placeholder="createdAt" /></>}
      {op === "join" && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px" }}>
            <div><label style={formLabel}>left field</label><input style={formInput} value={leftField} onChange={(e) => setLeftField(e.target.value)} placeholder="customerId" /></div>
            <div><label style={formLabel}>right field</label><input style={formInput} value={rightField} onChange={(e) => setRightField(e.target.value)} placeholder="name" /></div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px" }}>
            <div>
              <label style={formLabel}>join type</label>
              <select style={formSelect} value={joinType} onChange={(e) => setJoinType(e.target.value as "inner" | "left")}>
                <option value="inner">inner</option>
                <option value="left">left</option>
                <option value="right">right</option>
                <option value="full">full</option>
                <option value="cross">cross</option>
                <option value="semi">semi</option>
                <option value="anti">anti</option>
              </select>
            </div>
            <div><label style={formLabel}>left prefix</label><input style={formInput} value={leftPrefix} onChange={(e) => setLeftPrefix(e.target.value)} placeholder="optional" /></div>
          </div>
          <div><label style={formLabel}>right prefix</label><input style={formInput} value={rightPrefix} onChange={(e) => setRightPrefix(e.target.value)} placeholder="optional" /></div>
        </>
      )}
      {op === "filter" && (
        <>
          <label style={formLabel}>rules</label>
          {rules.map((r, i) => (
            <span key={i} style={{ fontSize: "9px", color: C.amber, cursor: "pointer" }} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
              {r.field} {r.op} {String(r.value)} ×{" "}
            </span>
          ))}
          <div style={{ display: "flex", gap: "2px", marginTop: "2px" }}>
            <input style={{ ...formInput, flex: 1 }} value={rf} onChange={(e) => setRf(e.target.value)} placeholder="field" />
            <select style={{ ...formSelect, width: "55px", flex: "none" }} value={ro} onChange={(e) => setRo(e.target.value as FilterRule["op"])}>
              {(["eq","neq","gt","gte","lt","lte","exists","notExists"] as const).map((o) => <option key={o}>{o}</option>)}
            </select>
            <input style={{ ...formInput, flex: 1 }} value={rv} onChange={(e) => setRv(e.target.value)} placeholder="val" />
            <Btn color={C.amber} onClick={() => { if (rf) { const n = Number(rv); setRules([...rules, { field: rf, op: ro, value: isNaN(n) ? rv : n }]); setRf(""); setRv(""); } }}>+</Btn>
          </div>
        </>
      )}
      <Btn color={C.blue} full onClick={submit}>add derived table</Btn>
    </>
  );
}

// =====================================================================
//  MAIN COMPONENT
// =====================================================================
const DEFAULT_SITE_URL = (import.meta.env.VITE_CONVEX_SITE_URL as string | undefined) ?? "";

function SchemaBuilder() {
  const [sources, setSources] = useState<SourceTableDef[]>([]);
  const [derived, setDerived] = useState<DerivedTableDef[]>([]);
  const [siteUrl, setSiteUrl] = useState(DEFAULT_SITE_URL);
  const [codeOpen, setCodeOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // The /schema endpoint now returns a full SchemaDef (sources + derived with operators/configs)
  const { data: remoteSchema, isLoading, error } = useRQ<SchemaDef | null>({
    queryKey: ["schema", siteUrl],
    queryFn: async () => {
      const res = await fetch(`${siteUrl}/schema`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    },
    enabled: siteUrl.length > 10,
    refetchInterval: 5_000,
    retry: 3,
    staleTime: 3_000,
  });

  // Hydrate BOTH sources and derived from the endpoint
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    if (hydrated || !remoteSchema) return;
    setHydrated(true);
    if (remoteSchema.sources?.length) {
      setSources(remoteSchema.sources.map((s) => ({
        name: s.name,
        fields: s.fields.map((f) => ({ name: f.name, type: (f.type || "string") as FieldType })),
      })));
    }
    if (remoteSchema.derived?.length) {
      setDerived(remoteSchema.derived.map((d) => ({
        name: d.name,
        operator: d.operator,
        source: d.source,
        config: d.config,
      })));
    }
  }, [remoteSchema, hydrated]);

  const schema: SchemaDef = useMemo(() => ({ sources, derived }), [sources, derived]);
  const code = sources.length > 0 ? generateSchemaCode(schema) : "";
  const allNames = useMemo(() => [...sources.map((s) => s.name), ...derived.map((d) => d.name)], [sources, derived]);

  const deployedNames = useMemo(() => {
    if (!remoteSchema) return new Set<string>();
    const names = new Set<string>();
    for (const s of remoteSchema.sources) names.add(s.name);
    for (const d of remoteSchema.derived) names.add(d.name);
    return names;
  }, [remoteSchema]);

  const { nodes: layoutedNodes, edges: layoutedEdges } = useMemo(() => layoutDag(schema, deployedNames), [schema, deployedNames]);
  const [nodes, setNodes, onNodesChange] = useNodesState(layoutedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(layoutedEdges);
  useEffect(() => { setNodes(layoutedNodes); setEdges(layoutedEdges); }, [layoutedNodes, layoutedEdges, setNodes, setEdges]);

  const hasUnsavedChanges = useMemo(() => {
    if (!remoteSchema) return allNames.length > 0;
    const localSet = new Set(allNames);
    if (localSet.size !== deployedNames.size) return true;
    for (const n of localSet) if (!deployedNames.has(n)) return true;
    return false;
  }, [allNames, deployedNames, remoteSchema]);

  const loadExample = useCallback(() => {
    setSources(STRIPE_EXAMPLE.sources);
    setDerived(STRIPE_EXAMPLE.derived);
  }, []);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [code]);

  const removeNode = useCallback((name: string) => {
    setSources((prev) => prev.filter((s) => s.name !== name));
    setDerived((prev) => prev.filter((d) => d.name !== name));
  }, []);

  const connStatus = error ? "error" : isLoading ? "loading" : remoteSchema ? "connected" : "idle";
  const connColor = { error: C.rose, loading: C.amber, connected: C.green, idle: C.textDim }[connStatus];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", height: "calc(100vh - 56px)", overflow: "hidden" }}>
      {/* ─── SIDEBAR ─── */}
      <div style={{
        background: C.surface,
        borderRight: `1px solid ${C.border}`,
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
      }}>
        {/* Connection */}
        <div style={{ padding: "10px 12px", borderBottom: `1px solid ${C.border}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "4px" }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: connColor, flexShrink: 0 }} />
            <span style={{ fontSize: "9px", color: connColor, fontFamily: css.mono, letterSpacing: "0.05em", textTransform: "uppercase", fontWeight: 600 }}>
              {connStatus}
            </span>
          </div>
          <input
            style={{ ...formInput, fontSize: "10px" }}
            value={siteUrl}
            onChange={(e) => { setSiteUrl(e.target.value); setHydrated(false); }}
            placeholder="https://your-site.convex.site"
          />
        </div>

        {/* Quick actions */}
        <div style={{ padding: "8px 12px", borderBottom: `1px solid ${C.border}`, display: "flex", gap: "4px" }}>
          <Btn color={C.amber} onClick={loadExample}>load example</Btn>
          {allNames.length > 0 && <Btn color={C.rose} onClick={() => { setSources([]); setDerived([]); }}>clear</Btn>}
        </div>

        {/* Source form */}
        <Section title="Add Source" color={C.green} defaultOpen={allNames.length === 0}>
          <AddSourceForm allNames={allNames} onAdd={(t) => setSources((p) => [...p, t])} />
        </Section>

        {/* Derived form */}
        <Section title="Add Derived" color={C.blue} defaultOpen={false}>
          <AddDerivedForm allNames={allNames} onAdd={(d) => setDerived((p) => [...p, d])} />
        </Section>

        {/* Table list */}
        {allNames.length > 0 && (
          <Section
            title="Tables"
            color={C.text}
            defaultOpen={true}
            badge={`${allNames.length}`}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
              {sources.map((s) => (
                <TableRow key={s.name} name={s.name} color={C.green} tag="src" isNew={!deployedNames.has(s.name)} onRemove={() => removeNode(s.name)} />
              ))}
              {derived.map((d) => (
                <TableRow key={d.name} name={d.name} color={OP_COLOR[d.operator]} tag={d.operator} isNew={!deployedNames.has(d.name)} onRemove={() => removeNode(d.name)} />
              ))}
            </div>
          </Section>
        )}

        {/* Code output */}
        {code && (
          <Section title="schema.ts" color={C.teal} defaultOpen={false}>
            <div style={{ display: "flex", gap: "4px", marginBottom: "6px" }}>
              <Btn color={C.teal} full onClick={handleCopy}>{copied ? "copied!" : "copy to clipboard"}</Btn>
            </div>
            {!codeOpen ? (
              <Btn color={C.textDim} full onClick={() => setCodeOpen(true)}>show code</Btn>
            ) : (
              <>
                <Btn color={C.textDim} full onClick={() => setCodeOpen(false)}>hide code</Btn>
                <pre style={{
                  background: C.bg, border: `1px solid ${C.border}`, borderRadius: "3px",
                  padding: "8px", fontSize: "9px", color: `${C.teal}bb`, maxHeight: "250px",
                  overflow: "auto", marginTop: "6px", whiteSpace: "pre", lineHeight: 1.5,
                }}>{code}</pre>
              </>
            )}
          </Section>
        )}

        {/* Spacer */}
        <div style={{ flex: 1 }} />

        {/* Status bar */}
        {hasUnsavedChanges && (
          <div style={{
            padding: "6px 12px", borderTop: `1px solid ${C.amber}25`,
            background: `${C.amber}08`, fontSize: "9px", color: C.amber,
            fontFamily: css.mono, display: "flex", alignItems: "center", gap: "6px",
          }}>
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: C.amber, flexShrink: 0 }} />
            unsaved — paste schema.ts & deploy
          </div>
        )}
        {!hasUnsavedChanges && remoteSchema && (
          <div style={{
            padding: "6px 12px", borderTop: `1px solid ${C.green}25`,
            background: `${C.green}08`, fontSize: "9px", color: C.green,
            fontFamily: css.mono, display: "flex", alignItems: "center", gap: "6px",
          }}>
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: C.green, flexShrink: 0 }} />
            deployed & synced
          </div>
        )}
      </div>

      {/* ─── CANVAS ─── */}
      <div style={{ position: "relative" }}>
        {allNames.length === 0 ? (
          <div style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            height: "100%", flexDirection: "column", gap: "16px",
          }}>
            <div style={{ color: C.textMute, fontFamily: css.mono, fontSize: "13px", letterSpacing: "0.02em" }}>
              no tables defined
            </div>
            <Btn color={C.amber} onClick={loadExample}>load stripe example</Btn>
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.3 }}
            proOptions={{ hideAttribution: true }}
            style={{ background: C.bg }}
            minZoom={0.3}
            maxZoom={2}
          >
            <Background color={C.border} gap={24} size={1} />
            <Controls showInteractive={false} />
            <MiniMap
              maskColor={`${C.bg}cc`}
              nodeColor={(n) => {
                if (n.type === "sourceNode") return C.green;
                const d = n.data as { operator?: string };
                return OP_COLOR[d.operator ?? ""] ?? C.textDim;
              }}
            />
          </ReactFlow>
        )}
      </div>
    </div>
  );
}

function TableRow({ name, color, tag, isNew, onRemove }: {
  name: string; color: string; tag: string; isNew: boolean; onRemove: () => void;
}) {
  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "3px 0", fontSize: "10px", fontFamily: css.mono,
    }}>
      <span style={{ display: "flex", alignItems: "center", gap: "5px", minWidth: 0 }}>
        <span style={{ width: 4, height: 4, borderRadius: "50%", background: isNew ? C.amber : color, flexShrink: 0 }} />
        <span style={{
          fontSize: "7px", padding: "0 3px", borderRadius: "2px",
          background: `${color}15`, color: `${color}99`, border: `1px solid ${color}20`,
          flexShrink: 0, letterSpacing: "0.04em",
        }}>{tag}</span>
        <span style={{ color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
      </span>
      <button onClick={onRemove} style={{
        background: "none", border: "none", color: C.textMute,
        cursor: "pointer", fontSize: "10px", padding: "0 2px", flexShrink: 0,
      }}>×</button>
    </div>
  );
}

// =====================================================================
//  ROUTE
// =====================================================================
export const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: SchemaBuilder,
});
