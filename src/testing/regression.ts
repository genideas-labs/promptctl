import {
  type Catalog,
  type PromptRecord,
  loadCatalog,
} from "../catalog/storage.js";
import { createTestResponse, type JsonTestCheck, type JsonTestResponse } from "../output/json.js";

import {
  compareRegressionSnapshots,
  loadRegressionSnapshot,
  saveRegressionSnapshot,
  type RegressionComparisonResult,
  type RegressionSnapshot,
} from "./snapshots.js";

export interface RegressionCaseDefinition {
  promptId: string;
  fixtures: readonly unknown[];
  snapshotPath: string;
  [key: string]: unknown;
}

export interface RegressionExecutionContext {
  catalog: Catalog;
  prompt: PromptRecord;
  caseDefinition: RegressionCaseDefinition;
  fixtureIndex: number;
  fixture: unknown;
  snapshot: RegressionSnapshot;
  snapshotPath: string;
  [key: string]: unknown;
}

export type RegressionExecutor = (
  prompt: PromptRecord,
  fixture: unknown,
  context: RegressionExecutionContext,
) => unknown | Promise<unknown>;

export interface RegressionCheck extends JsonTestCheck {
  promptId: string;
  promptName?: string;
  promptVersion?: string;
  fixtureIndex: number;
  snapshotPath: string;
  expected?: unknown;
  actual?: unknown;
  path?: string;
  message?: string;
  [key: string]: unknown;
}

export interface RegressionClassificationInput {
  promptId: string;
  fixtureIndex: number;
  snapshotPath: string;
  expected: unknown;
  actual?: unknown;
  error?: unknown;
  promptName?: string;
  promptVersion?: string;
  [key: string]: unknown;
}

export interface RegressionRunOptions {
  catalog?: Catalog;
  catalogPath?: string;
  cases: readonly RegressionCaseDefinition[];
  executePrompt: RegressionExecutor;
  updateBaseline?: boolean;
  loadCatalog?: typeof loadCatalog;
  loadSnapshot?: typeof loadRegressionSnapshot;
  saveSnapshot?: typeof saveRegressionSnapshot;
  [key: string]: unknown;
}

export type RegressionRunResponse = JsonTestResponse<RegressionCheck>;

export class RegressionPromptNotFoundError extends Error {
  public readonly identifier: string;

  public constructor(identifier: string) {
    super(`Prompt not found: ${identifier}`);
    this.name = "RegressionPromptNotFoundError";
    this.identifier = identifier;
  }
}

export class RegressionPromptAmbiguousIdentifierError extends Error {
  public readonly identifier: string;
  public readonly matches: PromptRecord[];

  public constructor(identifier: string, matches: PromptRecord[]) {
    super(`Prompt identifier is ambiguous: ${identifier}`);
    this.name = "RegressionPromptAmbiguousIdentifierError";
    this.identifier = identifier;
    this.matches = matches;
  }
}

function normalizeIdentifier(identifier: string): string {
  const normalized = identifier.trim();
  if (normalized.length === 0) {
    throw new TypeError("Regression prompt identifier must be a non-empty string.");
  }

  return normalized;
}

function formatRegressionError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function findMatches(catalog: Catalog, identifier: string): PromptRecord[] {
  const normalizedIdentifier = normalizeIdentifier(identifier);
  const exactMatches = catalog.records.filter((record) => record.id === normalizedIdentifier);
  if (exactMatches.length > 0) {
    return exactMatches;
  }

  return catalog.records.filter((record) => record.name === normalizedIdentifier);
}

export function findRegressionPrompt(catalog: Catalog, identifier: string): PromptRecord | null {
  const matches = findMatches(catalog, identifier);

  if (matches.length === 1) {
    return matches[0];
  }

  if (matches.length > 1) {
    throw new RegressionPromptAmbiguousIdentifierError(normalizeIdentifier(identifier), matches);
  }

  return null;
}

function resolveCatalogPath(options: RegressionRunOptions): string | undefined {
  if (options.catalogPath !== undefined) {
    return options.catalogPath;
  }

  return undefined;
}

async function loadCatalogIfNeeded(options: RegressionRunOptions): Promise<Catalog> {
  if (options.catalog !== undefined) {
    return options.catalog;
  }

  const catalogPath = resolveCatalogPath(options);
  if (catalogPath === undefined) {
    throw new TypeError("Regression runs require either a catalog or catalogPath.");
  }

  const catalogLoader = options.loadCatalog ?? loadCatalog;
  return catalogLoader(catalogPath);
}

