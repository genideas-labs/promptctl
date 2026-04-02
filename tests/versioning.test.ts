import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { validateCatalog } from "../src/catalog/schema.js";
import { loadCatalog, saveCatalog } from "../src/catalog/storage.js";
import { createJsonResponse } from "../src/output/json.js";
import { serializeJson } from "../src/output/serialize.js";
import {
  appendPromptVersion,
  getCurrentPromptVersion,
  normalizeVersionHistory,
} from "../src/versioning/history.js";
import {
  buildPromptVersionDiffResponse,
  diffPromptVersions,
  normalizePromptVersionForDiff,
} from "../src/versioning/diff.js";

const tempRoots = new Set<string>();

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "promptctl-versioning-"));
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

function buildVersionedRecord() {
  const catalog = validateCatalog({
    version: 1,
    catalogNote: "catalog extension field",
    records: [
      {
        id: "P-200",
        name: "Versioned Prompt",
        version: "v1",
        source: {
          file: "src/prompts/versioned.ts",
          line: 12,
          functionName: "renderVersionedPrompt",
        },
        templateText: "legacy alias text",
        template: "Hello {name}",
        variables: ["name", "name"],
        history: [
          {
            version: "v0",
            template: "Hi {name}",
            variables: ["name"],
            notes: "earliest history note",
          },
        ],
        reason: "initial draft",
        notes: "record extension field",
      },
      {
        id: "P-050",
        name: "Earlier Prompt",
        version: "v1",
        source: {
          file: "src/prompts/earlier.ts",
          line: 4,
        },
        template: "Static prompt",
        variables: [],
      },
    ],
  });

  const versionedRecord = catalog.records.find((record) => record.id === "P-200");
  if (versionedRecord === undefined) {
    throw new Error("Expected the versioned record to be present.");
  }

  return versionedRecord;
}

describe("version history helpers", () => {
  it("appends the previous current version without mutating earlier history entries", () => {
    const record = buildVersionedRecord();
    const updated = appendPromptVersion(record, {
      template: "Hello {name} and {date}",
      variables: ["name", "date", "name"],
      changes: "added a date placeholder",
      createdAt: "2026-04-02T10:00:00Z",
    });

    expect(record.version).toBe("v1");
    expect(record.template).toBe("Hello {name}");
    expect(record.history).toHaveLength(1);

    expect(updated).not.toBe(record);
    expect(updated.version).toBe("v2");
    expect(updated.template).toBe("Hello {name} and {date}");
    expect(updated.variables).toEqual(["name", "date"]);
    expect(updated).toMatchObject({
      changes: "added a date placeholder",
      createdAt: "2026-04-02T10:00:00Z",
      notes: "record extension field",
    });
    expect(updated.history).toHaveLength(2);
    expect(updated.history?.[0]).toMatchObject({
      version: "v0",
      template: "Hi {name}",
      variables: ["name"],
      notes: "earliest history note",
    });
    expect(updated.history?.[1]).toMatchObject({
      version: "v1",
      template: "Hello {name}",
      variables: ["name"],
      reason: "initial draft",
      notes: "record extension field",
      templateText: "legacy alias text",
    });
    expect(updated.history?.[1]).not.toHaveProperty("history");
  });

  it("normalizes history entries while preserving chronological order and extension fields", () => {
    const history = normalizeVersionHistory([
      {
        version: "v2",
        template: "Second",
        variables: ["beta", "beta"],
        notes: "newer entry",
      },
      {
        version: "v1",
        templateText: "legacy first template",
        template: "First",
        variables: ["alpha"],
        reason: "seed",
      },
    ]);

    expect(history).toEqual([
      {
        version: "v2",
        template: "Second",
        variables: ["beta"],
        notes: "newer entry",
      },
      {
        version: "v1",
        templateText: "legacy first template",
        template: "First",
        variables: ["alpha"],
        reason: "seed",
      },
    ]);
  });
});

