import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { createMockServer } from "../src/server.js";

const SAMPLE_DB = {
  posts: [
    { id: 1, title: "Alpha Post", author: "Asha", views: 10 },
    { id: 2, title: "Beta Guide", author: "Rohan", views: 50 },
    { id: 3, title: "Gamma Tips", author: "Asha", views: 30 },
  ],
  profile: { siteName: "My Site", theme: "light" },
};

describe("mockapi-cli server", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function startTestServer(opts: { delayMs?: number; cors?: boolean; persist?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "mockapi-test-"));
    const dbPath = join(dir, "db.json");
    writeFileSync(dbPath, JSON.stringify(SAMPLE_DB, null, 2), "utf-8");

    const { server } = createMockServer({ dbPath, ...opts });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    cleanups.push(async () => {
      await new Promise<void>((resolve) => (server as Server).close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    });

    return { baseUrl: `http://127.0.0.1:${port}`, dbPath };
  }

  it("lists resources and supports full CRUD on arrays with persistence", async () => {
    const { baseUrl, dbPath } = await startTestServer({ persist: true });

    const root = await fetch(`${baseUrl}/`);
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual({ resources: { posts: "/posts", profile: "/profile" } });

    // POST creates with auto id
    const createRes = await fetch(`${baseUrl}/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Delta", author: "Asha", views: 5 }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.id).toBe(4);

    // GET by id
    const oneRes = await fetch(`${baseUrl}/posts/4`);
    expect(oneRes.status).toBe(200);
    expect((await oneRes.json()).title).toBe("Delta");

    // PATCH merges fields
    const patchRes = await fetch(`${baseUrl}/posts/4`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ views: 99 }),
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toEqual({ id: 4, title: "Delta", author: "Asha", views: 99 });

    // PUT replaces fields while preserving id
    const putRes = await fetch(`${baseUrl}/posts/4`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Replaced" }),
    });
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toEqual({ id: 4, title: "Replaced" });

    // Persisted to disk
    const savedDb = JSON.parse(readFileSync(dbPath, "utf-8"));
    expect(savedDb.posts).toHaveLength(4);

    // DELETE removes item
    const delRes = await fetch(`${baseUrl}/posts/4`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect((await fetch(`${baseUrl}/posts/4`)).status).toBe(404);
  });

  it("supports filtering, full-text search, sorting, and pagination with X-Total-Count", async () => {
    const { baseUrl } = await startTestServer();

    const filtered = await fetch(`${baseUrl}/posts?author=Asha&_sort=views&_order=desc`);
    const filteredData = await filtered.json();
    expect(filteredData.map((p: { id: number }) => p.id)).toEqual([3, 1]);

    const search = await fetch(`${baseUrl}/posts?q=Guide`);
    expect((await search.json()).map((p: { id: number }) => p.id)).toEqual([2]);

    const paged = await fetch(`${baseUrl}/posts?_page=2&_limit=2`);
    expect(paged.headers.get("x-total-count")).toBe("3");
    const page2 = await paged.json();
    expect(page2).toHaveLength(1);
    expect(page2[0].id).toBe(3);
  });

  it("combines inclusive numeric ranges and exclusions before pagination", async () => {
    const { baseUrl } = await startTestServer();
    const response = await fetch(
      `${baseUrl}/posts?views_gte=10&views_lte=30&author_ne=Rohan&_sort=views&_order=desc&_limit=1`,
    );
    expect(response.headers.get("x-total-count")).toBe("2");
    expect((await response.json()).map((post: { id: number }) => post.id)).toEqual([3]);

    for (const query of ["views_ne=30", "views_gte=9"]) {
      const result = await fetch(`${baseUrl}/posts?${query}`);
      expect((await result.json()).length).toBe(query === "views_ne=30" ? 2 : 3);
    }
    for (const query of ["views_lte=invalid", "views_gte=", "missing_ne=0"]) {
      expect(await (await fetch(`${baseUrl}/posts?${query}`)).json()).toEqual([]);
    }
  });

  it("supports singleton object resources (GET, PATCH, PUT)", async () => {
    const { baseUrl } = await startTestServer();

    expect((await (await fetch(`${baseUrl}/profile`)).json()).siteName).toBe("My Site");

    const patched = await fetch(`${baseUrl}/profile`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: "dark" }),
    });
    expect(await patched.json()).toEqual({ siteName: "My Site", theme: "dark" });

    const put = await fetch(`${baseUrl}/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ siteName: "New Site" }),
    });
    expect(await put.json()).toEqual({ siteName: "New Site" });
  });

  it("handles CORS preflight, artificial delay, --no-persist, and error responses", async () => {
    const { baseUrl, dbPath } = await startTestServer({ cors: true, delayMs: 40, persist: false });

    const optionsRes = await fetch(`${baseUrl}/posts`, { method: "OPTIONS" });
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get("access-control-allow-origin")).toBe("*");

    const t0 = Date.now();
    const res404 = await fetch(`${baseUrl}/unknown`);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(30);
    expect(res404.status).toBe(404);
    expect((await res404.json()).error).toContain("not found");

    const badJson = await fetch(`${baseUrl}/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error).toContain("Malformed JSON");

    // Create under --no-persist does not mutate db.json on disk
    await fetch(`${baseUrl}/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Memory Only" }),
    });
    const onDisk = JSON.parse(readFileSync(dbPath, "utf-8"));
    expect(onDisk.posts).toHaveLength(3);
  });

  it("rejects missing or invalid db.json cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "mockapi-bad-"));
    try {
      expect(() => createMockServer({ dbPath: join(dir, "missing.json") })).toThrow("not found");

      const badPath = join(dir, "bad.json");
      writeFileSync(badPath, "{broken", "utf-8");
      expect(() => createMockServer({ dbPath: badPath })).toThrow("Invalid JSON");

      const arrPath = join(dir, "arr.json");
      writeFileSync(arrPath, "[1, 2, 3]", "utf-8");
      expect(() => createMockServer({ dbPath: arrPath })).toThrow("JSON object");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
