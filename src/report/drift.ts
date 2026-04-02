import { validateCatalog, type Catalog, type PromptRecord, type PromptSource } from "../catalog/storage.js";
import {
  createDiffResponse,
  type JsonDiffChange,
  type JsonDiffPayload,
  type JsonDiffResponse,
} from "../output/json.js";

export interface DriftReportInput {
  catalog: Catalog;
  sourceCatalog: Catalog;
}

export type DriftIssueCode = "CONTENT_CHANGED" | "LOCATION_CHANGED" | "FUNCTION_CHANGED" | "SOURCE_CHANGED";

export type DriftField =
  | "name"
  | "template"
  | "variables"
  | "source.file"
  | "source.line"
  | "source.functionName"
  | "source.bindingName";

export interface DriftRecord extends PromptRecord {
  sourceKey: string;
}

type PromptSourceWithBindingName = PromptSource & {
  bindingName?: string;
};

export interface DriftChangeIssue extends JsonDiffChange<DriftRecord> {
  code: DriftIssueCode;
  message: string;
  source: PromptSource;
  fieldsChanged: DriftField[];
}

export interface DriftSummary {
  sourcePromptCount: number;
  catalogPromptCount: number;
  uniqueSourcePromptCount: number;
  uniqueCatalogPromptCount: number;
  matchedPromptCount: number;
  addedPromptCount: number;
  removedPromptCount: number;
  changedPromptCount: number;
  duplicateSourceCount: number;
  duplicateCatalogCount: number;
}

export interface DriftReportPayload extends JsonDiffPayload<DriftRecord> {
  summary: DriftSummary;
  sourcePromptCount: number;
  catalogPromptCount: number;
  uniqueSourcePromptCount: number;
  uniqueCatalogPromptCount: number;
  matchedPromptCount: number;
  duplicateSourceCount: number;
  duplicateCatalogCount: number;
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, "en", {
    numeric: true,
    sensitivity: "base",
  });
}

function compareVariableLists(left: ReadonlyArray<string>, right: ReadonlyArray<string>): number {
  return compareText(left.join("\u0000"), right.join("\u0000"));
}

function normalizeSourceAnchor(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeVariables(variables: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const value of variables) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new TypeError("Prompt variables must be non-empty strings.");
    }

    const trimmed = value.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }

  normalized.sort(compareText);
  return normalized;
}

function createExactSourceKey(source: PromptSource): string {
  const sourceWithBindingName = source as PromptSourceWithBindingName;

  return `${source.file}\u0000${source.line}\u0000${normalizeSourceAnchor(source.functionName) ?? ""}\u0000${
    normalizeSourceAnchor(sourceWithBindingName.bindingName) ?? ""
  }`;
}

function createLocationKey(source: PromptSource): string {
  return `${source.file}\u0000${source.line}`;
}

function createNameContentKey(record: PromptRecord): string {
  return `${record.name}\u0000${record.template}\u0000${normalizeVariables(record.variables).join("\u0000")}`;
}

function createContentKey(record: PromptRecord): string {
  return `${record.template}\u0000${normalizeVariables(record.variables).join("\u0000")}`;
}

function formatSourceLocation(source: PromptSource): string {
  const parts = [source.file, String(source.line)];
  const functionName = normalizeSourceAnchor(source.functionName);
  if (functionName !== undefined) {
    parts.push(functionName);
  }

  const bindingName = normalizeSourceAnchor((source as PromptSourceWithBindingName).bindingName);
  if (bindingName !== undefined) {
    parts.push(bindingName);
  }

  return parts.join(":");
}

function annotateRecord(record: PromptRecord): DriftRecord {
  return {
    ...record,
    sourceKey: formatSourceLocation(record.source),
  };
}

function compareDriftRecords(left: DriftRecord, right: DriftRecord): number {
  return (
    compareText(left.name, right.name) ||
    compareText(left.template, right.template) ||
    compareVariableLists(normalizeVariables(left.variables), normalizeVariables(right.variables)) ||
    compareText(left.sourceKey, right.sourceKey) ||
    compareText(left.id, right.id)
  );
}

