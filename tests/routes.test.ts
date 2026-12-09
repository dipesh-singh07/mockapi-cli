import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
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

describe("mockapi-cli --routes rewriting", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  it("rewrites wildcard, parameter, and query routes from a routes JSON file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mockapi-routes-"));
    const dbPath = join(dir, "db.json");
    const routesPath = join(dir, "routes.json");
    writeFileSync(dbPath, JSON.stringify(SAMPLE_DB), "utf-8");
    writeFileSync(
      routesPath,
      JSON.stringify({
        "/api/*": "/$1",
        "/blog/:id": "/posts/:id",
        "/authors/:author/posts": "/posts?author=:author",
      }),
      "utf-8",
    );

    const { server } = createMockServer({ dbPath, routesPath, persist: false });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    cleanups.push(async () => {
      await new Promise<void>((resolve) => (server as Server).close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    });

    const apiPosts = await fetch(`${baseUrl}/api/posts`);
    expect(apiPosts.status).toBe(200);
    expect(await apiPosts.json()).toHaveLength(3);

    const blogItem = await fetch(`${baseUrl}/blog/2`);
    expect(blogItem.status).toBe(200);
    expect((await blogItem.json()).title).toBe("Beta Guide");

    const authorPosts = await fetch(`${baseUrl}/authors/Asha/posts?_sort=views&_order=desc`);
    expect(authorPosts.status).toBe(200);
    expect((await authorPosts.json()).map((p: { id: number }) => p.id)).toEqual([3, 1]);
  });

  it("rejects missing or invalid routes files cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "mockapi-bad-routes-"));
    const dbPath = join(dir, "db.json");
    writeFileSync(dbPath, JSON.stringify(SAMPLE_DB), "utf-8");
    try {
      expect(() => createMockServer({ dbPath, routesPath: join(dir, "missing.json") })).toThrow("not found");

      const badJson = join(dir, "bad.json");
      writeFileSync(badJson, "{nope", "utf-8");
      expect(() => createMockServer({ dbPath, routesPath: badJson })).toThrow("Invalid JSON");

      const nonObj = join(dir, "arr.json");
      writeFileSync(nonObj, "[]", "utf-8");
      expect(() => createMockServer({ dbPath, routesPath: nonObj })).toThrow("JSON object");

      const nonStr = join(dir, "bad-val.json");
      writeFileSync(nonStr, '{"/a/*": 123}', "utf-8");
      expect(() => createMockServer({ dbPath, routesPath: nonStr })).toThrow("must be a string");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts --routes from the CLI entrypoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mockapi-cli-routes-"));
    const dbPath = join(dir, "db.json");
    const routesPath = join(dir, "routes.json");
    writeFileSync(dbPath, JSON.stringify(SAMPLE_DB), "utf-8");
    writeFileSync(routesPath, JSON.stringify({ "/v1/*": "/$1" }), "utf-8");

    // dist/cli.js is built before tests or via npm run build
    const child = spawn(process.execPath, ["dist/cli.js", dbPath, "--port", "0", "--routes", routesPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(async () => {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    });

    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for CLI output: ${out} ${err}`)), 5000);
      child.stdout.on("data", (chunk) => {
        out += chunk.toString();
        const match = /http:\/\/localhost:(\d+)/.exec(out);
        if (match) {
          clearTimeout(timer);
          resolve(`http://127.0.0.1:${match[1]}`);
        }
      });
      child.stderr.on("data", (chunk) => {
        err += chunk.toString();
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early (${code}): ${err}`));
      });
    });

    const res = await fetch(`${url}/v1/profile`);
    expect(res.status).toBe(200);
    expect((await res.json()).siteName).toBe("My Site");
  });
});
