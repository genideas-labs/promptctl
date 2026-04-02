// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { mkdir, readFile, writeFile } from "node:fs/promises";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { dirname, resolve } from "node:path";

import { assertJsonSerializable, serializeJson, type JsonSerializable } from "../output/serialize.js";

declare const Bun:
  | {
      file(path: string): {
        exists(): Promise<boolean>;
        text(): Promise<string>;
      };
      write(path: string, data: string): Promise<unknown>;
    }
  | undefined;

export type RegressionStatus = "PASS" | "DRIFT" | "FAIL";

export interface RegressionSnapshot {
  promptId: string;
  expected: readonly unknown[];
  fixtures?: readonly unknown[];
  status?: RegressionStatus;
  promptName?: string;
  promptVersion?: string;
  [key: string]: unknown;
}

export interface RegressionComparisonResult {
  comparable: boolean;
  equal: boolean;
  path?: string;
  message?: string;
  expected?: JsonSerializable;
  actual?: JsonSerializable;
}

class RegressionSnapshotValidationError extends TypeError {
  public readonly path?: string;

  public constructor(message: string, path?: string) {
    super(message);
    this.name = "RegressionSnapshotValidationError";
    this.path = path;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRegressionStatus(value: unknown): value is RegressionStatus {
  return value === "PASS" || value === "DRIFT" || value === "FAIL";
}

function normalizeIdentifier(value: unknown, fieldName: string): string {
  if (!isNonEmptyText(value)) {
    throw new RegressionSnapshotValidationError(`Regression ${fieldName} must be a non-empty string.`);
  }

  return value.trim();
}

function normalizeOptionalText(value: unknown, fieldName: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new RegressionSnapshotValidationError(`Regression ${fieldName} must be a string when provided.`);
  }

  return value;
}

function normalizeRegressionStatusField(value: unknown, fieldName: string): RegressionStatus {
  if (typeof value !== "string") {
    throw new RegressionSnapshotValidationError(`Regression ${fieldName} must be one of PASS, DRIFT, or FAIL.`);
  }

  const normalized = value.trim();
  if (!isRegressionStatus(normalized)) {
    throw new RegressionSnapshotValidationError(`Regression ${fieldName} must be one of PASS, DRIFT, or FAIL.`);
  }

  return normalized;
}

function isSimpleKey(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key);
}

function formatObjectPath(path: string, key: string): string {
  if (isSimpleKey(key)) {
    return `${path}.${key}`;
  }

  return `${path}[${JSON.stringify(key)}]`;
}

function createComparisonError(message: string, path?: string): RegressionSnapshotValidationError {
  return new RegressionSnapshotValidationError(message, path);
}

function normalizeJsonValue(
  value: unknown,
  path: string,
  ancestors: WeakSet<object>,
): JsonSerializable {
  const valueType = typeof value;

  if (value === null || valueType === "string" || valueType === "boolean") {
    return value as JsonSerializable;
  }

  if (valueType === "number") {
    if (!Number.isFinite(value)) {
      throw createComparisonError(`Regression snapshot cannot serialize non-finite number at ${path}.`, path);
    }

    return value as JsonSerializable;
  }

  if (valueType === "undefined") {
    throw createComparisonError(`Regression snapshot cannot serialize undefined at ${path}.`, path);
  }

  if (valueType === "bigint") {
    throw createComparisonError(`Regression snapshot cannot serialize bigint at ${path}.`, path);
  }

  if (valueType === "symbol") {
    throw createComparisonError(`Regression snapshot cannot serialize symbol at ${path}.`, path);
  }

  if (valueType === "function") {
    throw createComparisonError(`Regression snapshot cannot serialize function at ${path}.`, path);
  }

  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw createComparisonError(`Regression snapshot cannot serialize non-plain object at ${path}.`, path);
  }

  if (ancestors.has(value)) {
    throw createComparisonError(`Regression snapshot cannot serialize circular reference at ${path}.`, path);
  }

  ancestors.add(value);
  try {
    const symbolKeys = Object.getOwnPropertySymbols(value);
    if (symbolKeys.length > 0) {
      throw createComparisonError(`Regression snapshot cannot serialize symbol-keyed properties at ${path}.`, path);
    }

    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          throw createComparisonError(`Regression snapshot cannot serialize sparse array at ${path}[${index}].`, path);
        }
      }

      const ownKeys = Object.keys(value);
      if (ownKeys.length !== value.length) {
        throw createComparisonError(`Regression snapshot cannot serialize extended array at ${path}.`, path);
      }

      const normalizedArray: JsonSerializable[] = [];
      for (let index = 0; index < value.length; index += 1) {
        normalizedArray.push(normalizeJsonValue(value[index], `${path}[${index}]`, ancestors));
      }

      return normalizedArray;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw createComparisonError(`Regression snapshot cannot serialize non-plain object at ${path}.`, path);
    }

    const normalized: Record<string, JsonSerializable> = {};
    for (const key of Object.keys(value)) {
      normalized[key] = normalizeJsonValue(value[key], formatObjectPath(path, key), ancestors);
    }

    return normalized;
  } finally {
    ancestors.delete(value);
  }
}

