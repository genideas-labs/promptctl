import type { PromptRecord, PromptVersion } from "../catalog/schema.js";
import type { JsonSerializable } from "../output/serialize.js";

export type PromptVersionField = "template" | "variables" | "changes" | "reason" | "createdAt";

export interface PromptVersionDiffChange {
  id: PromptVersionField;
  before?: JsonSerializable;
  after?: JsonSerializable;
}

export interface PromptVersionDiffSummary {
  currentVersion: string;
  priorVersion: string;
  added: Record<string, JsonSerializable>;
  removed: Record<string, JsonSerializable>;
  changed: Record<string, { before: JsonSerializable; after: JsonSerializable }>;
}

export interface PromptVersionDiffPayload {
  currentVersion: PromptVersion;
  priorVersion: PromptVersion;
  added: PromptVersionDiffChange[];
  removed: PromptVersionDiffChange[];
  changed: PromptVersionDiffChange[];
}

const DIFF_FIELDS: readonly PromptVersionField[] = ["template", "variables", "changes", "reason", "createdAt"];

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

function isJsonEqual(left: JsonSerializable, right: JsonSerializable): boolean {
  if (left === right) {
    return true;
  }

  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }

  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false;
    }

    for (let index = 0; index < left.length; index += 1) {
      if (!isJsonEqual(left[index], right[index])) {
        return false;
      }
    }

    return true;
  }

  if (!isPlainObject(left) || !isPlainObject(right)) {
    return false;
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) {
      return false;
    }

    if (!isJsonEqual(left[key] as JsonSerializable, right[key] as JsonSerializable)) {
      return false;
    }
  }

  return true;
}

function normalizeVersionSnapshot(
  value: PromptVersion,
  options?: {
    requireVariables?: boolean;
  },
): PromptVersion {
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
  } else if (options?.requireVariables === true) {
    throw new TypeError("Prompt current versions must include variables.");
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

function toAddedChangeItems(values: Record<string, JsonSerializable>): PromptVersionDiffChange[] {
  return Object.entries(values).map(([id, after]) => ({
    id: id as PromptVersionField,
    after,
  }));
}

function toRemovedChangeItems(values: Record<string, JsonSerializable>): PromptVersionDiffChange[] {
  return Object.entries(values).map(([id, before]) => ({
    id: id as PromptVersionField,
    before,
  }));
}

function toChangedChangeItems(
  values: Record<string, { before: JsonSerializable; after: JsonSerializable }>,
): PromptVersionDiffChange[] {
  return Object.entries(values).map(([id, value]) => ({
    id: id as PromptVersionField,
    before: value.before,
    after: value.after,
  }));
}

export function normalizePromptVersionForDiff(value: PromptVersion): PromptVersion {
  return normalizeVersionSnapshot(value);
}

export function diffPromptVersions(
  current: PromptVersion | PromptRecord,
  prior: PromptVersion,
): PromptVersionDiffSummary {
  const currentVersion = normalizeVersionSnapshot(current as PromptVersion, { requireVariables: true });
  const priorVersion = normalizeVersionSnapshot(prior);

  if (currentVersion.version === priorVersion.version) {
    return {
      currentVersion: currentVersion.version,
      priorVersion: priorVersion.version,
      added: {},
      removed: {},
      changed: {},
    };
  }

  const added: Record<string, JsonSerializable> = {};
  const removed: Record<string, JsonSerializable> = {};
  const changed: Record<string, { before: JsonSerializable; after: JsonSerializable }> = {};

  for (const field of DIFF_FIELDS) {
    const hasCurrent = Object.hasOwn(currentVersion, field);
    const hasPrior = Object.hasOwn(priorVersion, field);

    if (!hasCurrent && !hasPrior) {
      continue;
    }

    const currentValue = currentVersion[field];
    const priorValue = priorVersion[field];

    if (hasCurrent && !hasPrior) {
      added[field] = currentValue as JsonSerializable;
      continue;
    }

    if (!hasCurrent && hasPrior) {
      removed[field] = priorValue as JsonSerializable;
      continue;
    }

    if (!isJsonEqual(currentValue as JsonSerializable, priorValue as JsonSerializable)) {
      changed[field] = {
        before: priorValue as JsonSerializable,
        after: currentValue as JsonSerializable,
      };
    }
  }

  return {
    currentVersion: currentVersion.version,
    priorVersion: priorVersion.version,
    added,
    removed,
    changed,
  };
}

export function buildPromptVersionDiffResponse(
  current: PromptVersion | PromptRecord,
  prior: PromptVersion,
): PromptVersionDiffPayload {
  const currentVersion = normalizeVersionSnapshot(current as PromptVersion, { requireVariables: true });
  const priorVersion = normalizeVersionSnapshot(prior);
  const summary = diffPromptVersions(currentVersion, priorVersion);

  return {
    currentVersion,
    priorVersion,
    added: toAddedChangeItems(summary.added),
    removed: toRemovedChangeItems(summary.removed),
    changed: toChangedChangeItems(summary.changed),
  };
}
