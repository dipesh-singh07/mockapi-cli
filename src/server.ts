import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { compileRoutes, loadRoutesFile, rewriteUrl, RouteTable } from "./routes.js";
import { DbStore, isPlainObject } from "./store.js";

export interface MockServerOptions {
  dbPath: string;
  delayMs?: number;
  cors?: boolean;
  persist?: boolean;
  routes?: RouteTable;
  routesPath?: string;
}

const RESERVED_QUERY_KEYS = new Set(["_page", "_limit", "_sort", "_order", "q"]);

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf-8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new SyntaxError("Malformed JSON request body.");
  }
}

function applyCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Expose-Headers", "X-Total-Count");
}

function filterItems(items: Record<string, unknown>[], searchParams: URLSearchParams): Record<string, unknown>[] {
  let result = [...items];

  const q = searchParams.get("q")?.trim().toLowerCase();
  if (q) {
    result = result.filter((item) => JSON.stringify(item).toLowerCase().includes(q));
  }

  for (const [key, value] of searchParams.entries()) {
    if (RESERVED_QUERY_KEYS.has(key)) continue;
    const suffix = /_(gte|lte|ne)$/.exec(key);
    const operator = suffix?.[1];
    const fieldName = suffix ? key.slice(0, suffix.index) : key;
    const bound = value.trim() === "" ? NaN : Number(value);
    result = result.filter((item) => {
      if (!Object.prototype.hasOwnProperty.call(item, fieldName)) return false;
      const field = item[fieldName];
      if (operator === "ne") return String(field) !== value;
      if (!operator) return String(field) === value;
      if (typeof field !== "number" || !Number.isFinite(bound)) return false;
      return operator === "gte" ? field >= bound : field <= bound;
    });
  }

  const sortField = searchParams.get("_sort");
  if (sortField) {
    const order = searchParams.get("_order")?.toLowerCase() === "desc" ? -1 : 1;
    result.sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av === bv) return 0;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      if (typeof av === "number" && typeof bv === "number") {
        return (av - bv) * order;
      }
      return String(av).localeCompare(String(bv)) * order;
    });
  }

  return result;
}

export function createMockServer(options: MockServerOptions): { server: Server; store: DbStore } {
  const store = new DbStore(options.dbPath, options.persist ?? true);
  const delayMs = options.delayMs ?? 0;
  const cors = options.cors ?? false;
  const routeTable: RouteTable = {
    ...(options.routesPath ? loadRoutesFile(options.routesPath) : {}),
    ...(options.routes ?? {}),
  };
  const compiledRoutes = compileRoutes(routeTable);

  const server = createServer(async (req, res) => {
    if (cors) applyCorsHeaders(res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    const url = rewriteUrl(new URL(req.url || "/", "http://localhost"), compiledRoutes);
    const segments = url.pathname.split("/").filter(Boolean);
    const method = (req.method || "GET").toUpperCase();

    if (segments.length === 0 && method === "GET") {
      const routes: Record<string, string> = {};
      for (const name of store.getResources()) {
        routes[name] = `/${name}`;
      }
      sendJson(res, 200, { resources: routes });
      return;
    }

    if (segments.length > 2) {
      sendJson(res, 404, { error: "Route not found." });
      return;
    }

    const [resourceName, itemId] = segments;
    const resource = store.getResource(resourceName);

    if (resource === undefined) {
      sendJson(res, 404, { error: `Resource '${resourceName}' not found.` });
      return;
    }

    // Singleton object resource
    if (isPlainObject(resource)) {
      if (itemId !== undefined) {
        sendJson(res, 404, { error: `Singleton '${resourceName}' does not support item IDs.` });
        return;
      }
      if (method === "GET") {
        sendJson(res, 200, resource);
        return;
      }
      if (method === "PUT" || method === "PATCH") {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(res, 400, { error: "Request body must be a JSON object." });
          return;
        }
        const next = method === "PUT" ? body : { ...resource, ...body };
        store.setResource(resourceName, next);
        sendJson(res, 200, next);
        return;
      }
      sendJson(res, 405, { error: `Method ${method} not allowed on singleton '${resourceName}'.` });
      return;
    }

    // Array collection resource
    if (!Array.isArray(resource)) {
      sendJson(res, 400, { error: `Resource '${resourceName}' is neither an array nor an object.` });
      return;
    }
    const items = resource as Record<string, unknown>[];

    if (itemId === undefined) {
      if (method === "GET") {
        const filtered = filterItems(items, url.searchParams);
        const total = filtered.length;
        const pageParam = url.searchParams.get("_page");
        const limitParam = url.searchParams.get("_limit");

        let paged = filtered;
        if (pageParam !== null || limitParam !== null) {
          const page = Math.max(1, Number(pageParam || "1") || 1);
          const limit = Math.max(1, Number(limitParam || "10") || 10);
          const start = (page - 1) * limit;
          paged = filtered.slice(start, start + limit);
        }

        sendJson(res, 200, paged, { "X-Total-Count": String(total) });
        return;
      }

      if (method === "POST") {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
          return;
        }
        if (!isPlainObject(body)) {
          sendJson(res, 400, { error: "Request body must be a JSON object." });
          return;
        }
        const newId = body.id !== undefined ? body.id : store.nextId(items);
        const created = { ...body, id: newId };
        items.push(created);
        store.save();
        sendJson(res, 201, created);
        return;
      }

      sendJson(res, 405, { error: `Method ${method} not allowed on collection '${resourceName}'.` });
      return;
    }

    const idx = items.findIndex((item) => String(item.id) === itemId);
    if (idx === -1) {
      sendJson(res, 404, { error: `Item '${itemId}' not found in '${resourceName}'.` });
      return;
    }

    if (method === "GET") {
      sendJson(res, 200, items[idx]);
      return;
    }

    if (method === "DELETE") {
      const [removed] = items.splice(idx, 1);
      store.save();
      sendJson(res, 200, removed);
      return;
    }

    if (method === "PUT" || method === "PATCH") {
      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
        return;
      }
      if (!isPlainObject(body)) {
        sendJson(res, 400, { error: "Request body must be a JSON object." });
        return;
      }
      const existingId = items[idx].id;
      const updated =
        method === "PUT"
          ? { ...body, id: existingId }
          : { ...items[idx], ...body, id: existingId };
      items[idx] = updated;
      store.save();
      sendJson(res, 200, updated);
      return;
    }

    sendJson(res, 405, { error: `Method ${method} not allowed.` });
  });

  return { server, store };
}
