import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type RecordItem = Record<string, unknown> & { id: string | number };
export type DatabaseData = Record<string, unknown>;

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export class DbStore {
  private data: DatabaseData;
  private readonly filePath: string;
  private readonly persist: boolean;

  constructor(filePath: string, persist = true) {
    this.filePath = filePath;
    this.persist = persist;
    this.data = this.load();
  }

  private load(): DatabaseData {
    if (!existsSync(this.filePath)) {
      throw new Error(`Database file not found: ${this.filePath}`);
    }
    const raw = readFileSync(this.filePath, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON in ${this.filePath}: ${msg}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error(`Root of ${this.filePath} must be a JSON object.`);
    }
    return parsed;
  }

  public getResources(): string[] {
    return Object.keys(this.data);
  }

  public getResource(name: string): unknown {
    return this.data[name];
  }

  public setResource(name: string, value: unknown): void {
    this.data[name] = value;
    this.save();
  }

  public nextId(items: Record<string, unknown>[]): number {
    let max = 0;
    for (const item of items) {
      const id = item.id;
      if (typeof id === "number" && Number.isFinite(id) && id > max) {
        max = id;
      } else if (typeof id === "string" && /^\d+$/.test(id)) {
        const num = Number(id);
        if (num > max) max = num;
      }
    }
    return max + 1;
  }

  public save(): void {
    if (!this.persist) return;
    const tmpPath = join(dirname(this.filePath), `.mockapi-${process.pid}-${Date.now()}.tmp`);
    writeFileSync(tmpPath, JSON.stringify(this.data, null, 2) + "\n", "utf-8");
    renameSync(tmpPath, this.filePath);
  }
}