function compareComparableRecords(left: PromptRecord, right: PromptRecord): boolean {
  const leftSource = left.source as PromptSourceWithBindingName;
  const rightSource = right.source as PromptSourceWithBindingName;

  return (
    left.name === right.name &&
    left.template === right.template &&
    compareVariableLists(normalizeVariables(left.variables), normalizeVariables(right.variables)) === 0 &&
    left.source.file === right.source.file &&
    left.source.line === right.source.line &&
    normalizeSourceAnchor(leftSource.functionName) === normalizeSourceAnchor(rightSource.functionName) &&
    normalizeSourceAnchor(leftSource.bindingName) === normalizeSourceAnchor(rightSource.bindingName)
  );
}

interface RecordGroup {
  key: string;
  records: DriftRecord[];
}

interface PairingResult {
  pairs: Array<{ source: DriftRecord; catalog: DriftRecord }>;
  sourceRemaining: DriftRecord[];
  catalogRemaining: DriftRecord[];
}

interface DedupeResult {
  records: DriftRecord[];
  duplicateCount: number;
}

function dedupeExactSourceRecords(records: ReadonlyArray<DriftRecord>): DedupeResult {
  const sortedRecords = [...records].sort(compareDriftRecords);
  const indexed = new Map<string, DriftRecord>();
  let duplicateCount = 0;

  for (const record of sortedRecords) {
    const key = createExactSourceKey(record.source);
    if (indexed.has(key)) {
      duplicateCount += 1;
      continue;
    }

    indexed.set(key, record);
  }

  return {
    records: [...indexed.values()],
    duplicateCount,
  };
}

function groupRecordsByKey(records: ReadonlyArray<DriftRecord>, keyFn: (record: DriftRecord) => string): RecordGroup[] {
  const groups = new Map<string, DriftRecord[]>();

  for (const record of records) {
    const key = keyFn(record);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [record]);
      continue;
    }

    group.push(record);
  }

  return [...groups.entries()]
    .map(([key, groupedRecords]) => ({
      key,
      records: groupedRecords,
    }))
    .sort((left, right) => compareText(left.key, right.key));
}

function dedupeRecordsByKey(
  records: ReadonlyArray<DriftRecord>,
  keyFn: (record: DriftRecord) => string,
): DedupeResult {
  const groups = groupRecordsByKey(records, keyFn);
  const deduped: DriftRecord[] = [];
  let duplicateCount = 0;

  for (const group of groups) {
    const sortedGroup = [...group.records].sort(compareDriftRecords);
    deduped.push(sortedGroup[0]);
    duplicateCount += sortedGroup.length - 1;
  }

  deduped.sort(compareDriftRecords);

  return {
    records: deduped,
    duplicateCount,
  };
}

function pairRecordsByKey(
  sourceRecords: ReadonlyArray<DriftRecord>,
  catalogRecords: ReadonlyArray<DriftRecord>,
  keyFn: (record: DriftRecord) => string,
): PairingResult {
  const sourceGroups = groupRecordsByKey(sourceRecords, keyFn);
  const catalogGroups = groupRecordsByKey(catalogRecords, keyFn);
  const keys = new Set<string>();

  for (const group of sourceGroups) {
    keys.add(group.key);
  }

  for (const group of catalogGroups) {
    keys.add(group.key);
  }

  const sortedKeys = [...keys].sort(compareText);
  const pairs: Array<{ source: DriftRecord; catalog: DriftRecord }> = [];
  const matchedSource = new Set<DriftRecord>();
  const matchedCatalog = new Set<DriftRecord>();

  for (const key of sortedKeys) {
    const sourceGroup = sourceGroups.find((group) => group.key === key)?.records ?? [];
    const catalogGroup = catalogGroups.find((group) => group.key === key)?.records ?? [];

    if (sourceGroup.length === 0 || catalogGroup.length === 0) {
      continue;
    }

    const sortedSourceGroup = [...sourceGroup].sort(compareDriftRecords);
    const sortedCatalogGroup = [...catalogGroup].sort(compareDriftRecords);
    const matchCount = Math.min(sortedSourceGroup.length, sortedCatalogGroup.length);

    for (let index = 0; index < matchCount; index += 1) {
      const source = sortedSourceGroup[index];
      const catalog = sortedCatalogGroup[index];
      pairs.push({ source, catalog });
      matchedSource.add(source);
      matchedCatalog.add(catalog);
    }
  }

  return {
    pairs,
    sourceRemaining: sourceRecords.filter((record) => !matchedSource.has(record)),
    catalogRemaining: catalogRecords.filter((record) => !matchedCatalog.has(record)),
  };
}

