import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { validateCatalog } from "../src/catalog/schema.js";
import { loadCatalog, saveCatalog } from "../src/catalog/storage.js";
import { serializeJson } from "../src/output/serialize.js";
import {
  compareRegressionSnapshots,
  loadRegressionSnapshot,
  saveRegressionSnapshot,
  type RegressionSnapshot,
} from "../src/testing/snapshots.js";
import {
  runPromptRegression,
  type RegressionCaseDefinition,
  type RegressionExecutor,
} from "../src/testing/regression.js";

const tempRoots = new Set<string>();

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "promptctl-regression-"));
  tempRoots.add(directory);
  return directory;
}

async function cleanupTempDirs(): Promise<void> {
  await Promise.all(
    Array.from(tempRoots, async (directory) => {
      await rm(directory, { force: true, recursive: true });
    }),
  );
  tempRoots.clear();
}

afterEach(async () => {
  await cleanupTempDirs();
});

function buildRegressionCatalog() {
  return validateCatalog({
    version: 1,
    records: [
      {
        id: "P-PASS",
        name: "Passing Prompt",
        version: "v1",
        source: {
          file: "src/prompts/pass.ts",
          line: 1,
        },
        template: "Hello ${name}",
        variables: ["name"],
        regressionStatus: "PASS",
      },
      {
        id: "P-DRIFT",
        name: "Drifting Prompt",
        version: "v2",
        source: {
          file: "src/prompts/drift.ts",
          line: 2,
        },
        template: "Hello ${name}",
        variables: ["name"],
        regressionStatus: "DRIFT",
      },
      {
        id: "P-FAIL",
        name: "Failing Prompt",
        version: "v3",
        source: {
          file: "src/prompts/fail.ts",
          line: 3,
        },
        template: "Hello ${name}",
        variables: ["name"],
        regressionStatus: "FAIL",
      },
    ],
  });
}

function buildPassCase(snapshotPath: string): RegressionCaseDefinition {
  return {
    promptId: "P-PASS",
    fixtures: [
      { name: "Ada" },
      { name: "Bea" },
    ],
    snapshotPath,
  };
}

function buildDriftCase(snapshotPath: string): RegressionCaseDefinition {
  return {
    promptId: "P-DRIFT",
    fixtures: [{ name: "Mia" }],
    snapshotPath,
  };
}

function buildFailCase(snapshotPath: string): RegressionCaseDefinition {
  return {
    promptId: "P-FAIL",
    fixtures: [{ name: "Zoe" }],
    snapshotPath,
  };
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, "utf8");
}

describe("regression snapshots", () => {
  it("round-trips snapshot metadata and compares values structurally", async () => {
    const directory = await makeTempDir();
    const snapshotPath = join(directory, "snapshot.json");

    const legacySnapshot = {
      promptId: "P-ROUND",
      promptName: "Legacy Prompt",
      promptVersion: "v0",
      fixtures: [{ input: "Ada" }],
      baseline: ["Hello Ada"],
      status: "DRIFT",
      notes: "kept on the baseline",
    } as unknown as RegressionSnapshot;

    await saveRegressionSnapshot(snapshotPath, legacySnapshot);

    const written = await readText(snapshotPath);
    expect(written.endsWith("\n")).toBe(true);
    expect(written).toContain('"expected"');
    expect(written).not.toContain('"baseline"');

    const loaded = await loadRegressionSnapshot(snapshotPath);
    expect(loaded).toMatchObject({
      promptId: "P-ROUND",
      promptName: "Legacy Prompt",
      promptVersion: "v0",
      fixtures: [{ input: "Ada" }],
      expected: ["Hello Ada"],
      status: "DRIFT",
      notes: "kept on the baseline",
    });

    const equalComparison = compareRegressionSnapshots(
      {
        nested: { alpha: 1, beta: [1, 2] },
      },
      {
        nested: { beta: [1, 2], alpha: 1 },
      },
    );

    expect(equalComparison.comparable).toBe(true);
    expect(equalComparison.equal).toBe(true);

    const driftComparison = compareRegressionSnapshots(
      {
        nested: { value: "expected" },
      },
      {
        nested: { value: "actual" },
      },
    );

    expect(driftComparison).toMatchObject({
      comparable: true,
      equal: false,
      path: "$.nested.value",
    });
    expect(driftComparison.message).toContain("Value mismatch");
    expect(driftComparison.expected).toEqual({
      nested: { value: "expected" },
    });
    expect(driftComparison.actual).toEqual({
      nested: { value: "actual" },
    });
  });
});

