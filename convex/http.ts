import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { DERIVED_TABLES_CONFIG } from "./schema";

const http = httpRouter();

http.route({
  path: "/schema",
  method: "GET",
  handler: httpAction(async () => {
    const body = JSON.stringify(DERIVED_TABLES_CONFIG, null, 2);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Cache-Control": "no-cache",
      },
    });
  }),
});

http.route({
  path: "/schema",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }),
});

export default http;