function createCheckId(promptId: string, fixtureIndex: number): string {
  return `${promptId}#${fixtureIndex}`;
}

function collectSummary(checks: readonly RegressionCheck[]): {
  total: number;
  passed: number;
  failed: number;
  drifted: number;
} {
  let passed = 0;
  let failed = 0;
  let drifted = 0;

  for (const check of checks) {
    if (check.status === "PASS") {
      passed += 1;
      continue;
    }

    if (check.status === "DRIFT") {
      drifted += 1;
      continue;
    }

    failed += 1;
  }

  return {
    total: checks.length,
    passed,
    failed,
    drifted,
  };
}

function createFailureCheck(params: {
  promptId: string;
  promptName?: string;
  promptVersion?: string;
  fixtureIndex: number;
  snapshotPath: string;
  message: string;
}): RegressionCheck {
  return {
    id: createCheckId(params.promptId, params.fixtureIndex),
    status: "FAIL",
    promptId: params.promptId,
    promptName: params.promptName,
    promptVersion: params.promptVersion,
    fixtureIndex: params.fixtureIndex,
    snapshotPath: params.snapshotPath,
    message: params.message,
  };
}

function classifyComparableResult(
  input: RegressionClassificationInput,
  comparison: RegressionComparisonResult,
): RegressionCheck {
  const base = {
    id: createCheckId(input.promptId, input.fixtureIndex),
    promptId: input.promptId,
    promptName: input.promptName,
    promptVersion: input.promptVersion,
    fixtureIndex: input.fixtureIndex,
    snapshotPath: input.snapshotPath,
  };

  if (!comparison.comparable) {
    return {
      ...base,
      status: "FAIL",
      expected: comparison.expected,
      message: comparison.message ?? "Regression output could not be compared.",
      ...(comparison.path !== undefined ? { path: comparison.path } : {}),
    };
  }

  if (comparison.equal) {
    return {
      ...base,
      status: "PASS",
      expected: comparison.expected,
      actual: comparison.actual,
    };
  }

  return {
    ...base,
    status: "DRIFT",
    expected: comparison.expected,
    actual: comparison.actual,
    message: comparison.message ?? "Regression output drifted from the stored snapshot.",
    ...(comparison.path !== undefined ? { path: comparison.path } : {}),
  };
}

export function classifyRegressionCheck(input: RegressionClassificationInput): RegressionCheck {
  if (input.error !== undefined) {
    return createFailureCheck({
      promptId: input.promptId,
      promptName: input.promptName,
      promptVersion: input.promptVersion,
      fixtureIndex: input.fixtureIndex,
      snapshotPath: input.snapshotPath,
      message: formatRegressionError(input.error),
    });
  }

  if (input.actual === undefined) {
    return createFailureCheck({
      promptId: input.promptId,
      promptName: input.promptName,
      promptVersion: input.promptVersion,
      fixtureIndex: input.fixtureIndex,
      snapshotPath: input.snapshotPath,
      message: "Regression execution did not produce an actual result.",
    });
  }

  const comparison = compareRegressionSnapshots(input.expected, input.actual);
  return classifyComparableResult(input, comparison);
}

function areFixtureSetsCompatible(
  expected: readonly unknown[] | undefined,
  actual: readonly unknown[],
): RegressionComparisonResult | null {
  if (expected === undefined) {
    return null;
  }

  return compareRegressionSnapshots(expected, actual);
}

function buildFixtureMismatchMessage(snapshotPath: string): string {
  return `Fixture set does not match the stored regression snapshot at ${snapshotPath}.`;
}

