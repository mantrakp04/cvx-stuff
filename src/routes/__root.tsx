import { createRootRoute, Link, Outlet } from "@tanstack/react-router";

export const rootRoute = createRootRoute({
  component: () => (
    <div style={{
      fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, monospace",
      background: "#08090a",
      color: "#c8cdd4",
      minHeight: "100vh",
      display: "flex",
      flexDirection: "column",
    }}>
      <nav style={{
        display: "flex",
        gap: "1px",
        alignItems: "stretch",
        borderBottom: "1px solid #1e2228",
        height: "40px",
        flexShrink: 0,
      }}>
        <span style={{
          display: "flex", alignItems: "center", padding: "0 16px",
          fontWeight: 700, color: "#34d399", fontSize: "11px", letterSpacing: "0.04em",
          borderRight: "1px solid #1e2228",
        }}>
          derived-tables
        </span>
        <Link
          to="/"
          style={{
            display: "flex", alignItems: "center", padding: "0 16px",
            color: "#5a6270", textDecoration: "none", fontSize: "10px",
            letterSpacing: "0.05em", textTransform: "uppercase", fontWeight: 600,
            borderRight: "1px solid #1e2228", transition: "color 0.1s",
          }}
          activeProps={{ style: { color: "#c8cdd4", background: "#101214" } }}
        >
          Builder
        </Link>
        <Link
          to="/studio"
          style={{
            display: "flex", alignItems: "center", padding: "0 16px",
            color: "#5a6270", textDecoration: "none", fontSize: "10px",
            letterSpacing: "0.05em", textTransform: "uppercase", fontWeight: 600,
            borderRight: "1px solid #1e2228", transition: "color 0.1s",
          }}
          activeProps={{ style: { color: "#c8cdd4", background: "#101214" } }}
        >
          Studio
        </Link>
      </nav>
      <main style={{ flex: 1, overflow: "hidden" }}>
        <Outlet />
      </main>
    </div>
  ),
});
