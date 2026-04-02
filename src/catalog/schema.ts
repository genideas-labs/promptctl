export type PromptTag = string;
export type PromptStatus = string;
export type RegressionStatus = string;

export interface PromptSource {
  file: string;
  line: number;
  functionName?: string;
}

export interface PromptVersion {
  version: string;
  template: string;
  variables?: string[];
  changes?: string;
  reason?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface PromptRecord {
  id: string;
  name: string;
  version: string;
  source: PromptSource;
  template: string;
  variables: string[];
  tags?: PromptTag[];
  history?: PromptVersion[];
  status?: PromptStatus;
  regressionStatus?: RegressionStatus;
  [key: string]: unknown;
}

export interface Catalog {
  version: number;
  records: PromptRecord[];
  [key: string]: unknown;
}

export const CATALOG_SCHEMA_VERSION = 1;

export function createEmptyCatalog(): Catalog {
  return {
    version: CATALOG_SCHEMA_VERSION,
    records: [],
  };
}

class CatalogValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CatalogValidationError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeIdentifier(value: unknown, fieldName: string): string {
  if (!isNonEmptyText(value)) {
    throw new CatalogValidationError(`Catalog ${fieldName} must be a non-empty string.`);
  }

  return value.trim();
}

function normalizeOptionalIdentifier(value: unknown, fieldName: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (!isNonEmptyText(value)) {
    throw new CatalogValidationError(`Catalog ${fieldName} must be a non-empty string when provided.`);
  }

  return value.trim();
}

function normalizeOptionalText(value: unknown, fieldName: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new CatalogValidationError(`Catalog ${fieldName} must be a string when provided.`);
  }

  return value;
}

function normalizePositiveInteger(value: unknown, fieldName: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new CatalogValidationError(`Catalog ${fieldName} must be a positive integer.`);
  }

  return value;
}

function normalizeStringArray(value: unknown, fieldName: string): string[] {
  if (!Array.isArray(value)) {
    throw new CatalogValidationError(`Catalog ${fieldName} must be an array of strings.`);
  }

  const seen = new Set<string>();
  const items: string[] = [];

  for (const entry of value) {
    if (!isNonEmptyText(entry)) {
      throw new CatalogValidationError(`Catalog ${fieldName} entries must be non-empty strings.`);
    }

    const normalized = entry.trim();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      items.push(normalized);
    }
  }

  return items;
}

function normalizeTemplateText(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CatalogValidationError(`Catalog ${fieldName} must be a non-empty string.`);
  }

  return value;
}

function normalizePromptSource(value: unknown): PromptSource {
  if (!isPlainObject(value)) {
    throw new CatalogValidationError("Catalog source must be an object.");
  }

  const file = normalizeIdentifier(value.file, "source.file");
  const line = normalizePositiveInteger(value.line, "source.line");
  const functionName = normalizeOptionalIdentifier(value.functionName, "source.functionName");

  const source: PromptSource & Record<string, unknown> = {
    ...value,
    file,
    line,
  };

  if (functionName !== undefined) {
    source.functionName = functionName;
  }

  return source;
}

function normalizePromptVersion(value: unknown): PromptVersion {
  if (!isPlainObject(value)) {
    throw new CatalogValidationError("Catalog history entries must be objects.");
  }

  const version = normalizeIdentifier(value.version, "history.version");
  const templateValue = value.template ?? value.templateText;
  const template = normalizeTemplateText(templateValue, "history.template");

  const normalized: PromptVersion = {
    ...value,
    version,
    template,
  };

  if (value.variables !== undefined) {
    normalized.variables = normalizeStringArray(value.variables, "history.variables");
  }

  if (value.changes !== undefined) {
    normalized.changes = normalizeOptionalText(value.changes, "history.changes");
  }

  if (value.reason !== undefined) {
    normalized.reason = normalizeOptionalText(value.reason, "history.reason");
  }

  if (value.createdAt !== undefined) {
    normalized.createdAt = normalizeOptionalText(value.createdAt, "history.createdAt");
  }

  return normalized;
}