async function evaluateCase(
  catalog: Catalog,
  caseDefinition: RegressionCaseDefinition,
  executePrompt: RegressionExecutor,
  loadSnapshotFn: typeof loadRegressionSnapshot,
): Promise<{
  checks: RegressionCheck[];
  snapshot?: RegressionSnapshot;
  prompt?: PromptRecord;
  actualOutputs?: unknown[];
}> {
  const prompt = findRegressionPrompt(catalog, caseDefinition.promptId);
  if (prompt === null) {
    return {
      checks: caseDefinition.fixtures.map((_, fixtureIndex) =>
        createFailureCheck({
          promptId: caseDefinition.promptId,
          fixtureIndex,
          snapshotPath: caseDefinition.snapshotPath,
          message: new RegressionPromptNotFoundError(caseDefinition.promptId).message,
        }),
      ),
    };
  }

  let snapshot: RegressionSnapshot;
  try {
    snapshot = await loadSnapshotFn(caseDefinition.snapshotPath);
  } catch (error) {
    return {
      checks: caseDefinition.fixtures.map((_, fixtureIndex) =>
        createFailureCheck({
          promptId: prompt.id,
          promptName: prompt.name,
          promptVersion: prompt.version,
          fixtureIndex,
          snapshotPath: caseDefinition.snapshotPath,
          message: formatRegressionError(error),
        }),
      ),
      prompt,
    };
  }

  if (snapshot.promptId !== prompt.id) {
    const message = `Regression snapshot ${caseDefinition.snapshotPath} belongs to ${snapshot.promptId}, not ${prompt.id}.`;
    return {
      checks: caseDefinition.fixtures.map((_, fixtureIndex) =>
        createFailureCheck({
          promptId: prompt.id,
          promptName: prompt.name,
          promptVersion: prompt.version,
          fixtureIndex,
          snapshotPath: caseDefinition.snapshotPath,
          message,
        }),
      ),
      snapshot,
      prompt,
    };
  }

  if (snapshot.fixtures !== undefined) {
    const fixtureCompatibility = areFixtureSetsCompatible(snapshot.fixtures, caseDefinition.fixtures);
    if (fixtureCompatibility === null || !fixtureCompatibility.equal || !fixtureCompatibility.comparable) {
      return {
        checks: caseDefinition.fixtures.map((_, fixtureIndex) =>
          createFailureCheck({
            promptId: prompt.id,
            promptName: prompt.name,
            promptVersion: prompt.version,
            fixtureIndex,
            snapshotPath: caseDefinition.snapshotPath,
            message: buildFixtureMismatchMessage(caseDefinition.snapshotPath),
          }),
        ),
        snapshot,
        prompt,
      };
    }
  }

  if (snapshot.expected.length !== caseDefinition.fixtures.length) {
    const message = `Regression snapshot ${caseDefinition.snapshotPath} contains ${snapshot.expected.length} expected value(s) for ${caseDefinition.fixtures.length} fixture(s).`;
    return {
      checks: caseDefinition.fixtures.map((_, fixtureIndex) =>
        createFailureCheck({
          promptId: prompt.id,
          promptName: prompt.name,
          promptVersion: prompt.version,
          fixtureIndex,
          snapshotPath: caseDefinition.snapshotPath,
          message,
        }),
      ),
      snapshot,
      prompt,
    };
  }

  const checks: RegressionCheck[] = [];
  const actualOutputs: unknown[] = [];

  for (let fixtureIndex = 0; fixtureIndex < caseDefinition.fixtures.length; fixtureIndex += 1) {
    const fixture = caseDefinition.fixtures[fixtureIndex];
    try {
      const actual = await executePrompt(prompt, fixture, {
        catalog,
        prompt,
        caseDefinition,
        fixtureIndex,
        fixture,
        snapshot,
        snapshotPath: caseDefinition.snapshotPath,
      });

      const check = classifyRegressionCheck({
        promptId: prompt.id,
        promptName: prompt.name,
        promptVersion: prompt.version,
        fixtureIndex,
        snapshotPath: caseDefinition.snapshotPath,
        expected: snapshot.expected[fixtureIndex],
        actual,
      });

      checks.push(check);
      if (check.status === "PASS" && check.actual !== undefined) {
        actualOutputs.push(check.actual);
      } else if (check.status === "DRIFT" && check.actual !== undefined) {
        actualOutputs.push(check.actual);
      } else {
        actualOutputs.push(actual);
      }
    } catch (error) {
      checks.push(
        classifyRegressionCheck({
          promptId: prompt.id,
          promptName: prompt.name,
          promptVersion: prompt.version,
          fixtureIndex,
          snapshotPath: caseDefinition.snapshotPath,
          expected: snapshot.expected[fixtureIndex],
          error,
        }),
      );
    }
  }

  return {
    checks,
    snapshot,
    prompt,
    actualOutputs,
  };
}