export function indexBySourceIdentity(records: ReadonlyArray<PromptRecord>): Map<string, DriftRecord> {
  const deduped = dedupeExactSourceRecords(records.map((record) => annotateRecord(record)));
  const indexed = new Map<string, DriftRecord>();

  for (const record of deduped.records) {
    indexed.set(createExactSourceKey(record.source), record);
  }

  return indexed;
}

function normalizeComparableRecord(record: PromptRecord): DriftRecord {
  return annotateRecord(record);
}

function compareChangedFields(sourceRecord: PromptRecord, catalogRecord: PromptRecord): DriftField[] {
  const fieldsChanged: DriftField[] = [];
  const sourceSource = sourceRecord.source as PromptSourceWithBindingName;
  const catalogSource = catalogRecord.source as PromptSourceWithBindingName;

  if (sourceRecord.name !== catalogRecord.name) {
    fieldsChanged.push("name");
  }

  if (sourceRecord.template !== catalogRecord.template) {
    fieldsChanged.push("template");
  }

  if (compareVariableLists(normalizeVariables(sourceRecord.variables), normalizeVariables(catalogRecord.variables)) !== 0) {
    fieldsChanged.push("variables");
  }

  if (sourceRecord.source.file !== catalogRecord.source.file) {
    fieldsChanged.push("source.file");
  }

  if (sourceRecord.source.line !== catalogRecord.source.line) {
    fieldsChanged.push("source.line");
  }

  if (normalizeSourceAnchor(sourceSource.functionName) !== normalizeSourceAnchor(catalogSource.functionName)) {
    fieldsChanged.push("source.functionName");
  }

  if (normalizeSourceAnchor(sourceSource.bindingName) !== normalizeSourceAnchor(catalogSource.bindingName)) {
    fieldsChanged.push("source.bindingName");
  }

  return fieldsChanged;
}

function buildChangeCode(fieldsChanged: ReadonlyArray<DriftField>): DriftIssueCode {
  const locationChanged = fieldsChanged.includes("source.file") || fieldsChanged.includes("source.line");
  const functionChanged = fieldsChanged.includes("source.functionName");
  const contentChanged = fieldsChanged.includes("name") || fieldsChanged.includes("template") || fieldsChanged.includes("variables");
  const contentChangedWithoutName = fieldsChanged.includes("template") || fieldsChanged.includes("variables");

  if (locationChanged) {
    return functionChanged || contentChangedWithoutName ? "SOURCE_CHANGED" : "LOCATION_CHANGED";
  }

  if (functionChanged) {
    return contentChangedWithoutName ? "SOURCE_CHANGED" : "FUNCTION_CHANGED";
  }

  return contentChanged ? "CONTENT_CHANGED" : "SOURCE_CHANGED";
}