function normalizePromptTags(value: unknown): PromptTag[] {
  return normalizeStringArray(value, "tags");
}

function normalizePromptRecord(value: unknown): PromptRecord {
  if (!isPlainObject(value)) {
    throw new CatalogValidationError("Catalog records must be objects.");
  }

  const id = normalizeIdentifier(value.id, "record.id");
  const name = normalizeIdentifier(value.name, "record.name");
  const version = normalizeIdentifier(value.version, "record.version");
  const source = normalizePromptSource(value.source);
  const templateValue = value.template ?? value.templateText;
  const template = normalizeTemplateText(templateValue, "record.template");
  const variables = normalizeStringArray(value.variables, "record.variables");

  const normalized: PromptRecord = {
    ...value,
    id,
    name,
    version,
    source,
    template,
    variables,
  };

  if (value.tags !== undefined) {
    normalized.tags = normalizePromptTags(value.tags);
  }

  if (value.history !== undefined) {
    if (!Array.isArray(value.history)) {
      throw new CatalogValidationError("Catalog history must be an array of prompt versions.");
    }

    normalized.history = value.history.map((entry) => normalizePromptVersion(entry));
  }

  if (value.status !== undefined) {
    normalized.status = normalizeIdentifier(value.status, "record.status");
  }

  if (value.regressionStatus !== undefined) {
    normalized.regressionStatus = normalizeIdentifier(value.regressionStatus, "record.regressionStatus");
  }

  return normalized;
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, "en", {
    numeric: true,
    sensitivity: "base",
  });
}

function comparePromptRecords(left: PromptRecord, right: PromptRecord): number {
  return (
    compareText(left.id, right.id) ||
    compareText(left.version, right.version) ||
    compareText(left.name, right.name) ||
    compareText(left.source.file, right.source.file) ||
    left.source.line - right.source.line ||
    compareText(left.source.functionName ?? "", right.source.functionName ?? "")
  );
}

export function extractPromptVariables(template: string): string[] {
  if (template.length === 0) {
    return [];
  }

  const variables: string[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < template.length; index += 1) {
    const current = template[index];
    const next = template[index + 1];

    if (current === "$" && next === "{") {
      const end = template.indexOf("}", index + 2);
      if (end !== -1) {
        const candidate = template.slice(index + 2, end).trim();
        if (/^[^\s{}]+$/.test(candidate) && !seen.has(candidate)) {
          seen.add(candidate);
          variables.push(candidate);
        }
      }
      continue;
    }

    if (current === "{" && next === "{") {
      const end = template.indexOf("}}", index + 2);
      if (end !== -1) {
        const candidate = template.slice(index + 2, end).trim();
        if (/^[^\s{}]+$/.test(candidate) && !seen.has(candidate)) {
          seen.add(candidate);
          variables.push(candidate);
        }
      }
      continue;
    }

    if (current === "{") {
      const end = template.indexOf("}", index + 1);
      if (end !== -1) {
        const candidate = template.slice(index + 1, end).trim();
        if (/^[^\s{}]+$/.test(candidate) && !seen.has(candidate)) {
          seen.add(candidate);
          variables.push(candidate);
        }
      }
    }
  }

  return variables;
}

export function validateCatalog(input: unknown): Catalog {
  if (!isPlainObject(input)) {
    throw new CatalogValidationError("Catalog must be an object.");
  }

  const version = normalizePositiveInteger(input.version, "version");
  if (!Array.isArray(input.records)) {
    throw new CatalogValidationError("Catalog records must be an array.");
  }

  const seenIds = new Set<string>();
  const records = input.records.map((record) => {
    const normalizedRecord = normalizePromptRecord(record);
    if (seenIds.has(normalizedRecord.id)) {
      throw new CatalogValidationError(`Catalog record ids must be unique: ${normalizedRecord.id}`);
    }
    seenIds.add(normalizedRecord.id);
    return normalizedRecord;
  });

  records.sort(comparePromptRecords);

  return {
    ...input,
    version,
    records,
  };
}
