import { validateCatalog, type Catalog, type PromptRecord, type PromptSource } from "../catalog/storage.js";
import {
  createHealthResponse,
  type JsonHealthPayload,
  type JsonHealthProblem,
  type JsonHealthResponse,
} from "../output/json.js";
import { diffPromptVersions, type PromptVersionDiffSummary } from "../versioning/diff.js";
import { getCurrentPromptVersion, normalizeVersionHistory } from "../versioning/history.js";

export const DEFAULT_RECENT_CHANGE_LIMIT = 5;

export interface HealthCoverageInput {
  coveredPromptCount: number;
  totalPromptCount: number;
  coveragePercent?: number;
}

export interface HealthReportInput {
  catalog: Catalog;
  checkedAt?: string;
  recentChangeLimit?: number;
  coverage?: HealthCoverageInput;
}

export interface HealthVersionDistributionEntry {
  version: string;
  count: number;
}

export interface HealthRecentChange {
  id: string;
  name: string;
  version: string;
  previousVersion: string;
  source: PromptSource;
  changedFields: string[];
  createdAt?: string;
  [key: string]: unknown;
}

export interface HealthCoveragePayload {
  source: "provided" | "unavailable";
  coveredPromptCount?: number;
  totalPromptCount?: number;
  coveragePercent?: number;
}

export interface HealthReportPayload extends JsonHealthPayload {
  checkedAt?: string;
  totalPromptCount: number;
  versionDistribution: HealthVersionDistributionEntry[];
  recentChangeWindow: number;
  recentChanges: HealthRecentChange[];
  coverage: HealthCoveragePayload;
}

const RECENT_CHANGE_FIELDS: readonly (keyof PromptVersionDiffSummary["added"])[] = [
  "template",
  "variables",
  "changes",
  "reason",
  "createdAt",
];

function compareText(left: string, right: string): number {
  return left.localeCompare(right, "en", {
    numeric: true,
    sensitivity: "base",
  });
}

function compareNumbersDescending(left: number, right: number): number {
  return right - left;
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function normalizeRecentChangeLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return DEFAULT_RECENT_CHANGE_LIMIT;
  }

  if (!isNonNegativeInteger(limit)) {
    throw new TypeError("Recent change limit must be a non-negative integer.");
  }

  return limit;
}

function normalizeCoveragePercent(value: number | undefined, covered: number, total: number): number | undefined {
  if (value !== undefined) {
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError("Coverage percent must be a finite, non-negative number.");
    }

    return value;
  }

  if (total === 0) {
    return undefined;
  }

  return Math.round((covered / total) * 10000) / 100;
}

function normalizeCoverageInput(coverage: HealthCoverageInput | undefined): HealthCoveragePayload {
  if (coverage === undefined) {
    return {
      source: "unavailable",
    };
  }

  if (!Number.isFinite(coverage.coveredPromptCount) || !isNonNegativeInteger(coverage.coveredPromptCount)) {
    throw new TypeError("Coverage coveredPromptCount must be a non-negative integer.");
  }

  if (!Number.isFinite(coverage.totalPromptCount) || !isNonNegativeInteger(coverage.totalPromptCount)) {
    throw new TypeError("Coverage totalPromptCount must be a non-negative integer.");
  }

  const coveragePercent = normalizeCoveragePercent(
    coverage.coveragePercent,
    coverage.coveredPromptCount,
    coverage.totalPromptCount,
  );

  return {
    source: "provided",
    coveredPromptCount: coverage.coveredPromptCount,
    totalPromptCount: coverage.totalPromptCount,
    ...(coveragePercent !== undefined ? { coveragePercent } : {}),
  };
}

function collectChangedFields(summary: PromptVersionDiffSummary): string[] {
  const changedFields: string[] = [];

  for (const field of RECENT_CHANGE_FIELDS) {
    if (
      Object.hasOwn(summary.added, field) ||
      Object.hasOwn(summary.removed, field) ||
      Object.hasOwn(summary.changed, field)
    ) {
      changedFields.push(field);
    }
  }

  return changedFields;
}

function getRecordCreatedAt(record: PromptRecord): string | undefined {
  const createdAt = (record as Record<string, unknown>).createdAt;
  if (typeof createdAt !== "string" || createdAt.trim().length === 0) {
    return undefined;
  }

  return createdAt;
}