function buildChangeMessage(
  code: DriftIssueCode,
  fieldsChanged: ReadonlyArray<DriftField>,
  sourceRecord: DriftRecord,
  catalogRecord: DriftRecord,
): string {
  const beforeLocation = formatSourceLocation(catalogRecord.source);
  const afterLocation = formatSourceLocation(sourceRecord.source);
  const fieldList = fieldsChanged.join(", ");

  if (code === "LOCATION_CHANGED") {
    return `Prompt location drifted from ${beforeLocation} to ${afterLocation}.`;
  }

  if (code === "FUNCTION_CHANGED") {
    const beforeFunctionName = catalogRecord.source.functionName ?? "<none>";
    const afterFunctionName = sourceRecord.source.functionName ?? "<none>";
    return `Prompt function name drifted from ${beforeFunctionName} to ${afterFunctionName} at ${afterLocation}.`;
  }

  if (code === "CONTENT_CHANGED") {
    return `Prompt content drifted at ${afterLocation}. Fields changed: ${fieldList}.`;
  }

  return `Prompt drifted from ${beforeLocation} to ${afterLocation}. Fields changed: ${fieldList}.`;
}

export function compareSourceRecord(
  sourceRecord: PromptRecord,
  catalogRecord: PromptRecord,
): DriftChangeIssue | undefined {
  const normalizedSourceRecord = normalizeComparableRecord(sourceRecord);
  const normalizedCatalogRecord = normalizeComparableRecord(catalogRecord);

  if (compareComparableRecords(normalizedSourceRecord, normalizedCatalogRecord)) {
    return undefined;
  }

  const fieldsChanged = compareChangedFields(normalizedSourceRecord, normalizedCatalogRecord);
  if (fieldsChanged.length === 0) {
    return undefined;
  }

  const code = buildChangeCode(fieldsChanged);

  return {
    id: normalizedSourceRecord.sourceKey,
    code,
    message: buildChangeMessage(code, fieldsChanged, normalizedSourceRecord, normalizedCatalogRecord),
    source: {
      ...normalizedSourceRecord.source,
    },
    fieldsChanged,
    before: normalizedCatalogRecord,
    after: normalizedSourceRecord,
  };
}

function buildSummary(
  sourcePromptCount: number,
  catalogPromptCount: number,
  uniqueSourcePromptCount: number,
  uniqueCatalogPromptCount: number,
  matchedPromptCount: number,
  addedPromptCount: number,
  removedPromptCount: number,
  changedPromptCount: number,
  duplicateSourceCount: number,
  duplicateCatalogCount: number,
): DriftSummary {
  return {
    sourcePromptCount,
    catalogPromptCount,
    uniqueSourcePromptCount,
    uniqueCatalogPromptCount,
    matchedPromptCount,
    addedPromptCount,
    removedPromptCount,
    changedPromptCount,
    duplicateSourceCount,
    duplicateCatalogCount,
  };
}

function compareSourceRecordsByPairing(left: DriftRecord, right: DriftRecord): number {
  return (
    compareText(left.name, right.name) ||
    compareText(left.template, right.template) ||
    compareVariableLists(normalizeVariables(left.variables), normalizeVariables(right.variables)) ||
    compareText(left.sourceKey, right.sourceKey) ||
    compareText(left.id, right.id)
  );
}

function buildExactIndex(records: ReadonlyArray<DriftRecord>): Map<string, DriftRecord> {
  const indexed = new Map<string, DriftRecord>();

  for (const record of records) {
    indexed.set(createExactSourceKey(record.source), record);
  }

  return indexed;
}