describe("regression runner", () => {
  it("reports PASS, DRIFT, and FAIL checks with summary counts that match the individual cases", async () => {
    const directory = await makeTempDir();
    const passSnapshotPath = join(directory, "pass.json");
    const driftSnapshotPath = join(directory, "drift.json");
    const failSnapshotPath = join(directory, "fail.json");

    await saveRegressionSnapshot(passSnapshotPath, {
      promptId: "P-PASS",
      promptName: "Passing Prompt",
      promptVersion: "v1",
      fixtures: [
        { name: "Ada" },
        { name: "Bea" },
      ],
      expected: [
        "Hello Ada",
        "Hello Bea",
      ],
      status: "PASS",
      notes: "stable baseline",
    });

    await saveRegressionSnapshot(driftSnapshotPath, {
      promptId: "P-DRIFT",
      promptName: "Drifting Prompt",
      promptVersion: "v2",
      fixtures: [{ name: "Mia" }],
      expected: ["Hello Mia from the baseline"],
      status: "DRIFT",
      notes: "stale baseline",
    });

    await saveRegressionSnapshot(failSnapshotPath, {
      promptId: "P-FAIL",
      promptName: "Failing Prompt",
      promptVersion: "v3",
      fixtures: [{ name: "Zoe" }],
      expected: ["Hello Zoe"],
      status: "FAIL",
      notes: "baseline for a failing run",
    });

    const catalog = buildRegressionCatalog();
    const executePrompt: RegressionExecutor = async (prompt, fixture) => {
      if (prompt.id === "P-FAIL") {
        throw new Error("backend unavailable");
      }

      return `Hello ${(fixture as { name: string }).name}`;
    };

    const cases: RegressionCaseDefinition[] = [
      buildPassCase(passSnapshotPath),
      buildDriftCase(driftSnapshotPath),
      buildFailCase(failSnapshotPath),
    ];

    const firstResponse = await runPromptRegression({
      catalog,
      cases,
      executePrompt,
    });
    const secondResponse = await runPromptRegression({
      catalog,
      cases,
      executePrompt,
    });

    const parsed = JSON.parse(serializeJson(firstResponse)) as {
      kind: string;
      payload: typeof firstResponse.payload;
    };

    expect(serializeJson(firstResponse)).toBe(serializeJson(secondResponse));
    expect(parsed.kind).toBe("test");
    expect(parsed.payload.summary).toEqual({
      total: 4,
      passed: 2,
      failed: 1,
      drifted: 1,
    });
    expect(parsed.payload.checks).toHaveLength(4);
    expect(parsed.payload.checks.map((check) => check.status)).toEqual([
      "PASS",
      "PASS",
      "DRIFT",
      "FAIL",
    ]);
    expect(parsed.payload.checks[0]).toMatchObject({
      id: "P-PASS#0",
      promptId: "P-PASS",
      fixtureIndex: 0,
      snapshotPath: passSnapshotPath,
      expected: "Hello Ada",
      actual: "Hello Ada",
    });
    expect(parsed.payload.checks[2]).toMatchObject({
      id: "P-DRIFT#0",
      promptId: "P-DRIFT",
      fixtureIndex: 0,
      snapshotPath: driftSnapshotPath,
      expected: "Hello Mia from the baseline",
      actual: "Hello Mia",
    });
    expect(parsed.payload.checks[2].message).toContain("Value mismatch");
    expect(parsed.payload.checks[2].path).toBe("$");
    expect(parsed.payload.checks[3]).toMatchObject({
      id: "P-FAIL#0",
      promptId: "P-FAIL",
      fixtureIndex: 0,
      snapshotPath: failSnapshotPath,
      status: "FAIL",
    });
    expect(parsed.payload.checks[3].message).toContain("backend unavailable");
  });

  it("updates the baseline only after an all-pass run", async () => {
    const directory = await makeTempDir();
    const snapshotPath = join(directory, "pass-update.json");

    await saveRegressionSnapshot(snapshotPath, {
      promptId: "P-PASS",
      promptName: "Legacy Passing Prompt",
      promptVersion: "v0",
      fixtures: [
        { name: "Ada" },
        { name: "Bea" },
      ],
      expected: [
        "Hello Ada",
        "Hello Bea",
      ],
      status: "DRIFT",
      notes: "needs refresh",
    });

    const before = await readText(snapshotPath);
    const response = await runPromptRegression({
      catalog: buildRegressionCatalog(),
      cases: [buildPassCase(snapshotPath)],
      executePrompt: async (_prompt, fixture) => `Hello ${(fixture as { name: string }).name}`,
      updateBaseline: true,
    });
    const after = await readText(snapshotPath);

    expect(response.payload.summary).toEqual({
      total: 2,
      passed: 2,
      failed: 0,
      drifted: 0,
    });
    expect(response.payload.checks.every((check) => check.status === "PASS")).toBe(true);
    expect(after).not.toBe(before);

    const persisted = await loadRegressionSnapshot(snapshotPath);
    expect(persisted).toMatchObject({
      promptId: "P-PASS",
      promptName: "Passing Prompt",
      promptVersion: "v1",
      fixtures: [
        { name: "Ada" },
        { name: "Bea" },
      ],
      expected: [
        "Hello Ada",
        "Hello Bea",
      ],
      status: "PASS",
      notes: "needs refresh",
    });
  });

  it("rolls back earlier baseline writes when a later persistence update fails", async () => {
    const directory = await makeTempDir();
    const firstSnapshotPath = join(directory, "first-pass.json");
    const secondSnapshotPath = join(directory, "second-pass.json");

    const originalSnapshot = {
      promptId: "P-PASS",
      promptName: "Passing Prompt",
      promptVersion: "v1",
      fixtures: [
        { name: "Ada" },
        { name: "Bea" },
      ],
      expected: [
        "Hello Ada",
        "Hello Bea",
      ],
      status: "DRIFT",
      notes: "original baseline",
    } satisfies RegressionSnapshot;

    await saveRegressionSnapshot(firstSnapshotPath, originalSnapshot);
    await saveRegressionSnapshot(secondSnapshotPath, originalSnapshot);

    const firstBefore = await readText(firstSnapshotPath);
    const secondBefore = await readText(secondSnapshotPath);

    let writeCount = 0;
    const saveSnapshot: typeof saveRegressionSnapshot = async (filePath, snapshot) => {
      writeCount += 1;
      await saveRegressionSnapshot(filePath, snapshot);

      if (writeCount === 2) {
        throw new Error("simulated persistence failure");
      }
    };

    const response = await runPromptRegression({
      catalog: buildRegressionCatalog(),
      cases: [
        buildPassCase(firstSnapshotPath),
        buildPassCase(secondSnapshotPath),
      ],
      executePrompt: async (_prompt, fixture) => `Hello ${(fixture as { name: string }).name}`,
      updateBaseline: true,
      saveSnapshot,
    });

    expect(response.payload.summary).toEqual({
      total: 4,
      passed: 0,
      failed: 4,
      drifted: 0,
    });
    expect(response.payload.checks.every((check) => check.status === "FAIL")).toBe(true);
    expect(await readText(firstSnapshotPath)).toBe(firstBefore);
    expect(await readText(secondSnapshotPath)).toBe(secondBefore);

    const restoredFirst = await loadRegressionSnapshot(firstSnapshotPath);
    const restoredSecond = await loadRegressionSnapshot(secondSnapshotPath);
    expect(restoredFirst).toMatchObject(originalSnapshot);
    expect(restoredSecond).toMatchObject(originalSnapshot);
  });

  it("leaves persisted baselines unchanged when the run is not fully successful", async () => {
    const directory = await makeTempDir();
    const driftSnapshotPath = join(directory, "drift-no-write.json");
    const failSnapshotPath = join(directory, "fail-no-write.json");

    await saveRegressionSnapshot(driftSnapshotPath, {
      promptId: "P-DRIFT",
      promptName: "Drifting Prompt",
      promptVersion: "v2",
      fixtures: [{ name: "Mia" }],
      expected: ["Hello Mia from the baseline"],
      status: "DRIFT",
      notes: "should remain untouched",
    });

    await saveRegressionSnapshot(failSnapshotPath, {
      promptId: "P-FAIL",
      promptName: "Failing Prompt",
      promptVersion: "v3",
      fixtures: [{ name: "Zoe" }],
      expected: ["Hello Zoe"],
      status: "FAIL",
      notes: "should remain untouched",
    });

    const driftBefore = await readText(driftSnapshotPath);
    const failBefore = await readText(failSnapshotPath);

    const response = await runPromptRegression({
      catalog: buildRegressionCatalog(),
      cases: [
        buildDriftCase(driftSnapshotPath),
        buildFailCase(failSnapshotPath),
      ],
      executePrompt: async (prompt, fixture) => {
        if (prompt.id === "P-FAIL") {
          throw new Error("backend unavailable");
        }

        return `Hello ${(fixture as { name: string }).name}`;
      },
      updateBaseline: true,
    });

    expect(response.payload.summary).toEqual({
      total: 2,
      passed: 0,
      failed: 1,
      drifted: 1,
    });

    expect(await readText(driftSnapshotPath)).toBe(driftBefore);
    expect(await readText(failSnapshotPath)).toBe(failBefore);
  });
});

describe("catalog regression metadata", () => {
  it("survives catalog validation and save/load round trips", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");

    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-META",
          name: "Metadata Prompt",
          version: "v1",
          source: {
            file: "src/prompts/meta.ts",
            line: 4,
          },
          template: "Hi {name}",
          variables: ["name"],
          regressionStatus: "PASS",
          regressionSnapshot: {
            promptId: "P-META",
            expected: ["Hi Ada"],
            status: "PASS",
            notes: "stored baseline metadata",
          },
          notes: "record metadata stays attached",
        },
      ],
    });

    await saveCatalog(catalog, catalogPath);
    const loaded = await loadCatalog(catalogPath);

    expect(loaded.records[0]).toMatchObject({
      id: "P-META",
      regressionStatus: "PASS",
      regressionSnapshot: {
        promptId: "P-META",
        expected: ["Hi Ada"],
        status: "PASS",
        notes: "stored baseline metadata",
      },
      notes: "record metadata stays attached",
    });
  });
});
