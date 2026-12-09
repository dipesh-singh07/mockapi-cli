import { existsSync, readFileSync } from "node:fs";
import { isPlainObject } from "./store.js";

export type RouteTable = Record<string, string>;

export interface CompiledRoute {
  regex: RegExp;
  paramNames: string[];
  target: string;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function loadRoutesFile(filePath: string): RouteTable {
  if (!existsSync(filePath)) {
    throw new Error(`Routes file not found: ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${filePath}: ${msg}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Root of ${filePath} must be a JSON object.`);
  }
  const routes: RouteTable = {};
  for (const [pattern, target] of Object.entries(parsed)) {
    if (typeof target !== "string") {
      throw new Error(`Route target for '${pattern}' in ${filePath} must be a string.`);
    }
    routes[pattern] = target;
  }
  return routes;
}

export function compileRoutes(routes: RouteTable): CompiledRoute[] {
  return Object.entries(routes).map(([rawPattern, target]) => {
    const pattern = rawPattern.startsWith("/") ? rawPattern : `/${rawPattern}`;
    const paramNames: string[] = [];
    let regexSrc = "^";
    let i = 0;
    while (i < pattern.length) {
      if (pattern[i] === "*") {
        paramNames.push("$");
        regexSrc += "(.*)";
        i += 1;
      } else if (pattern[i] === ":") {
        const match = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(pattern.slice(i));
        if (match) {
          paramNames.push(match[1]);
          regexSrc += "([^/]+)";
          i += match[0].length;
          continue;
        }
        regexSrc += ":";
        i += 1;
      } else {
        regexSrc += escapeRegex(pattern[i]);
        i += 1;
      }
    }
    regexSrc += "$";
    return { regex: new RegExp(regexSrc), paramNames, target };
  });
}

export function rewriteUrl(url: URL, compiled: CompiledRoute[]): URL {
  for (const route of compiled) {
    const match = route.regex.exec(url.pathname);
    if (!match) continue;

    const wildcards: string[] = [];
    const params = new Map<string, string>();
    route.paramNames.forEach((name, idx) => {
      const value = match[idx + 1] ?? "";
      if (name === "$") {
        wildcards.push(value);
      } else {
        params.set(name, value);
      }
    });

    let rewritten = route.target.replace(/\$(\d+)/g, (full, num) => {
      const idx = Number(num) - 1;
      return idx >= 0 && idx < wildcards.length ? wildcards[idx] : full;
    });
    rewritten = rewritten.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (full, name) =>
      params.has(name) ? params.get(name)! : full,
    );

    const normalized = rewritten.startsWith("/") ? rewritten : `/${rewritten}`;
    const nextUrl = new URL(normalized, "http://localhost");
    for (const [k, v] of url.searchParams.entries()) {
      if (!nextUrl.searchParams.has(k)) {
        nextUrl.searchParams.append(k, v);
      }
    }
    return nextUrl;
  }
  return url;
}
