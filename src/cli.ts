#!/usr/bin/env node
import { resolve } from "node:path";
import { createMockServer } from "./server.js";

function printHelp(): void {
  console.log(`Usage: mockapi <db.json> [options]

Options:
  --port <num>      Port to listen on (default: 3000)
  --delay <ms>      Artificial response delay in ms (default: 0)
  --cors            Enable permissive CORS headers + OPTIONS
  --no-persist      Keep writes in memory without modifying db.json
  --routes <file>   JSON file mapping custom URL patterns to resource paths
  --help, -h        Show this help message`);
}

interface CliArgs {
  dbPath: string;
  port: number;
  delayMs: number;
  cors: boolean;
  persist: boolean;
  routesPath?: string;
}

function parseArgs(argv: string[]): CliArgs | null {
  let dbPath = "";
  let port = 3000;
  let delayMs = 0;
  let cors = false;
  let persist = true;
  let routesPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return null;
    } else if (arg === "--cors") {
      cors = true;
    } else if (arg === "--no-persist") {
      persist = false;
    } else if (arg === "--routes") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing <routes.json> path for --routes.");
      }
      routesPath = resolve(val);
    } else if (arg === "--port") {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < 0 || val > 65535) {
        throw new Error("Invalid --port value.");
      }
      port = val;
    } else if (arg === "--delay") {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val < 0) {
        throw new Error("Invalid --delay value.");
      }
      delayMs = val;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (!dbPath) {
      dbPath = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  if (!dbPath) {
    throw new Error("Missing <db.json> path. Run with --help for usage.");
  }

  return { dbPath: resolve(dbPath), port, delayMs, cors, persist, routesPath };
}

try {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed) {
    const { server, store } = createMockServer(parsed);
    server.listen(parsed.port, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : parsed.port;
      console.log(`mockapi listening on http://localhost:${actualPort}`);
      for (const res of store.getResources()) {
        console.log(`  http://localhost:${actualPort}/${res}`);
      }
    });
  }
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
