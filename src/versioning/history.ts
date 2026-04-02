import { extractPromptVariables, type PromptRecord, type PromptVersion } from "../catalog/schema.js";

export interface PromptVersionEditInput {
  template: string;
  variables?: string[];
  changes?: string;
  reason?: string;
  createdAt?: string;
}

const RECORD_STRUCTURAL_KEYS = new Set([
  "id",
  "name",
  "source",
  "tags",
  "history",
  "status",
  "regressionStatus",
]);

const VERSION_CANONICAL_KEYS = new Set(["version", "template", "variables", "changes", "reason", "createdAt"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeIdentifier(value: unknown, fieldName: string): string {
  if (!isNonEmptyText(value)) {
    throw new TypeError(`Prompt ${fieldName} must be a non-empty string.`);
  }

  return value.trim();
}

function normalizeOptionalText(value: unknown, fieldName: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new TypeError(`Prompt ${fieldName} must be a string when provided.`);
  }

  return value;
}

function normalizeTemplateText(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Prompt ${fieldName} must be a non-empty string.`);
  }

  return value;
}

function normalizeStringArray(value: unknown, fieldName: string): string[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Prompt ${fieldName} must be an array of strings.`);
  }

  const seen = new Set<string>();
  const items: string[] = [];

  for (const entry of value) {
    if (!isNonEmptyText(entry)) {
      throw new TypeError(`Prompt ${fieldName} entries must be non-empty strings.`);
    }

    const normalized = entry.trim();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      items.push(normalized);
    }
  }

  return items;
}

function normalizeEditVariables(template: string, variables: string[] | undefined): string[] {
  if (variables === undefined) {
    return extractPromptVariables(template);
  }

  return normalizeStringArray(variables, "variables");
}

function normalizeVersionEntry(entry: PromptVersion): PromptVersion {
  if (!isPlainObject(entry)) {
    throw new TypeError("Prompt history entries must be objects.");
  }

  const version = normalizeIdentifier(entry.version, "history.version");
  const templateValue = entry.template ?? entry.templateText;
  const template = normalizeTemplateText(templateValue, "history.template");

  const normalized: PromptVersion = {
    ...entry,
    version,
    template,
  };

  if (entry.variables !== undefined) {
    normalized.variables = normalizeStringArray(entry.variables, "history.variables");
  }

  if (entry.changes !== undefined) {
    normalized.changes = normalizeOptionalText(entry.changes, "history.changes");
  }

  if (entry.reason !== undefined) {
    normalized.reason = normalizeOptionalText(entry.reason, "history.reason");
  }

  if (entry.createdAt !== undefined) {
    normalized.createdAt = normalizeOptionalText(entry.createdAt, "history.createdAt");
  }

  return normalized;
}

function copyHistoricalExtras(source: Record<string, unknown>, target: PromptVersion): void {
  for (const [key, value] of Object.entries(source)) {
    if (RECORD_STRUCTURAL_KEYS.has(key) || VERSION_CANONICAL_KEYS.has(key)) {
      continue;
    }

    target[key] = value;
  }
}

function createHistoricalVersionEntry(record: PromptRecord): PromptVersion {
  const historicalEntry: PromptVersion = {
    ...getCurrentPromptVersion(record),
  };

  copyHistoricalExtras(record, historicalEntry);
  return historicalEntry;
}

function normalizeVersionSnapshot(value: PromptVersion): PromptVersion {
  if (!isPlainObject(value)) {
    throw new TypeError("Prompt version values must be objects.");
  }

  const version = normalizeIdentifier(value.version, "version");
  const templateValue = value.template ?? value.templateText;
  const template = normalizeTemplateText(templateValue, "template");

  const snapshot: PromptVersion = {
    version,
    template,
  };

  if (value.variables !== undefined) {
    snapshot.variables = normalizeStringArray(value.variables, "variables");
  }

  if (value.changes !== undefined) {
    snapshot.changes = normalizeOptionalText(value.changes, "changes");
  }

  if (value.reason !== undefined) {
    snapshot.reason = normalizeOptionalText(value.reason, "reason");
  }

  if (value.createdAt !== undefined) {
    snapshot.createdAt = normalizeOptionalText(value.createdAt, "createdAt");
  }

  return snapshot;
}

export function bumpPromptVersion(version: string): string {
  const normalized = normalizeIdentifier(version, "version");
  const match = normalized.match(/^(.*?)(\d+)$/u);

  if (match === null) {
    return `${normalized}-2`;
  }

  const prefix = match[1];
  const digits = match[2];
  const nextNumber = String(Number.parseInt(digits, 10) + 1).padStart(digits.length, "0");
  return `${prefix}${nextNumber}`;
}

export function normalizeVersionHistory(history?: ReadonlyArray<PromptVersion>): PromptVersion[] {
  if (history === undefined) {
    return [];
  }

  return history.map((entry) => normalizeVersionEntry(entry));
}

export function getCurrentPromptVersion(record: PromptRecord): PromptVersion {
  if (!isPlainObject(record)) {
    throw new TypeError("Prompt records must be objects.");
  }

  const templateValue = record.template ?? record.templateText;
  const snapshot: PromptVersion = {
    version: normalizeIdentifier(record.version, "record.version"),
    template: normalizeTemplateText(templateValue, "record.template"),
    variables: normalizeStringArray(record.variables, "record.variables"),
  };

  if (record.changes !== undefined) {
    snapshot.changes = normalizeOptionalText(record.changes, "record.changes");
  }

  if (record.reason !== undefined) {
    snapshot.reason = normalizeOptionalText(record.reason, "record.reason");
  }

  if (record.createdAt !== undefined) {
    snapshot.createdAt = normalizeOptionalText(record.createdAt, "record.createdAt");
  }

  return snapshot;
}

export function appendPromptVersion(record: PromptRecord, next: PromptVersionEditInput): PromptRecord {
  if (!isPlainObject(record)) {
    throw new TypeError("Prompt records must be objects.");
  }

  if (!isPlainObject(next)) {
    throw new TypeError("Prompt edit input must be an object.");
  }

  const currentVersion = getCurrentPromptVersion(record);
  const nextTemplate = normalizeTemplateText(next.template, "edit.template");
  const nextVariables = normalizeEditVariables(nextTemplate, next.variables);
  const nextVersion = bumpPromptVersion(currentVersion.version);
  const normalizedHistory = normalizeVersionHistory(record.history);
  const historyEntry = createHistoricalVersionEntry(record);

  const updatedRecord: PromptRecord = {
    ...record,
    version: nextVersion,
    template: nextTemplate,
    variables: nextVariables,
    history: [...normalizedHistory, historyEntry],
  };

  delete updatedRecord.changes;
  delete updatedRecord.reason;
  delete updatedRecord.createdAt;

  if (next.changes !== undefined) {
    updatedRecord.changes = normalizeOptionalText(next.changes, "edit.changes");
  }

  if (next.reason !== undefined) {
    updatedRecord.reason = normalizeOptionalText(next.reason, "edit.reason");
  }

  if (next.createdAt !== undefined) {
    updatedRecord.createdAt = normalizeOptionalText(next.createdAt, "edit.createdAt");
  }

  return updatedRecord;
}

export function normalizeCurrentPromptVersion(record: PromptRecord): PromptVersion {
  return normalizeVersionSnapshot(getCurrentPromptVersion(record));
}