function getRecentChangeTimestamp(record: PromptRecord): number | undefined {
  const currentCreatedAt = getRecordCreatedAt(record);
  if (currentCreatedAt !== undefined) {
    const parsedCurrentCreatedAt = Date.parse(currentCreatedAt);
    if (Number.isFinite(parsedCurrentCreatedAt)) {
      return parsedCurrentCreatedAt;
    }
  }

  const normalizedHistory = normalizeVersionHistory(record.history);
  const lastHistoryEntry = normalizedHistory[normalizedHistory.length - 1];
  if (lastHistoryEntry?.createdAt !== undefined) {
    const parsedHistoryCreatedAt = Date.parse(lastHistoryEntry.createdAt);
    if (Number.isFinite(parsedHistoryCreatedAt)) {
      return parsedHistoryCreatedAt;
    }
  }

  return undefined;
}

function compareRecentChangeRecords(left: PromptRecord, right: PromptRecord): number {
  const leftTimestamp = getRecentChangeTimestamp(left);
  const rightTimestamp = getRecentChangeTimestamp(right);

  if (leftTimestamp !== rightTimestamp) {
    if (leftTimestamp === undefined) {
      return 1;
    }

    if (rightTimestamp === undefined) {
      return -1;
    }

    return compareNumbersDescending(leftTimestamp, rightTimestamp);
  }

  const versionComparison = compareText(right.version, left.version);
  if (versionComparison !== 0) {
    return versionComparison;
  }

  return (
    compareText(left.id, right.id) ||
    compareText(left.name, right.name) ||
    compareText(left.source.file, right.source.file) ||
    left.source.line - right.source.line ||
    compareText(left.source.functionName ?? "", right.source.functionName ?? "")
  );
}

function buildRecentChangeSummary(record: PromptRecord): HealthRecentChange | undefined {
  const normalizedHistory = normalizeVersionHistory(record.history);
  if (normalizedHistory.length === 0) {
    return undefined;
  }

  const previousVersion = normalizedHistory[normalizedHistory.length - 1];
  const currentVersion = getCurrentPromptVersion(record);
  const diff = diffPromptVersions(currentVersion, previousVersion);
  const changedFields = collectChangedFields(diff);

  if (changedFields.length === 0) {
    return undefined;
  }

  const createdAt = getRecordCreatedAt(record) ?? previousVersion.createdAt;

  return {
    id: record.id,
    name: record.name,
    version: currentVersion.version,
    previousVersion: previousVersion.version,
    source: {
      ...record.source,
    },
    changedFields,
    ...(createdAt !== undefined ? { createdAt } : {}),
  };
}

export function summarizeVersionDistribution(records: ReadonlyArray<PromptRecord>): HealthVersionDistributionEntry[] {
  const counts = new Map<string, number>();

  for (const record of records) {
    counts.set(record.version, (counts.get(record.version) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((left, right) => compareText(left[0], right[0]))
    .map(([version, count]) => ({
      version,
      count,
    }));
}

export function collectRecentChanges(
  records: ReadonlyArray<PromptRecord>,
  recentChangeLimit: number,
): HealthRecentChange[] {
  if (!isNonNegativeInteger(recentChangeLimit)) {
    throw new TypeError("Recent change limit must be a non-negative integer.");
  }

  const recentChangeCandidates: Array<{ record: PromptRecord; summary: HealthRecentChange }> = [];

  for (const record of records) {
    const summary = buildRecentChangeSummary(record);
    if (summary !== undefined) {
      recentChangeCandidates.push({
        record,
        summary,
      });
    }
  }

  recentChangeCandidates.sort((left, right) => compareRecentChangeRecords(left.record, right.record));

  return recentChangeCandidates
    .slice(0, recentChangeLimit)
    .map((candidate) => candidate.summary);
}

function buildHealthProblems(totalPromptCount: number): JsonHealthProblem[] {
  if (totalPromptCount > 0) {
    return [];
  }

  return [
    {
      code: "EMPTY_CATALOG",
      message: "Catalog contains no prompt records.",
    },
  ];
}

function deriveHealthStatus(problems: JsonHealthProblem[]): "healthy" | "warn" {
  return problems.length > 0 ? "warn" : "healthy";
}

export function buildHealthReport(input: HealthReportInput): JsonHealthResponse {
  const catalog = validateCatalog(input.catalog);
  const totalPromptCount = catalog.records.length;
  const recentChangeWindow = normalizeRecentChangeLimit(input.recentChangeLimit);
  const problems = buildHealthProblems(totalPromptCount);
  const coverage = normalizeCoverageInput(input.coverage);

  return createHealthResponse({
    status: deriveHealthStatus(problems),
    problems,
    totalPromptCount,
    versionDistribution: summarizeVersionDistribution(catalog.records),
    recentChangeWindow,
    recentChanges: collectRecentChanges(catalog.records, recentChangeWindow),
    coverage,
    ...(input.checkedAt !== undefined ? { checkedAt: input.checkedAt } : {}),
  });
}
