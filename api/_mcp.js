// Minimal MCP server (Streamable HTTP, stateless JSON responses).
// It reads the shopping lists and can add an item, the same way the app's "add" box does.
// It never deletes anything and never marks an item as bought.

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "list_shopping_lists",
    title: "רשימות הקניות",
    description:
      "Lists every shopping list (e.g. supermarket, pharmacy) with how many items are still to buy and how many are already bought.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_shopping_list",
    title: "פריטים ברשימה",
    description:
      "Returns the items of one shopping list, or of all lists when no list is given. Each item has its name, quantity, note, who added it and whether it was bought. Bought items are left out unless include_bought is true.",
    inputSchema: {
      type: "object",
      properties: {
        list: {
          type: "string",
          description: "The list's name (as shown in the app) or id. Leave out for all lists.",
        },
        include_bought: {
          type: "boolean",
          description: "Also return items already marked as bought. Default false.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "add_item",
    title: "הוספת פריט",
    description:
      "Adds one item to a shopping list, exactly like typing it in the app. If an item with the same name is already on the list, it is not duplicated: it is put back on the to-buy list (if it was bought) and its quantity/note are updated when given. Never deletes items or marks them as bought.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "What to buy, e.g. \"גבינה צהובה\". Up to 80 characters." },
        quantity: { type: "string", description: "Optional quantity, e.g. \"2\" or \"500 גרם\". Up to 20 characters." },
        note: { type: "string", description: "Optional note, e.g. a brand or size. Up to 120 characters." },
        list: {
          type: "string",
          description: "The list's name or id. May be left out when there is only one list.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const ADDED_BY = "roy"; // the name the app shows for Roi's own additions
const clean = (s) => String(s ?? "").trim().replace(/\s+/g, " ");

const iso = (ms) => (typeof ms === "number" ? new Date(ms).toISOString() : undefined);
const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

function shapeItem(item) {
  const out = { name: item.name, bought: Boolean(item.done) };
  if (item.qty) out.quantity = item.qty;
  if (item.note) out.note = item.note;
  if (item.addedBy) out.addedBy = item.addedBy;
  if (item.createdAt) out.addedAt = iso(item.createdAt);
  if (item.done && item.doneBy) out.boughtBy = item.doneBy;
  if (item.done && item.doneAt) out.boughtAt = iso(item.doneAt);
  return out;
}

const byCreated = (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0);

async function callTool(store, name, args = {}) {
  if (name === "list_shopping_lists") {
    const lists = (await store.getLists()).sort(byCreated);
    const out = [];
    for (const l of lists) {
      const items = await store.getItems(l.id);
      out.push({
        id: l.id,
        name: l.name,
        toBuy: items.filter((i) => !i.done).length,
        bought: items.filter((i) => i.done).length,
      });
    }
    return { lists: out };
  }

  if (name === "get_shopping_list") {
    if (args.list !== undefined && typeof args.list !== "string") throw new ParamError("list must be a string");
    if (args.include_bought !== undefined && typeof args.include_bought !== "boolean")
      throw new ParamError("include_bought must be a boolean");
    let lists = (await store.getLists()).sort(byCreated);
    if (args.list && args.list.trim()) {
      const want = norm(args.list);
      const match = lists.filter((l) => l.id === args.list.trim() || norm(l.name) === want);
      if (!match.length) {
        return {
          error: `No list named "${args.list}".`,
          availableLists: lists.map((l) => l.name),
        };
      }
      lists = match;
    }
    const out = [];
    for (const l of lists) {
      const items = await store.getItems(l.id);
      const toBuy = items.filter((i) => !i.done).sort(byCreated).map(shapeItem);
      const entry = { id: l.id, name: l.name, toBuy };
      if (args.include_bought) {
        entry.bought = items
          .filter((i) => i.done)
          .sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
          .map(shapeItem);
      }
      out.push(entry);
    }
    return { lists: out };
  }

  if (name === "add_item") {
    for (const k of ["name", "quantity", "note", "list"]) {
      if (args[k] !== undefined && typeof args[k] !== "string") throw new ParamError(`${k} must be a string`);
    }
    const itemName = clean(args.name);
    const qty = clean(args.quantity);
    const note = clean(args.note);
    if (!itemName) throw new ParamError("name is required");
    if (itemName.length > 80) throw new ParamError("name is longer than 80 characters");
    if (qty.length > 20) throw new ParamError("quantity is longer than 20 characters");
    if (note.length > 120) throw new ParamError("note is longer than 120 characters");

    const lists = (await store.getLists()).sort(byCreated);
    let list;
    if (args.list && args.list.trim()) {
      const want = norm(args.list);
      list = lists.find((l) => l.id === args.list.trim() || norm(l.name) === want);
      if (!list) return { error: `No list named "${args.list}".`, availableLists: lists.map((l) => l.name) };
    } else if (lists.length === 1) {
      list = lists[0];
    } else {
      return { error: "Several lists exist; say which one.", availableLists: lists.map((l) => l.name) };
    }

    const items = await store.getItems(list.id);
    const existing = items.find((i) => norm(i.name) === norm(itemName));
    const now = Date.now();
    if (existing) {
      const wasBought = Boolean(existing.done);
      const patch = { done: false, updatedAt: now };
      if (wasBought) Object.assign(patch, { doneAt: null, doneBy: null });
      if (qty) patch.qty = qty;
      if (note) patch.note = note;
      await store.updateItem(list.id, existing.id, patch);
      return {
        list: list.name,
        result: wasBought ? "put_back_on_list" : "already_on_list",
        item: shapeItem({ ...existing, ...patch }),
      };
    }
    const data = { name: itemName, qty, note, done: false, createdAt: now, updatedAt: now, addedBy: ADDED_BY };
    await store.addItem(list.id, data);
    return { list: list.name, result: "added", item: shapeItem(data) };
  }

  throw new ParamError(`Unknown tool: ${name}`);
}

class ParamError extends Error {}

const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// Handles one JSON-RPC message. Returns a response object, or null for notifications.
export async function handleMessage(store, msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    // A response from the client (or junk). Nothing to answer.
    if (msg && typeof msg === "object" && ("result" in msg || "error" in msg)) return null;
    return fail(msg?.id, -32600, "Invalid request");
  }
  const isNotification = !("id" in msg);
  const { id, method, params = {} } = msg;

  try {
    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return ok(id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "shopping-list", title: "רשימת הקניות", version: "1.1.0" },
          instructions:
            "Roi and Shira's shared shopping lists. Use get_shopping_list to see what still needs to be bought, and add_item to add something to a list. Items can't be deleted or marked as bought from here.",
        });
      }
      case "ping":
        return isNotification ? null : ok(id, {});
      case "tools/list":
        return ok(id, { tools: TOOLS });
      case "tools/call": {
        const name = params.name;
        if (!TOOLS.some((t) => t.name === name)) return fail(id, -32602, `Unknown tool: ${name}`);
        try {
          const data = await callTool(store, name, params.arguments ?? {});
          return ok(id, {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            structuredContent: data,
            isError: Boolean(data.error),
          });
        } catch (e) {
          if (e instanceof ParamError) return fail(id, -32602, e.message);
          console.error("tool failed", e);
          return ok(id, {
            content: [{ type: "text", text: "Could not read the shopping list right now." }],
            isError: true,
          });
        }
      }
      default:
        if (isNotification) return null; // e.g. notifications/initialized
        return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    console.error(e);
    return isNotification ? null : fail(id, -32603, "Internal error");
  }
}