interface ComparisonOutcome {
  equal: boolean;
  path?: string;
  message?: string;
}

function describeJsonValueType(value: JsonSerializable): string {
  if (value === null) {
    return "null";
  }

  if (Array.isArray(value)) {
    return "array";
  }

  return typeof value;
}

function compareNormalizedValues(
  expected: JsonSerializable,
  actual: JsonSerializable,
  path: string,
): ComparisonOutcome {
  if (expected === actual) {
    return { equal: true };
  }

  const expectedIsArray = Array.isArray(expected);
  const actualIsArray = Array.isArray(actual);

  if (expectedIsArray || actualIsArray) {
    if (expectedIsArray !== actualIsArray) {
      return {
        equal: false,
        path,
        message: `Type mismatch at ${path}: expected ${describeJsonValueType(expected)}, received ${describeJsonValueType(actual)}.`,
      };
    }

    const expectedArray = expected as JsonSerializable[];
    const actualArray = actual as JsonSerializable[];

    if (expectedArray.length !== actualArray.length) {
      return {
        equal: false,
        path,
        message: `Array length mismatch at ${path}: expected ${expectedArray.length}, received ${actualArray.length}.`,
      };
    }

    for (let index = 0; index < expectedArray.length; index += 1) {
      const nested = compareNormalizedValues(expectedArray[index], actualArray[index], `${path}[${index}]`);
      if (!nested.equal) {
        return nested;
      }
    }

    return { equal: true };
  }

  const expectedIsObject = isPlainObject(expected);
  const actualIsObject = isPlainObject(actual);

  if (expectedIsObject || actualIsObject) {
    if (!expectedIsObject || !actualIsObject) {
      return {
        equal: false,
        path,
        message: `Type mismatch at ${path}: expected ${describeJsonValueType(expected)}, received ${describeJsonValueType(actual)}.`,
      };
    }

    const expectedObject = expected as Record<string, JsonSerializable>;
    const actualObject = actual as Record<string, JsonSerializable>;
    const expectedKeys = Object.keys(expectedObject);
    const actualKeys = Object.keys(actualObject);

    for (const key of expectedKeys) {
      if (!Object.hasOwn(actualObject, key)) {
        return {
          equal: false,
          path: formatObjectPath(path, key),
          message: `Missing property at ${formatObjectPath(path, key)}.`,
        };
      }

      const nested = compareNormalizedValues(expectedObject[key], actualObject[key], formatObjectPath(path, key));
      if (!nested.equal) {
        return nested;
      }
    }

    for (const key of actualKeys) {
      if (!Object.hasOwn(expectedObject, key)) {
        return {
          equal: false,
          path: formatObjectPath(path, key),
          message: `Unexpected property at ${formatObjectPath(path, key)}.`,
        };
      }
    }

    return { equal: true };
  }

  return {
    equal: false,
    path,
    message: `Value mismatch at ${path}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}.`,
  };
}

function formatValidationMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function resolveSnapshotPath(filePath: string): string {
  return resolve(filePath);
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

function normalizeRegressionSnapshotArray(value: unknown, fieldName: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new RegressionSnapshotValidationError(`Regression ${fieldName} must be an array.`);
  }

  const normalized: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    normalized.push(normalizeJsonValue(value[index], `$.${fieldName}[${index}]`, new WeakSet<object>()));
  }

  return normalized;
}

function normalizeRegressionSnapshotInput(input: RegressionSnapshot): RegressionSnapshot {
  if (!isPlainObject(input)) {
    throw new RegressionSnapshotValidationError("Regression snapshot must be an object.");
  }

  const promptId = normalizeIdentifier(input.promptId, "promptId");
  const expectedSource = input.expected ?? input.baseline ?? input.snapshots ?? input.outputs;
  const expected = normalizeRegressionSnapshotArray(expectedSource, "expected");

  const normalized: RegressionSnapshot = {
    ...input,
    promptId,
    expected,
  };

  if (input.fixtures !== undefined) {
    normalized.fixtures = normalizeRegressionSnapshotArray(input.fixtures, "fixtures");
  }

  if (input.status !== undefined) {
    normalized.status = normalizeRegressionStatusField(input.status, "status");
  }

  if (input.promptName !== undefined) {
    normalized.promptName = normalizeOptionalText(input.promptName, "promptName");
  }

  if (input.promptVersion !== undefined) {
    normalized.promptVersion = normalizeOptionalText(input.promptVersion, "promptVersion");
  }

  delete normalized.baseline;
  delete normalized.snapshots;
  delete normalized.outputs;

  return normalized;
}

export function validateRegressionSnapshot(input: unknown): RegressionSnapshot {
  if (!isPlainObject(input)) {
    throw new RegressionSnapshotValidationError("Regression snapshot must be an object.");
  }

  const normalizedInput = input as RegressionSnapshot;
  return normalizeRegressionSnapshotInput(normalizedInput);
}

export function compareRegressionSnapshots(expected: unknown, actual: unknown): RegressionComparisonResult {
  let normalizedExpected: JsonSerializable | undefined;
  let normalizedActual: JsonSerializable | undefined;

  try {
    normalizedExpected = normalizeJsonValue(expected, "$", new WeakSet<object>());
  } catch (error) {
    return {
      comparable: false,
      equal: false,
      message: formatValidationMessage(error),
      path: error instanceof RegressionSnapshotValidationError ? error.path : undefined,
    };
  }

  try {
    normalizedActual = normalizeJsonValue(actual, "$", new WeakSet<object>());
  } catch (error) {
    return {
      comparable: false,
      equal: false,
      expected: normalizedExpected,
      message: formatValidationMessage(error),
      path: error instanceof RegressionSnapshotValidationError ? error.path : undefined,
    };
  }

  const comparison = compareNormalizedValues(normalizedExpected, normalizedActual, "$");
  if (!comparison.equal) {
    return {
      comparable: true,
      equal: false,
      expected: normalizedExpected,
      actual: normalizedActual,
      message: comparison.message,
      path: comparison.path,
    };
  }

  return {
    comparable: true,
    equal: true,
    expected: normalizedExpected,
    actual: normalizedActual,
  };
}

export async function loadRegressionSnapshot(filePath: string): Promise<RegressionSnapshot> {
  const resolvedPath = resolveSnapshotPath(filePath);
  const text = await readText(resolvedPath);

  if (text === null) {
    throw new Error(`Regression snapshot not found at ${resolvedPath}.`);
  }

  if (text.trim().length === 0) {
    throw new Error(`Invalid regression snapshot JSON at ${resolvedPath}: file is empty.`);
  }

  try {
    const parsed: unknown = JSON.parse(text);
    return validateRegressionSnapshot(parsed);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid regression snapshot JSON at ${resolvedPath}: ${error.message}`);
    }

    throw error;
  }
}

export async function saveRegressionSnapshot(filePath: string, snapshot: RegressionSnapshot): Promise<void> {
  const resolvedPath = resolveSnapshotPath(filePath);
  const normalized = validateRegressionSnapshot(snapshot);

  assertJsonSerializable(normalized);
  const payload = `${serializeJson(normalized)}\n`;
  await writeText(resolvedPath, payload);
}