function updateSnapshotForPersistence(
  snapshot: RegressionSnapshot,
  prompt: PromptRecord,
  caseDefinition: RegressionCaseDefinition,
  actualOutputs: readonly unknown[],
): RegressionSnapshot {
  const updatedSnapshot: RegressionSnapshot = {
    ...snapshot,
    promptId: prompt.id,
    promptName: prompt.name,
    promptVersion: prompt.version,
    expected: actualOutputs,
    status: "PASS",
  };

  if (caseDefinition.fixtures.length > 0) {
    updatedSnapshot.fixtures = caseDefinition.fixtures;
  }

  return updatedSnapshot;
}

function cloneChecksWithFailure(checks: readonly RegressionCheck[], message: string): RegressionCheck[] {
  return checks.map((check) => ({
    ...check,
    status: "FAIL",
    message,
  }));
}

async function restoreRegressionSnapshots(
  writes: readonly { path: string; snapshot: RegressionSnapshot }[],
): Promise<void> {
  let firstError: unknown;

  for (let index = writes.length - 1; index >= 0; index -= 1) {
    const write = writes[index];
    try {
      await saveRegressionSnapshot(write.path, write.snapshot);
    } catch (error) {
      if (firstError === undefined) {
        firstError = error;
      }
    }
  }

  if (firstError !== undefined) {
    throw firstError;
  }
}

export async function runPromptRegression(options: RegressionRunOptions): Promise<RegressionRunResponse> {
  const catalog = await loadCatalogIfNeeded(options);
  const loadSnapshotFn = options.loadSnapshot ?? loadRegressionSnapshot;
  const saveSnapshotFn = options.saveSnapshot ?? saveRegressionSnapshot;

  const allChecks: RegressionCheck[] = [];
  const pendingSnapshotWrites = new Map<string, { snapshot: RegressionSnapshot; prompt: PromptRecord; caseDefinition: RegressionCaseDefinition; actualOutputs: readonly unknown[] }>();

  for (const caseDefinition of options.cases) {
    const evaluation = await evaluateCase(catalog, caseDefinition, options.executePrompt, loadSnapshotFn);
    allChecks.push(...evaluation.checks);

    if (evaluation.prompt === undefined || evaluation.snapshot === undefined || evaluation.actualOutputs === undefined) {
      continue;
    }

    const casePassed = evaluation.checks.every((check) => check.status === "PASS");
    if (!casePassed) {
      continue;
    }

    pendingSnapshotWrites.set(caseDefinition.snapshotPath, {
      snapshot: evaluation.snapshot,
      prompt: evaluation.prompt,
      caseDefinition,
      actualOutputs: evaluation.actualOutputs,
    });
  }

  const summary = collectSummary(allChecks);
  const allPassed = summary.total === 0 || (summary.failed === 0 && summary.drifted === 0);

  if (options.updateBaseline === true && allPassed) {
    const writtenSnapshots: Array<{ path: string; snapshot: RegressionSnapshot }> = [];

    try {
      for (const { snapshot, prompt, caseDefinition, actualOutputs } of pendingSnapshotWrites.values()) {
        const updatedSnapshot = updateSnapshotForPersistence(snapshot, prompt, caseDefinition, actualOutputs);
        writtenSnapshots.push({
          path: caseDefinition.snapshotPath,
          snapshot,
        });
        await saveSnapshotFn(caseDefinition.snapshotPath, updatedSnapshot);
      }
    } catch (error) {
      try {
        await restoreRegressionSnapshots(writtenSnapshots);
      } catch (rollbackError) {
        const message =
          `Failed to persist regression baseline: ${formatRegressionError(error)}; ` +
          `rollback failed: ${formatRegressionError(rollbackError)}`;
        const failedChecks = cloneChecksWithFailure(allChecks, message);
        const failedSummary = collectSummary(failedChecks);
        return createTestResponse({
          summary: failedSummary,
          checks: failedChecks,
        });
      }

      const message = `Failed to persist regression baseline: ${formatRegressionError(error)}`;
      const failedChecks = cloneChecksWithFailure(allChecks, message);
      const failedSummary = collectSummary(failedChecks);
      return createTestResponse({
        summary: failedSummary,
        checks: failedChecks,
      });
    }
  }

  return createTestResponse({
    summary,
    checks: allChecks,
  });
}
