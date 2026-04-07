import { createRoute, Link } from "@tanstack/react-router";
import { rootRoute } from "./__root";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SchemaDef, DerivedTableDef, FieldDef } from "@convex-dev/derived-tables";

const SITE_URL = (import.meta.env.VITE_CONVEX_SITE_URL as string | undefined) ?? "";

// ---- styles ----
const s = {
  panel: { background: "#141414", border: "1px solid #2a2a2a", borderRadius: "8px", padding: "1.5rem", marginBottom: "1rem" } as const,
  tag: (color: string) => ({ display: "inline-block", padding: "0.15rem 0.5rem", background: `${color}20`, border: `1px solid ${color}40`, borderRadius: "3px", fontSize: "0.7rem", color, marginRight: "0.4rem" }) as const,
  th: { textAlign: "left" as const, padding: "0.5rem 1rem", borderBottom: "1px solid #2a2a2a", color: "#888", fontSize: "0.75rem", fontWeight: "normal" as const },
  td: { padding: "0.5rem 1rem", borderBottom: "1px solid #1a1a1a", fontSize: "0.8rem", maxWidth: "200px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const },
  dagNode: (selected: boolean) => ({
    padding: "0.6rem 1rem",
    background: selected ? "#1a2a1a" : "#1a1a1a",
    border: `1px solid ${selected ? "#2a5a3a" : "#2a2a2a"}`,
    borderRadius: "6px",
    cursor: "pointer",
    marginBottom: "0.5rem",
    transition: "all 0.15s",
  }) as const,
};

function DAGView({ schema, selected, onSelect }: { schema: SchemaDef; selected: string | null; onSelect: (name: string) => void }) {
  const levels = buildLevels(schema);
  return (
    <div style={{ display: "flex", gap: "2rem", overflowX: "auto", paddingBottom: "0.5rem" }}>
      {levels.map((level, li) => (
        <div key={li} style={{ display: "flex", flexDirection: "column", gap: "0.5rem", minWidth: "160px" }}>
          <div style={{ fontSize: "0.65rem", color: "#555", marginBottom: "0.25rem" }}>{li === 0 ? "Sources" : `Level ${li}`}</div>
          {level.map((name) => {
            const isSource = schema.sources.some((src) => src.name === name);
            const dt = schema.derived.find((d) => d.name === name);
            return (
              <div key={name} style={s.dagNode(selected === name)} onClick={() => onSelect(name)}>
                <div style={{ fontWeight: "bold", fontSize: "0.85rem", color: selected === name ? "#7fdb9a" : "#e0e0e0" }}>{name}</div>
                <div style={{ display: "flex", gap: "0.25rem", marginTop: "0.25rem" }}>
                  {isSource && <span style={s.tag("#7fdb9a")}>source</span>}
                  {dt && <span style={s.tag("#9ab4db")}>{dt.operator}</span>}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function buildLevels(schema: SchemaDef): string[][] {
  const allNames = new Set([...schema.sources.map((src) => src.name), ...schema.derived.map((d) => d.name)]);
  const deps = new Map<string, string[]>();
  for (const n of allNames) deps.set(n, []);
  for (const d of schema.derived) {
    const srcs = Array.isArray(d.source) ? d.source : [d.source];
    deps.set(d.name, srcs);
  }
  const levels: string[][] = [];
  const placed = new Set<string>();
  let remaining = new Set(allNames);
  while (remaining.size > 0) {
    const level: string[] = [];
    for (const n of remaining) { if ((deps.get(n) ?? []).every((d) => placed.has(d))) level.push(n); }
    if (level.length === 0) { level.push(...remaining); remaining = new Set(); }
    else { for (const n of level) { placed.add(n); remaining.delete(n); } }
    levels.push(level.sort());
  }
  return levels;
}

function TableDetail({ schema, tableName }: { schema: SchemaDef; tableName: string }) {
  const source = schema.sources.find((src) => src.name === tableName);
  const dt = schema.derived.find((d) => d.name === tableName);
  if (!source && !dt) return <p style={{ color: "#555" }}>Table not found.</p>;
  const fields: FieldDef[] = source ? source.fields : resolveFieldsFromSchema(schema, dt!);
  const isDerived = !!dt;

  return (
    <div style={s.panel}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
        <div>
          <h3 style={{ fontSize: "1rem", color: "#e0e0e0", marginBottom: "0.25rem" }}>{tableName}</h3>
          <div style={{ display: "flex", gap: "0.3rem" }}>
            {source && <span style={s.tag("#7fdb9a")}>source</span>}
            {dt && <span style={s.tag("#9ab4db")}>{dt.operator}</span>}
            {dt && <span style={s.tag("#db9a7f")}>from {Array.isArray(dt.source) ? dt.source.join(", ") : dt.source}</span>}
          </div>
        </div>
        <span style={{ color: "#555", fontSize: "0.75rem" }}>{isDerived ? `dt_${tableName}` : tableName}</span>
      </div>
      <h4 style={{ fontSize: "0.8rem", color: "#888", marginBottom: "0.5rem" }}>Schema</h4>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr><th style={s.th}>Field</th><th style={s.th}>Type</th></tr></thead>
        <tbody>
          {isDerived && (<><tr><td style={s.td}><code style={{ color: "#666" }}>groupKey</code></td><td style={s.td}><span style={s.tag("#777")}>string | null</span></td></tr><tr><td style={s.td}><code style={{ color: "#666" }}>rowKey</code></td><td style={s.td}><span style={s.tag("#777")}>string</span></td></tr></>)}
          {fields.map((f) => (<tr key={f.name}><td style={s.td}><code>{f.name}</code></td><td style={s.td}><span style={s.tag("#9ab4db")}>{f.type}</span></td></tr>))}
          {fields.length === 0 && <tr><td colSpan={2} style={{ ...s.td, color: "#555" }}>Fields determined at runtime</td></tr>}
        </tbody>
      </table>
      {dt && (<><h4 style={{ fontSize: "0.8rem", color: "#888", marginTop: "1rem", marginBottom: "0.5rem" }}>Operator Config</h4><pre style={{ background: "#0d0d0d", border: "1px solid #2a2a2a", borderRadius: "4px", padding: "0.75rem", fontSize: "0.75rem", color: "#b0d0b0" }}>{JSON.stringify(dt.config, null, 2)}</pre></>)}
    </div>
  );
}

function resolveFieldsFromSchema(schema: SchemaDef, dt: DerivedTableDef): FieldDef[] {
  const sourceName = Array.isArray(dt.source) ? dt.source[0] : dt.source;
  const parentSource = schema.sources.find((src) => src.name === sourceName);
  const parentDerived = schema.derived.find((d) => d.name === sourceName);
  const parentFields = parentSource ? parentSource.fields : parentDerived ? resolveFieldsFromSchema(schema, parentDerived) : [];
  if (dt.operator === "map" && dt.config.fields) return parentFields.filter((f) => dt.config.fields!.includes(f.name));
  if (dt.operator === "flatMap") return [];
  return parentFields;
}

function Studio() {
  const { data: remoteSchema, isLoading, error } = useQuery<SchemaDef | null>({
    queryKey: ["schema", SITE_URL],
    queryFn: async () => {
      const res = await fetch(`${SITE_URL}/schema`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    },
    enabled: SITE_URL.length > 5,
    refetchInterval: 5_000,
    retry: 3,
  });

  const [selected, setSelected] = useState<string | null>(null);

  if (!SITE_URL) {
    return (
      <div style={s.panel}>
        <h2 style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>No site URL configured</h2>
        <p style={{ color: "#666", fontSize: "0.85rem" }}>
          Set <code>VITE_CONVEX_SITE_URL</code> in your <code>.env.local</code> and restart.
          This is set automatically when you run <code>bunx convex dev</code>.
        </p>
      </div>
    );
  }

  if (isLoading) return <p style={{ color: "#555" }}>Fetching schema from {SITE_URL}/schema...</p>;

  if (error) {
    return (
      <div style={s.panel}>
        <h2 style={{ fontSize: "1.1rem", color: "#db7f7f", marginBottom: "0.5rem" }}>Failed to fetch schema</h2>
        <p style={{ color: "#666", fontSize: "0.85rem" }}>{(error as Error).message}</p>
        <p style={{ color: "#555", fontSize: "0.8rem", marginTop: "0.5rem" }}>
          Make sure <code>convex/http.ts</code> is deployed. Run <code>bunx convex dev</code>.
        </p>
      </div>
    );
  }

  if (!remoteSchema || ((remoteSchema.sources?.length ?? 0) === 0 && (remoteSchema.derived?.length ?? 0) === 0)) {
    return (
      <div style={s.panel}>
        <h2 style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>No tables found</h2>
        <p style={{ color: "#666", fontSize: "0.85rem", marginBottom: "1rem" }}>
          The deployed schema has no source or derived tables.
          Go to the <strong>Schema Builder</strong> to define tables, copy the schema, and redeploy.
        </p>
        <Link to="/" style={{ color: "#7fdb9a", textDecoration: "none", fontSize: "0.85rem" }}>Go to Schema Builder</Link>
      </div>
    );
  }

  const schema: SchemaDef = remoteSchema;

  return (
    <div>
      <h1 style={{ fontSize: "1.3rem", marginBottom: "0.5rem" }}>Studio</h1>
      <p style={{ color: "#666", fontSize: "0.8rem", marginBottom: "0.5rem" }}>
        Live schema from <code>{SITE_URL}/schema</code> — auto-refreshing every 5s.
      </p>
      <p style={{ color: "#7fdb9a", fontSize: "0.75rem", marginBottom: "1.5rem" }}>
        {schema.sources.length} source tables, {schema.derived.length} derived tables
      </p>

      <DAGView schema={schema} selected={selected} onSelect={setSelected} />

      {selected && <TableDetail schema={schema} tableName={selected} />}
      {!selected && <p style={{ color: "#555", fontSize: "0.85rem", marginTop: "1rem" }}>Click a table to inspect it.</p>}
    </div>
  );
}

export const studioRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/studio",
  component: Studio,
});