describe("version diff helpers", () => {
  it("reports added, removed, and modified fields using canonical prompt version fields only", () => {
    const record = buildVersionedRecord();
    const updated = appendPromptVersion(record, {
      template: "Hello {name} and {date}",
      variables: ["name", "date"],
      changes: "added a date placeholder",
      createdAt: "2026-04-02T10:00:00Z",
    });

    const currentVersion = getCurrentPromptVersion(updated);
    const priorVersion = updated.history?.[1];
    if (priorVersion === undefined) {
      throw new Error("Expected the prior version to exist.");
    }

    const rawDiff = diffPromptVersions(currentVersion, priorVersion);
    expect(rawDiff).toEqual({
      currentVersion: "v2",
      priorVersion: "v1",
      added: {
        changes: "added a date placeholder",
        createdAt: "2026-04-02T10:00:00Z",
      },
      removed: {
        reason: "initial draft",
      },
      changed: {
        template: {
          before: "Hello {name}",
          after: "Hello {name} and {date}",
        },
        variables: {
          before: ["name"],
          after: ["name", "date"],
        },
      },
    });

    const payload = buildPromptVersionDiffResponse(currentVersion, priorVersion);
    const response = createJsonResponse("diff", payload);
    const serialized = serializeJson(response);
    const parsed = JSON.parse(serialized) as {
      kind: string;
      payload: typeof payload;
    };

    expect(parsed.kind).toBe("diff");
    expect(parsed.payload.currentVersion).toMatchObject({
      version: "v2",
      template: "Hello {name} and {date}",
      variables: ["name", "date"],
      changes: "added a date placeholder",
      createdAt: "2026-04-02T10:00:00Z",
    });
    expect(parsed.payload.priorVersion).toMatchObject({
      version: "v1",
      template: "Hello {name}",
      variables: ["name"],
      reason: "initial draft",
    });
    expect(parsed.payload.currentVersion).not.toHaveProperty("templateText");
    expect(parsed.payload.priorVersion).not.toHaveProperty("templateText");
    expect(parsed.payload.added).toEqual([
      {
        id: "changes",
        after: "added a date placeholder",
      },
      {
        id: "createdAt",
        after: "2026-04-02T10:00:00Z",
      },
    ]);
    expect(parsed.payload.removed).toEqual([
      {
        id: "reason",
        before: "initial draft",
      },
    ]);
    expect(parsed.payload.changed).toEqual([
      {
        id: "template",
        before: "Hello {name}",
        after: "Hello {name} and {date}",
      },
      {
        id: "variables",
        before: ["name"],
        after: ["name", "date"],
      },
    ]);
    expect(serialized).not.toContain("templateText");
  });

  it("returns an empty diff when comparing a version against itself", () => {
    const currentVersion = normalizePromptVersionForDiff({
      version: "v7",
      template: "Hello {name}",
      variables: ["name"],
      notes: "extension metadata is ignored by the diff",
    });

    expect(diffPromptVersions(currentVersion, currentVersion)).toEqual({
      currentVersion: "v7",
      priorVersion: "v7",
      added: {},
      removed: {},
      changed: {},
    });

    expect(buildPromptVersionDiffResponse(currentVersion, currentVersion)).toEqual({
      currentVersion: {
        version: "v7",
        template: "Hello {name}",
        variables: ["name"],
      },
      priorVersion: {
        version: "v7",
        template: "Hello {name}",
        variables: ["name"],
      },
      added: [],
      removed: [],
      changed: [],
    });
  });
});

describe("version history storage round trip", () => {
  it("survives validate/save/load round trips with deterministic ordering", async () => {
    const directory = await makeTempDir();
    const firstPath = join(directory, ".promptctl", "catalog.json");
    const secondPath = join(directory, ".promptctl", "catalog-round-trip.json");

    const versionedRecord = appendPromptVersion(buildVersionedRecord(), {
      template: "Hello {name} and {date}",
      variables: ["name", "date"],
      changes: "added a date placeholder",
      createdAt: "2026-04-02T10:00:00Z",
    });

    const catalog = validateCatalog({
      version: 1,
      catalogNote: "catalog extension field",
      records: [
        {
          id: "P-300",
          name: "Later Prompt",
          version: "v1",
          source: {
            file: "src/prompts/later.ts",
            line: 5,
          },
          template: "Static prompt",
          variables: [],
          notes: "later record note",
        },
        versionedRecord,
      ],
    });

    await saveCatalog(catalog, firstPath);
    const loaded = await loadCatalog(firstPath);
    await saveCatalog(loaded, secondPath);

    const firstContents = JSON.parse(await readFile(firstPath, "utf8")) as unknown;
    const secondContents = JSON.parse(await readFile(secondPath, "utf8")) as unknown;

    expect(secondContents).toEqual(firstContents);
    expect(loaded.records.map((record) => record.id)).toEqual(["P-200", "P-300"]);
    expect(loaded.records[0]).toMatchObject({
      notes: "record extension field",
      template: "Hello {name} and {date}",
      variables: ["name", "date"],
      history: [
        {
          version: "v0",
          template: "Hi {name}",
          variables: ["name"],
          notes: "earliest history note",
        },
        {
          version: "v1",
          template: "Hello {name}",
          variables: ["name"],
          reason: "initial draft",
          templateText: "legacy alias text",
          notes: "record extension field",
        },
      ],
    });
    expect(loaded.records[0].history).toHaveLength(2);
    expect(loaded.records[0].history?.[1]).toMatchObject({
      version: "v1",
      template: "Hello {name}",
      variables: ["name"],
      templateText: "legacy alias text",
    });
    expect(loaded.records[0].history?.[0]).toMatchObject({
      version: "v0",
      template: "Hi {name}",
      variables: ["name"],
      notes: "earliest history note",
    });
  });
});
