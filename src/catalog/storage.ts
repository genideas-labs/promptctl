declare global {
  var console: {
    log(...args: unknown[]): void;
  };
}

// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { mkdir, readFile, writeFile } from "node:fs/promises";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { dirname, resolve } from "node:path";

import {
  CATALOG_SCHEMA_VERSION,
  createEmptyCatalog,
  type Catalog,
  validateCatalog as validateCatalogSchema,
} from "./schema.js";

declare const Bun:
  | {
      file(path: string): {
        exists(): Promise<boolean>;
        text(): Promise<string>;
      };
      write(path: string, data: string): Promise<unknown>;
    }
  | undefined;

export type { Catalog } from "./schema.js";
export type {
  PromptRecord,
  PromptSource,
  PromptStatus,
  PromptTag,
  PromptVersion,
  RegressionStatus,
} from "./schema.js";

export const DEFAULT_CATALOG_RELATIVE_PATH = ".promptctl/catalog.json";

function resolveCatalogPath(filePath: string | undefined): string {
  return resolve(filePath ?? DEFAULT_CATALOG_RELATIVE_PATH);
}

function hasBunRuntime(): boolean {
  return typeof Bun !== "undefined" && typeof Bun.file === "function" && typeof Bun.write === "function";
}

function getBunRuntime():
  | {
      file(path: string): {
        exists(): Promise<boolean>;
        text(): Promise<string>;
      };
      write(path: string, data: string): Promise<unknown>;
    }
  | undefined {
  return hasBunRuntime() ? Bun : undefined;
}

function isMissingFileError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as { code?: unknown; name?: unknown };
  return candidate.code === "ENOENT" || candidate.name === "NotFoundError";
}

async function readText(filePath: string): Promise<string | null> {
  const bunRuntime = getBunRuntime();
  if (bunRuntime !== undefined) {
    const file = bunRuntime.file(filePath);
    if (!(await file.exists())) {
      return null;
    }

    return file.text();
  }

  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }

    throw error;
  }
}

async function ensureParentDirectory(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
}

async function writeText(filePath: string, content: string): Promise<void> {
  await ensureParentDirectory(filePath);

  const bunRuntime = getBunRuntime();
  if (bunRuntime !== undefined) {
    await bunRuntime.write(filePath, content);
    return;
  }

  await writeFile(filePath, content, "utf8");
}

export function validateCatalog(input: unknown): Catalog {
  return validateCatalogSchema(input);
}

export async function loadCatalog(filePath?: string): Promise<Catalog> {
  const resolvedPath = resolveCatalogPath(filePath);
  const text = await readText(resolvedPath);

  if (text === null || text.trim().length === 0) {
    return createEmptyCatalog();
  }

  try {
    const parsed: unknown = JSON.parse(text);
    return validateCatalogSchema(parsed);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid catalog JSON at ${resolvedPath}: ${error.message}`);
    }

    throw error;
  }
}

export async function saveCatalog(catalog: Catalog, filePath?: string): Promise<void> {
  const resolvedPath = resolveCatalogPath(filePath);
  const normalized = validateCatalogSchema(catalog);
  const payload = JSON.stringify(normalized, null, 2).concat("\n");

  await writeText(resolvedPath, payload);
}

export { CATALOG_SCHEMA_VERSION, createEmptyCatalog } from "./schema.js";
