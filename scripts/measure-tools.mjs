#!/usr/bin/env node
/**
 * How much context the tool list costs an agent: for every tool the sandbox
 * server lists (the full Buy set, every toolset), the characters of its name,
 * description and input schema as sent in tools/list, and an approximate
 * token count (characters / 4). Output schemas are left out: hosts send them
 * to the model less often, and they describe answers, not choices.
 *
 *   npm run build && node scripts/measure-tools.mjs
 */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { buildSandboxServer } from "../dist/modes/sandbox.js";

const tokens = (chars) => Math.round(chars / 4);

const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "measure-tools", version: "0.0.0" });
await Promise.all([buildSandboxServer().connect(serverSide), client.connect(clientSide)]);
const { tools } = await client.listTools();
await client.close();

const rows = tools.map((t) => {
  const description = t.description ?? "";
  const input = JSON.stringify(t.inputSchema);
  const chars = t.name.length + description.length + input.length;
  return { name: t.name, description: description.length, input: input.length, chars };
});
rows.sort((a, b) => b.chars - a.chars);

const total = rows.reduce((sum, r) => sum + r.chars, 0);
console.log(`${"tool".padEnd(28)} ${"descr".padStart(6)} ${"input".padStart(6)} ${"chars".padStart(6)} ${"~tokens".padStart(8)}`);
for (const r of rows) {
  console.log(`${r.name.padEnd(28)} ${String(r.description).padStart(6)} ${String(r.input).padStart(6)} ${String(r.chars).padStart(6)} ${String(tokens(r.chars)).padStart(8)}`);
}
console.log(`${`total (${rows.length} tools)`.padEnd(28)} ${"".padStart(6)} ${"".padStart(6)} ${String(total).padStart(6)} ${String(tokens(total)).padStart(8)}`);
