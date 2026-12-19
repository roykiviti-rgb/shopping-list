// Minimal MCP server (Streamable HTTP, stateless JSON responses).
// Gives Claude the same powers as the app: read the lists, add, edit, mark as bought,
// delete items, clear bought items, and create, rename or delete lists.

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
      "Adds one item to a shopping list, exactly like typing it in the app. If an item with the same name is already on the list, it is not duplicated: it is put back on the to-buy list (if it was bought) and its quantity/note are updated when given.",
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
  {
    name: "update_item",
    title: "עריכת פריט",
    description:
      "Edits one item: rename it, change its quantity or note (an empty string clears them), or mark it as bought / not bought. Only the fields given change.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", description: "The list's name or id. May be left out when there is only one list." },
        item: { type: "string", description: "The item's current name (as on the list) or its id." },
        new_name: { type: "string", description: "New name, up to 80 characters." },
        quantity: { type: "string", description: "New quantity, up to 20 characters; empty string clears it." },
        note: { type: "string", description: "New note, up to 120 characters; empty string clears it." },
        bought: { type: "boolean", description: "true marks it as bought (moves it to the cart), false puts it back on the to-buy list." },
      },
      required: ["item"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "delete_item",
    title: "מחיקת פריט",
    description: "Deletes one item from a list for good.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", description: "The list's name or id. May be left out when there is only one list." },
        item: { type: "string", description: "The item's current name (as on the list) or its id." },
      },
      required: ["item"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "clear_bought",
    title: "ניקוי מה שנקנה",
    description: "Deletes every item already marked as bought on a list, like the app's ניקוי button.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", description: "The list's name or id. May be left out when there is only one list." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "create_list",
    title: "רשימה חדשה",
    description: "Creates a new, empty shopping list.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "The new list's name, up to 40 characters." } },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "rename_list",
    title: "שינוי שם רשימה",
    description: "Renames a shopping list.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", description: "The list's current name or id." },
        new_name: { type: "string", description: "The new name, up to 40 characters." },
      },
      required: ["list", "new_name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "delete_list",
    title: "מחיקת רשימה",
    description: "Deletes a whole shopping list and every item on it, for good.",
    inputSchema: {
      type: "object",
      properties: { list: { type: "string", description: "The list's name or id." } },
      required: ["list"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

const ADDED_BY = "roy"; // the name the app shows for Roi's own additions
const clean = (s) => String(s ?? "").trim().replace(/\s+/g, " ");

const iso = (ms) => (typeof ms === "number" ? new Date(ms).toISOString() : undefined);
const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

function shapeItem(item) {
  const out = { name: item.name, bought: Boolean(item.done) };
  if (item.id) out.id = item.id;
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
    const id = await store.addItem(list.id, data);
    return { list: list.name, result: "added", item: shapeItem({ id, ...data }) };
  }

  if (name === "update_item") {
    strings(args, ["list", "item", "new_name", "quantity", "note"]);
    if (args.bought !== undefined && typeof args.bought !== "boolean") throw new ParamError("bought must be a boolean");
    if (!clean(args.item)) throw new ParamError("item is required");
    const r = await resolveList(store, args.list);
    if (r.error) return r.error;
    const f = await resolveItem(store, r.list, args.item);
    if (f.error) return f.error;
    const now = Date.now();
    const patch = { updatedAt: now };
    if (args.new_name !== undefined) {
      const n = limit(clean(args.new_name), 80, "new_name");
      if (!n) throw new ParamError("new_name can't be empty");
      const clash = f.items.find((i) => i.id !== f.item.id && norm(i.name) === norm(n));
      if (clash) return { error: `"${clash.name}" is already on ${r.list.name}.` };
      patch.name = n;
    }
    if (args.quantity !== undefined) patch.qty = limit(clean(args.quantity), 20, "quantity");
    if (args.note !== undefined) patch.note = limit(clean(args.note), 120, "note");
    if (args.bought !== undefined && args.bought !== Boolean(f.item.done)) {
      Object.assign(patch, args.bought
        ? { done: true, doneAt: now, doneBy: ADDED_BY }
        : { done: false, doneAt: null, doneBy: null });
    }
    if (Object.keys(patch).length === 1) return { list: r.list.name, result: "nothing_to_change", item: shapeItem(f.item) };
    await store.updateItem(r.list.id, f.item.id, patch);
    return { list: r.list.name, result: "updated", item: shapeItem({ ...f.item, ...patch }) };
  }

  if (name === "delete_item") {
    strings(args, ["list", "item"]);
    if (!clean(args.item)) throw new ParamError("item is required");
    const r = await resolveList(store, args.list);
    if (r.error) return r.error;
    const f = await resolveItem(store, r.list, args.item);
    if (f.error) return f.error;
    await store.deleteItems(r.list.id, [f.item.id]);
    return { list: r.list.name, result: "deleted", item: shapeItem(f.item) };
  }

  if (name === "clear_bought") {
    strings(args, ["list"]);
    const r = await resolveList(store, args.list);
    if (r.error) return r.error;
    const bought = (await store.getItems(r.list.id)).filter((i) => i.done);
    if (bought.length) await store.deleteItems(r.list.id, bought.map((i) => i.id));
    return { list: r.list.name, result: "cleared", deleted: bought.map((i) => i.name) };
  }

  if (name === "create_list") {
    strings(args, ["name"]);
    const n = limit(clean(args.name), 40, "name");
    if (!n) throw new ParamError("name is required");
    const lists = await store.getLists();
    const same = lists.find((l) => norm(l.name) === norm(n));
    if (same) return { result: "already_exists", list: { id: same.id, name: same.name } };
    const id = await store.addList({ name: n, createdAt: Date.now() });
    return { result: "created", list: { id, name: n } };
  }

  if (name === "rename_list") {
    strings(args, ["list", "new_name"]);
    const n = limit(clean(args.new_name), 40, "new_name");
    if (!n) throw new ParamError("new_name is required");
    const r = await resolveList(store, args.list, { requireName: true });
    if (r.error) return r.error;
    const clash = r.lists.find((l) => l.id !== r.list.id && norm(l.name) === norm(n));
    if (clash) return { error: `A list named "${clash.name}" already exists.` };
    await store.updateList(r.list.id, { name: n });
    return { result: "renamed", from: r.list.name, to: n };
  }

  if (name === "delete_list") {
    strings(args, ["list"]);
    const r = await resolveList(store, args.list, { requireName: true });
    if (r.error) return r.error;
    const items = await store.getItems(r.list.id);
    await store.deleteList(r.list.id, items.map((i) => i.id));
    return { result: "deleted", list: r.list.name, itemsDeleted: items.length };
  }

  throw new ParamError(`Unknown tool: ${name}`);
}

function strings(args, keys) {
  for (const k of keys) {
    if (args[k] !== undefined && typeof args[k] !== "string") throw new ParamError(`${k} must be a string`);
  }
}

function limit(value, max, field) {
  if (value.length > max) throw new ParamError(`${field} is longer than ${max} characters`);
  return value;
}

// Finds the list the caller means. Returns { list } or { error }.
async function resolveList(store, wanted, { requireName = false } = {}) {
  const lists = (await store.getLists()).sort(byCreated);
  const names = lists.map((l) => l.name);
  if (wanted && wanted.trim()) {
    const want = norm(wanted);
    const list = lists.find((l) => l.id === wanted.trim() || norm(l.name) === want);
    return list ? { list, lists } : { error: { error: `No list named "${wanted}".`, availableLists: names } };
  }
  if (!requireName && lists.length === 1) return { list: lists[0], lists };
  return { error: { error: lists.length ? "Several lists exist; say which one." : "There are no lists.", availableLists: names } };
}

async function resolveItem(store, list, wanted) {
  const items = await store.getItems(list.id);
  const want = norm(wanted);
  const item = items.find((i) => i.id === String(wanted).trim()) ?? items.find((i) => norm(i.name) === want);
  return item
    ? { item, items }
    : { error: { error: `"${wanted}" is not on ${list.name}.`, itemsOnList: items.map((i) => i.name) } };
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
          serverInfo: { name: "shopping-list", title: "רשימת הקניות", version: "2.0.0" },
          instructions:
            "Roi and Shira's shared shopping lists. Use get_shopping_list to see what still needs to be bought. add_item, update_item, delete_item, clear_bought and the list tools change the real shared list, which Shira sees too.",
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
