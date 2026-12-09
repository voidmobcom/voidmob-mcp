import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { callApi } from "../client/call-api.js";
import { GeoCountry, GeoRegion, GeoCity, GeoIsp } from "../client/types.js";
import { structuredOk, toolError, wrapToolErrors, type ToolResult } from "../utils/render.js";
import { READ_ONLY } from "../utils/annotations.js";
import { outputObject } from "../utils/output.js";
import { defineTool, type ToolContext } from "./context.js";

interface GeoKind {
  key: "isps" | "cities" | "regions" | "countries";
  schema: z.ZodTypeAny;
  label: string;
  fmt: (item: never) => string;
}

const KINDS: ReadonlyArray<GeoKind> = [
  {
    key: "isps",
    schema: GeoIsp,
    label: "ISP(s)",
    fmt: ((i: z.infer<typeof GeoIsp>) => `  ${i.name} (${i.available_nodes} nodes)`) as (item: never) => string,
  },
  {
    key: "cities",
    schema: GeoCity,
    label: "cities",
    fmt: ((c: z.infer<typeof GeoCity>) => `  ${c.name} (${c.available_nodes} nodes)`) as (item: never) => string,
  },
  {
    key: "regions",
    schema: GeoRegion,
    label: "regions",
    fmt: ((r: z.infer<typeof GeoRegion>) =>
      `  ${r.name} (${r.available_nodes} nodes${r.sd_id != null ? `, sd_id ${r.sd_id}` : ""})`) as (item: never) => string,
  },
  {
    key: "countries",
    schema: GeoCountry,
    label: "countries",
    fmt: ((c: z.infer<typeof GeoCountry>) => `  ${c.name} (${c.code}) ${c.available_nodes} nodes`) as (item: never) => string,
  },
];

export const GetGeoOutput = outputObject({
  countries: z.array(GeoCountry).optional(),
  regions: z.array(GeoRegion).optional(),
  cities: z.array(GeoCity).optional(),
  isps: z.array(GeoIsp).optional(),
});

export const getGeoHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: { country?: string; region?: string; city?: string }): Promise<ToolResult> => {
    const q = new URLSearchParams();
    if (args.country) q.set("country", args.country);
    if (args.region) q.set("region", args.region);
    if (args.city) q.set("city", args.city);
    const path = `/v1/geo${q.toString() ? `?${q}` : ""}`;
    const data = await callApi<Record<string, unknown[]>>(ctx.http, "GET", path);

    for (const kind of KINDS) {
      if (data[kind.key]) {
        const items = z.array(kind.schema).parse(data[kind.key]);
        const lines = [`${items.length} ${kind.label}:`, ...items.map((i) => kind.fmt(i as never))];
        if (kind.key === "regions" && (items as Array<z.infer<typeof GeoRegion>>).some((r) => r.sd_id != null)) {
          const country = args.country ? args.country.trim().toUpperCase() : "<country>";
          lines.push(
            ``,
            `A shared proxy's gateway targets a whole region: add _c_${country}_sd_<sd_id> to its username (get_proxy_status shows the gateway). ` +
              `Lists take the region by name (create_proxy_list region).`,
          );
        }
        return structuredOk(lines.join("\n"), { [kind.key]: items });
      }
    }
    return toolError("Unexpected geo response shape.");
  });

export function registerGeoTools(server: McpServer, ctx: ToolContext) {
  defineTool(server, ctx, "get_geo", {
    group: "core",
    level: "view",
    title: "Proxy geo targets",
    description:
      "Cascading geo discovery for shared-proxy list targeting (create_proxy_list, update_proxy_list). No params -> countries; " +
      "country=US -> regions (each with its sd_id, which targets the whole region on a shared proxy's gateway: _c_US_sd_<sd_id> in the username); " +
      "country=US + region=California -> cities; + city='Los Angeles' -> ISPs. Each row shows available nodes.",
    inputSchema: {
      country: z.string().optional().describe("ISO 3166-1 alpha-2 (e.g., US)"),
      region: z.string().optional(),
      city: z.string().optional(),
    },
    outputSchema: GetGeoOutput,
    annotations: READ_ONLY,
  }, getGeoHandler(ctx));
}
