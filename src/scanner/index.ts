// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { createHash } from "node:crypto";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { readFile, readdir, stat } from "node:fs/promises";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { extractPromptVariables } from "../catalog/schema.js";
import {
  createEmptyCatalog,
  validateCatalog as validateCatalogSchema,
  type Catalog,
  type PromptRecord,
} from "../catalog/storage.js";
import { scanJavaScriptSource } from "./javascript.js";
import { scanPythonSource } from "./python.js";

export type ScanLanguage = "python" | "javascript" | "typescript" | "js" | "ts";

export interface ScanOptions {
  language?: ScanLanguage;
}

export interface PromptCandidate {
  file: string;
  line: number;
  functionName?: string;
  template: string;
}

type FileFamily = "python" | "javascript" | "typescript";

interface DirectoryEntry {
  name: string;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isFile(): boolean;
}

const IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
  ".promptctl",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
]);

function compareText(left: string, right: string): number {
  return left.localeCompare(right, "en", {
    numeric: true,
    sensitivity: "base",
  });
}

function normalizePosixPath(value: string): string {
  return value.split(sep).join("/");
}

function normalizeRelativePath(basePath: string, filePath: string): string {
  const pathValue = isAbsolute(filePath) ? relative(basePath, filePath) : filePath;
  const normalized = normalizePosixPath(pathValue);
  return normalized.length > 0 ? normalized : normalizePosixPath(basename(filePath));
}

function isDeclarationFile(filePath: string): boolean {
  const lowerCasePath = filePath.toLowerCase();
  return (
    lowerCasePath.endsWith(".d.ts") ||
    lowerCasePath.endsWith(".d.tsx") ||
    lowerCasePath.endsWith(".d.mts") ||
    lowerCasePath.endsWith(".d.cts")
  );
}

function getFileFamily(filePath: string): FileFamily | undefined {
  const lowerCasePath = filePath.toLowerCase();

  if (lowerCasePath.endsWith(".py")) {
    return "python";
  }

  if (
    lowerCasePath.endsWith(".ts") ||
    lowerCasePath.endsWith(".tsx") ||
    lowerCasePath.endsWith(".mts") ||
    lowerCasePath.endsWith(".cts")
  ) {
    return "typescript";
  }

  if (
    lowerCasePath.endsWith(".js") ||
    lowerCasePath.endsWith(".jsx") ||
    lowerCasePath.endsWith(".mjs") ||
    lowerCasePath.endsWith(".cjs")
  ) {
    return "javascript";
  }

  return undefined;
}

function matchesLanguageFilter(fileFamily: FileFamily | undefined, language?: ScanLanguage): boolean {
  if (fileFamily === undefined) {
    return false;
  }

  if (language === undefined) {
    return true;
  }

  if (language === "python") {
    return fileFamily === "python";
  }

  if (language === "javascript" || language === "js") {
    return fileFamily === "javascript";
  }

  return fileFamily === "typescript";
}

function derivePromptName(relativeFilePath: string, line: number, functionName?: string): string {
  const trimmedFunctionName = functionName?.trim();
  if (trimmedFunctionName !== undefined && trimmedFunctionName.length > 0) {
    return trimmedFunctionName;
  }

  const fileStem = basename(relativeFilePath).replace(/\.[^.]+$/, "");
  return `${fileStem}:${line}`;
}

function buildPromptId(relativeFilePath: string, line: number, template: string): string {
  const digest = createHash("sha1")
    .update(relativeFilePath)
    .update("\0")
    .update(String(line))
    .update("\0")
    .update(template)
    .digest("hex")
    .slice(0, 12);

  return `P-${relativeFilePath}:${line}:${digest}`;
}

function buildPromptRecord(basePath: string, candidate: PromptCandidate): PromptRecord {
  const relativeFilePath = normalizeRelativePath(basePath, candidate.file);
  const functionName = candidate.functionName?.trim();
  const template = candidate.template;

  return {
    id: buildPromptId(relativeFilePath, candidate.line, template),
    name: derivePromptName(relativeFilePath, candidate.line, functionName),
    version: "v1",
    source: {
      file: relativeFilePath,
      line: candidate.line,
      ...(functionName !== undefined && functionName.length > 0
        ? { functionName }
        : {}),
    },
    template,
    variables: extractPromptVariables(template),
  };
}

async function collectSourceFiles(rootPath: string): Promise<string[]> {
  const entries = (await readdir(rootPath, { withFileTypes: true })) as DirectoryEntry[];
  entries.sort((left, right) => compareText(left.name, right.name));

  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = resolve(rootPath, entry.name);

    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
        continue;
      }

      files.push(...(await collectSourceFiles(fullPath)));
      continue;
    }

    if (entry.isSymbolicLink()) {
      continue;
    }

    if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

function compareCandidates(left: PromptCandidate, right: PromptCandidate, basePath: string): number {
  const leftPath = normalizeRelativePath(basePath, left.file);
  const rightPath = normalizeRelativePath(basePath, right.file);

  return (
    compareText(leftPath, rightPath) ||
    left.line - right.line ||
    compareText(left.template, right.template) ||
    compareText(left.functionName ?? "", right.functionName ?? "")
  );
}

export async function scanPromptSources(rootPath: string, options?: ScanOptions): Promise<Catalog> {
  const resolvedRootPath = resolve(rootPath);
  let rootStats: {
    isDirectory(): boolean;
    isFile(): boolean;
  };

  try {
    rootStats = (await stat(resolvedRootPath)) as {
      isDirectory(): boolean;
      isFile(): boolean;
    };
  } catch {
    throw new Error(`Scan root does not exist: ${resolvedRootPath}`);
  }

  if (!rootStats.isDirectory() && !rootStats.isFile()) {
    throw new Error(`Scan root is not a file or directory: ${resolvedRootPath}`);
  }

  const basePath = rootStats.isDirectory() ? resolvedRootPath : dirname(resolvedRootPath);
  const files = rootStats.isDirectory() ? await collectSourceFiles(resolvedRootPath) : [resolvedRootPath];
  const candidates: PromptCandidate[] = [];

  for (const filePath of files) {
    if (isDeclarationFile(filePath)) {
      continue;
    }

    const fileFamily = getFileFamily(filePath);
    if (!matchesLanguageFilter(fileFamily, options?.language)) {
      continue;
    }

    const sourceText = await readFile(filePath, "utf8");
    if (fileFamily === "python") {
      candidates.push(...scanPythonSource(filePath, sourceText));
      continue;
    }

    if (fileFamily === "javascript" || fileFamily === "typescript") {
      candidates.push(...scanJavaScriptSource(filePath, sourceText));
    }
  }

  candidates.sort((left, right) => compareCandidates(left, right, basePath));

  const seen = new Set<string>();
  const records: PromptRecord[] = [];

  for (const candidate of candidates) {
    const relativeFilePath = normalizeRelativePath(basePath, candidate.file);
    const dedupeKey = `${relativeFilePath}\u0000${candidate.line}\u0000${candidate.template}`;

    if (seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    records.push(buildPromptRecord(basePath, candidate));
  }

  if (records.length === 0) {
    return createEmptyCatalog();
  }

  return validateCatalogSchema({
    version: 1,
    records,
  });
}

export { buildPromptId, buildPromptRecord, derivePromptName };
