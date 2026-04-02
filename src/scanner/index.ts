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
  existingCatalog?: Catalog;
}

export interface PromptCandidate {
  file: string;
  line: number;
  functionName?: string;
  bindingName?: string;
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

function buildPromptId(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence <= 0) {
    throw new TypeError("Prompt id sequence must be a positive integer.");
  }

  return `P-${String(sequence).padStart(3, "0")}`;
}

function normalizePromptAnchor(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed.length === 0) {
    return undefined;
  }

  return trimmed;
}

function createPromptSourceKey(
  relativeFilePath: string,
  functionName: string | undefined,
  bindingName: string | undefined,
): string {
  return `${relativeFilePath}\u0000${functionName ?? ""}\u0000${bindingName ?? ""}`;
}

function createLegacyPromptSourceKey(relativeFilePath: string, functionName: string | undefined): string {
  return `${relativeFilePath}\u0000${functionName ?? ""}`;
}

function buildPromptIdAllocator(basePath: string, existingCatalog?: Catalog): (candidate: PromptCandidate) => string {
  const idsBySourceKey = new Map<string, string[]>();
  const legacyIdsBySourceKey = new Map<string, string[]>();
  const usedIds = new Set<string>();
  let nextSequence = 1;

  if (existingCatalog !== undefined) {
    for (const record of existingCatalog.records) {
      const relativeFilePath = normalizeRelativePath(basePath, record.source.file);
      const source = record.source as PromptRecord["source"] & { bindingName?: string };
      const functionName = normalizePromptAnchor(source.functionName);
      const bindingName = normalizePromptAnchor(source.bindingName);
      const sourceKey = createPromptSourceKey(relativeFilePath, functionName, bindingName);
      const id = record.id.trim();
      if (id.length === 0) {
        continue;
      }

      const bucket = idsBySourceKey.get(sourceKey);
      if (bucket === undefined) {
        idsBySourceKey.set(sourceKey, [id]);
      } else {
        bucket.push(id);
      }

      if (bindingName === undefined) {
        const legacySourceKey = createLegacyPromptSourceKey(relativeFilePath, functionName);
        const legacyBucket = legacyIdsBySourceKey.get(legacySourceKey);
        if (legacyBucket === undefined) {
          legacyIdsBySourceKey.set(legacySourceKey, [id]);
        } else {
          legacyBucket.push(id);
        }
      }

      usedIds.add(id);
    }

    for (const bucket of idsBySourceKey.values()) {
      bucket.sort(compareText);
    }

    for (const bucket of legacyIdsBySourceKey.values()) {
      bucket.sort(compareText);
    }
  }

  function allocateFreshId(): string {
    let candidateId = buildPromptId(nextSequence);
    while (usedIds.has(candidateId)) {
      nextSequence += 1;
      candidateId = buildPromptId(nextSequence);
    }

    usedIds.add(candidateId);
    nextSequence += 1;
    return candidateId;
  }

  return (candidate: PromptCandidate) => {
    const relativeFilePath = normalizeRelativePath(basePath, candidate.file);
    const functionName = normalizePromptAnchor(candidate.functionName);
    const bindingName = normalizePromptAnchor(candidate.bindingName);
    const sourceKey = createPromptSourceKey(relativeFilePath, functionName, bindingName);
    const exactBucket = idsBySourceKey.get(sourceKey);

    if (exactBucket !== undefined) {
      const existingId = exactBucket.shift();
      if (existingId !== undefined) {
        usedIds.add(existingId);
        return existingId;
      }
    }

    if (bindingName !== undefined) {
      const legacySourceKey = createLegacyPromptSourceKey(relativeFilePath, functionName);
      const legacyBucket = legacyIdsBySourceKey.get(legacySourceKey);
      if (legacyBucket !== undefined) {
        const existingId = legacyBucket.shift();
        if (existingId !== undefined) {
          usedIds.add(existingId);
          return existingId;
        }
      }
    }

    return allocateFreshId();
  };
}

function buildPromptRecord(basePath: string, candidate: PromptCandidate, id: string): PromptRecord {
  const relativeFilePath = normalizeRelativePath(basePath, candidate.file);
  const functionName = candidate.functionName?.trim();
  const bindingName = normalizePromptAnchor(candidate.bindingName);
  const template = candidate.template;
  const source: PromptRecord["source"] & { bindingName?: string } = {
    file: relativeFilePath,
    line: candidate.line,
    ...(functionName !== undefined && functionName.length > 0
      ? { functionName }
      : {}),
    ...(bindingName !== undefined
      ? { bindingName }
      : {}),
  };

  return {
    id,
    name: derivePromptName(relativeFilePath, candidate.line, functionName),
    version: "v1",
    source,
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
    compareText(left.functionName ?? "", right.functionName ?? "") ||
    compareText(left.bindingName ?? "", right.bindingName ?? "") ||
    left.line - right.line ||
    compareText(left.template, right.template)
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
  const assignPromptId = buildPromptIdAllocator(basePath, options?.existingCatalog);

  const seen = new Set<string>();
  const records: PromptRecord[] = [];

  for (const candidate of candidates) {
    const relativeFilePath = normalizeRelativePath(basePath, candidate.file);
    const dedupeKey = `${relativeFilePath}\u0000${candidate.line}\u0000${candidate.template}`;

    if (seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    records.push(buildPromptRecord(basePath, candidate, assignPromptId(candidate)));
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
