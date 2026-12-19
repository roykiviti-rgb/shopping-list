// MCP endpoint for Claude (full read and edit access to the lists): https://<site>/api/mcp/<MCP_TOKEN>
// Anyone without the exact token gets 404. The token lives only in Vercel's
// MCP_TOKEN environment variable and in the connector URL.
import { timingSafeEqual } from "node:crypto";
import { handleMessage } from "../_mcp.js";
import { firestoreStore } from "../_store.js";

function tokenOk(given) {
  const expected = process.env.MCP_TOKEN;
  if (!expected || expected.length < 24 || typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handle(req, res, store) {
  res.setHeader("Cache-Control", "no-store");
  if (!tokenOk(req.query?.token)) {
    res.statusCode = 404;
    return res.end("Not found");
  }
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Allow", "POST");
    return res.end();
  }

  let body = req.body;
  if (typeof body === "string" || Buffer.isBuffer(body)) {
    try {
      body = JSON.parse(String(body));
    } catch {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    }
  }

  const batch = Array.isArray(body);
  const messages = batch ? body : [body];
  const replies = (await Promise.all(messages.map((m) => handleMessage(store, m)))).filter(Boolean);

  if (!replies.length) {
    res.statusCode = 202;
    return res.end();
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(batch ? replies : replies[0]));
}

export default function handler(req, res) {
  return handle(req, res, firestoreStore);
}