export function buildDriftReport(input: DriftReportInput): JsonDiffResponse<DriftRecord> {
  const sourceCatalog = validateCatalog(input.sourceCatalog);
  const catalog = validateCatalog(input.catalog);

  const sourcePromptCount = sourceCatalog.records.length;
  const catalogPromptCount = catalog.records.length;

  const sourceDedupe = dedupeExactSourceRecords(sourceCatalog.records.map((record) => annotateRecord(record)));
  const catalogDedupe = dedupeExactSourceRecords(catalog.records.map((record) => annotateRecord(record)));

  const uniqueSourcePromptCount = sourceDedupe.records.length;
  const uniqueCatalogPromptCount = catalogDedupe.records.length;
  const duplicateSourceCount = sourceDedupe.duplicateCount;
  const duplicateCatalogCount = catalogDedupe.duplicateCount;

  const changed: DriftChangeIssue[] = [];
  let matchedPromptCount = 0;

  const sourceExactIndex = buildExactIndex(sourceDedupe.records);
  const catalogExactIndex = buildExactIndex(catalogDedupe.records);
  const exactKeys = new Set<string>();

  for (const key of sourceExactIndex.keys()) {
    exactKeys.add(key);
  }

  for (const key of catalogExactIndex.keys()) {
    exactKeys.add(key);
  }

  const sortedExactKeys = [...exactKeys].sort(compareText);
  const sourceExactMatched = new Set<string>();
  const catalogExactMatched = new Set<string>();

  for (const key of sortedExactKeys) {
    const sourceRecord = sourceExactIndex.get(key);
    const catalogRecord = catalogExactIndex.get(key);

    if (sourceRecord === undefined || catalogRecord === undefined) {
      continue;
    }

    const issue = compareSourceRecord(sourceRecord, catalogRecord);
    if (issue !== undefined) {
      changed.push(issue);
    }

    matchedPromptCount += 1;
    sourceExactMatched.add(key);
    catalogExactMatched.add(key);
  }

  let sourceRemaining = sourceDedupe.records.filter((record) => !sourceExactMatched.has(createExactSourceKey(record.source)));
  let catalogRemaining = catalogDedupe.records.filter((record) => !catalogExactMatched.has(createExactSourceKey(record.source)));

  const locationPairing = pairRecordsByKey(sourceRemaining, catalogRemaining, (record) => createLocationKey(record.source));
  for (const pair of locationPairing.pairs) {
    const issue = compareSourceRecord(pair.source, pair.catalog);
    if (issue !== undefined) {
      changed.push(issue);
    }
  }
  matchedPromptCount += locationPairing.pairs.length;
  sourceRemaining = locationPairing.sourceRemaining;
  catalogRemaining = locationPairing.catalogRemaining;

  const nameContentPairing = pairRecordsByKey(sourceRemaining, catalogRemaining, createNameContentKey);
  for (const pair of nameContentPairing.pairs) {
    const issue = compareSourceRecord(pair.source, pair.catalog);
    if (issue !== undefined) {
      changed.push(issue);
    }
  }
  matchedPromptCount += nameContentPairing.pairs.length;
  sourceRemaining = nameContentPairing.sourceRemaining;
  catalogRemaining = nameContentPairing.catalogRemaining;

  const contentPairing = pairRecordsByKey(sourceRemaining, catalogRemaining, createContentKey);
  for (const pair of contentPairing.pairs) {
    const issue = compareSourceRecord(pair.source, pair.catalog);
    if (issue !== undefined) {
      changed.push(issue);
    }
  }
  matchedPromptCount += contentPairing.pairs.length;
  sourceRemaining = contentPairing.sourceRemaining;
  catalogRemaining = contentPairing.catalogRemaining;

  const added = sourceRemaining.slice().sort(compareSourceRecordsByPairing);
  const removed = catalogRemaining.slice().sort(compareSourceRecordsByPairing);

  const summary = buildSummary(
    sourcePromptCount,
    catalogPromptCount,
    uniqueSourcePromptCount,
    uniqueCatalogPromptCount,
    matchedPromptCount,
    added.length,
    removed.length,
    changed.length,
    duplicateSourceCount,
    duplicateCatalogCount,
  );

  return createDiffResponse({
    added,
    removed,
    changed,
    summary,
    sourcePromptCount,
    catalogPromptCount,
    uniqueSourcePromptCount,
    uniqueCatalogPromptCount,
    matchedPromptCount,
    duplicateSourceCount,
    duplicateCatalogCount,
  });
}
