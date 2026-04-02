import { describe, expect, it } from "vitest";

import { validateCatalog, type Catalog } from "../src/catalog/storage.js";
import { appendPromptVersion } from "../src/versioning/history.js";
import { serializeJson } from "../src/output/serialize.js";
import {
  DEFAULT_RECENT_CHANGE_LIMIT,
  buildHealthReport,
  collectRecentChanges,
  summarizeVersionDistribution,
} from "../src/report/health.js";
import {
  buildDriftReport,
  compareSourceRecord,
  indexBySourceIdentity,
} from "../src/report/drift.js";

function parseResponse<T = any>(value: unknown): { kind: string; payload: T } {
  return JSON.parse(serializeJson(value)) as { kind: string; payload: T };
}

function buildHealthCatalog(): Catalog {
  const baseCatalog = validateCatalog({
    version: 1,
    records: [
      {
        id: "P-001",
        name: "Greeting Prompt",
        version: "v1",
        source: {
          file: "src/prompts/greeting.ts",
          line: 9,
          functionName: "renderGreeting",
        },
        template: "Hello {name}",
        variables: ["name"],
      },
      {
        id: "P-002",
        name: "Final Prompt",
        version: "v2",
        source: {
          file: "src/prompts/final.ts",
          line: 22,
          functionName: "renderFinalPrompt",
        },
        template: "Hello {name}",
        variables: ["name"],
        history: [
          {
            version: "v1",
            template: "Hello {name}",
            variables: ["name"],
            changes: "seed",
          },
        ],
      },
      {
        id: "P-003",
        name: "Static Prompt",
        version: "v1",
        source: {
          file: "src/prompts/static.ts",
          line: 3,
        },
        template: "Static prompt",
        variables: [],
      },
    ],
  });

  const greetingPrompt = baseCatalog.records.find((record) => record.id === "P-001");
  const finalPrompt = baseCatalog.records.find((record) => record.id === "P-002");
  const staticPrompt = baseCatalog.records.find((record) => record.id === "P-003");

  if (greetingPrompt === undefined || finalPrompt === undefined || staticPrompt === undefined) {
    throw new Error("Expected seed health records to exist.");
  }

  const updatedGreeting = appendPromptVersion(greetingPrompt, {
    template: "Hello {name} and {date}",
    variables: ["date", "name"],
    changes: "added a date placeholder",
    createdAt: "2026-04-01T09:00:00Z",
  });

  const updatedFinal = appendPromptVersion(finalPrompt, {
    template: "Hello {name} and {time}",
    variables: ["name", "time"],
    changes: "added a time placeholder",
    createdAt: "2026-04-02T10:00:00Z",
  });

  return validateCatalog({
    version: 1,
    records: [updatedGreeting, updatedFinal, staticPrompt],
  });
}

function buildEquivalentDriftCatalogs(): { sourceCatalog: Catalog; catalog: Catalog } {
  const sourceCatalog = validateCatalog({
    version: 1,
    records: [
      {
        id: "P-002",
        name: "Second Prompt",
        version: "v1",
        source: {
          file: "src/prompts/second.ts",
          line: 8,
          functionName: "renderSecond",
        },
        template: "Hello {name} and {date}",
        variables: ["date", "name"],
      },
      {
        id: "P-001",
        name: "First Prompt",
        version: "v1",
        source: {
          file: "src/prompts/first.ts",
          line: 4,
        },
        template: "Hi {user}",
        variables: ["user"],
      },
    ],
  });

  const catalog = validateCatalog({
    version: 1,
    records: [
      {
        id: "P-001",
        name: "First Prompt",
        version: "v1",
        source: {
          file: "src/prompts/first.ts",
          line: 4,
        },
        template: "Hi {user}",
        variables: ["user"],
      },
      {
        id: "P-002",
        name: "Second Prompt",
        version: "v1",
        source: {
          file: "src/prompts/second.ts",
          line: 8,
          functionName: "renderSecond",
        },
        template: "Hello {name} and {date}",
        variables: ["name", "date"],
      },
    ],
  });

  return {
    sourceCatalog,
    catalog,
  };
}

describe("health reports", () => {
  it("builds a JSON-safe payload with deterministic summaries and optional coverage", () => {
    const catalog = buildHealthCatalog();
    const report = buildHealthReport({
      catalog,
      recentChangeLimit: 1,
      coverage: {
        coveredPromptCount: 2,
        totalPromptCount: 3,
      },
    });

    const parsed = parseResponse(report);

    expect(parsed.kind).toBe("health");
    expect(parsed.payload.status).toBe("healthy");
    expect(parsed.payload.problems).toEqual([]);
    expect(parsed.payload.totalPromptCount).toBe(3);
    expect(parsed.payload.versionDistribution).toEqual([
      { version: "v1", count: 1 },
      { version: "v2", count: 1 },
      { version: "v3", count: 1 },
    ]);
    expect(parsed.payload.recentChangeWindow).toBe(1);
    expect(parsed.payload.recentChanges).toHaveLength(1);
    expect(parsed.payload.recentChanges[0]).toMatchObject({
      id: "P-002",
      name: "Final Prompt",
      version: "v3",
      previousVersion: "v2",
      source: {
        file: "src/prompts/final.ts",
        line: 22,
        functionName: "renderFinalPrompt",
      },
      createdAt: "2026-04-02T10:00:00Z",
    });
    expect(parsed.payload.recentChanges[0].changedFields).toEqual(
      expect.arrayContaining(["template", "variables", "changes", "createdAt"]),
    );
    expect(parsed.payload.coverage).toMatchObject({
      source: "provided",
      coveredPromptCount: 2,
      totalPromptCount: 3,
      coveragePercent: 66.67,
    });

    const serialized = serializeJson(report);
    expect(JSON.parse(serialized)).toEqual(parsed);
  });

  it("orders recent changes and version buckets independently of input order", () => {
    const catalog = buildHealthCatalog();
    const reversedRecords = [...catalog.records].reverse();

    expect(summarizeVersionDistribution(catalog.records)).toEqual(
      summarizeVersionDistribution(reversedRecords),
    );
    expect(collectRecentChanges(catalog.records, 2).map((change) => change.id)).toEqual(["P-002", "P-001"]);
    expect(collectRecentChanges(catalog.records, DEFAULT_RECENT_CHANGE_LIMIT)).toHaveLength(2);
  });

  it("marks empty catalogs as warn with an explicit problem list and unavailable coverage", () => {
    const report = buildHealthReport({
      catalog: validateCatalog({
        version: 1,
        records: [],
      }),
    });

    const parsed = parseResponse(report);

    expect(parsed.kind).toBe("health");
    expect(parsed.payload.status).toBe("warn");
    expect(parsed.payload.problems).toEqual([
      {
        code: "EMPTY_CATALOG",
        message: "Catalog contains no prompt records.",
      },
    ]);
    expect(parsed.payload.totalPromptCount).toBe(0);
    expect(parsed.payload.versionDistribution).toEqual([]);
    expect(parsed.payload.recentChanges).toEqual([]);
    expect(parsed.payload.coverage).toEqual({
      source: "unavailable",
    });
  });

  it("surfaces source/catalog drift as an out-of-sync health problem", () => {
    const sourceCatalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-001",
          name: "Greeting Prompt",
          version: "v1",
          source: {
            file: "src/prompts/greeting.ts",
            line: 9,
            functionName: "renderGreeting",
          },
          template: "Hello {name} and {date}",
          variables: ["name", "date"],
        },
      ],
    });

    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-001",
          name: "Greeting Prompt",
          version: "v1",
          source: {
            file: "src/prompts/greeting.ts",
            line: 9,
            functionName: "renderGreeting",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    const report = buildHealthReport({
      catalog,
      sourceCatalog,
      recentChangeLimit: 2,
    });

    const parsed = parseResponse(report);

    expect(parsed.kind).toBe("health");
    expect(parsed.payload.status).toBe("warn");
    expect(parsed.payload.sourceSync).toMatchObject({
      source: "provided",
      status: "out_of_sync",
      sourcePromptCount: 1,
      catalogPromptCount: 1,
      matchedPromptCount: 1,
      changedPromptCount: 1,
      addedPromptCount: 0,
      removedPromptCount: 0,
    });
    expect(parsed.payload.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "OUT_OF_SYNC",
        }),
      ]),
    );
  });
});

describe("drift reports", () => {
  it("treats normalized equivalent records as clean and stable across reorder", () => {
    const { sourceCatalog, catalog } = buildEquivalentDriftCatalogs();
    const sourceRecord = sourceCatalog.records.find((record) => record.id === "P-002");
    const catalogRecord = catalog.records.find((record) => record.id === "P-002");

    if (sourceRecord === undefined || catalogRecord === undefined) {
      throw new Error("Expected the equivalent drift records to exist.");
    }

    expect(compareSourceRecord(sourceRecord, catalogRecord)).toBeUndefined();

    const report = buildDriftReport({ sourceCatalog, catalog });
    const reorderedReport = buildDriftReport({
      sourceCatalog: validateCatalog({
        version: 1,
        records: [...sourceCatalog.records].reverse(),
      }),
      catalog: validateCatalog({
        version: 1,
        records: [...catalog.records].reverse(),
      }),
    });

    expect(reorderedReport).toEqual(report);

    const parsed = parseResponse(report);
    expect(parsed.kind).toBe("diff");
    expect(parsed.payload.added).toEqual([]);
    expect(parsed.payload.removed).toEqual([]);
    expect(parsed.payload.changed).toEqual([]);
    expect(parsed.payload.summary).toMatchObject({
      sourcePromptCount: 2,
      catalogPromptCount: 2,
      uniqueSourcePromptCount: 2,
      uniqueCatalogPromptCount: 2,
      matchedPromptCount: 2,
      addedPromptCount: 0,
      removedPromptCount: 0,
      changedPromptCount: 0,
      duplicateSourceCount: 0,
      duplicateCatalogCount: 0,
    });
  });

  it("treats binding-name variants as distinct source identities", () => {
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-010-A",
          name: "Binding Prompt",
          version: "v1",
          source: {
            file: "src/prompts/binding.ts",
            line: 6,
            functionName: "renderBinding",
            bindingName: "systemPrompt",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
        {
          id: "P-010-B",
          name: "Binding Prompt Copy",
          version: "v1",
          source: {
            file: "src/prompts/binding.ts",
            line: 6,
            functionName: "renderBinding",
            bindingName: "assistantPrompt",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    expect(indexBySourceIdentity(catalog.records).size).toBe(2);
  });

  it("reports content drift at the same source location", () => {
    const sourceCatalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-100",
          name: "Greeting Prompt",
          version: "v1",
          source: {
            file: "src/prompts/greeting.ts",
            line: 12,
            functionName: "renderGreeting",
          },
          template: "Hello {name} and {date}",
          variables: ["name", "date"],
        },
      ],
    });

    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-100",
          name: "Greeting Prompt",
          version: "v1",
          source: {
            file: "src/prompts/greeting.ts",
            line: 12,
            functionName: "renderGreeting",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    const directIssue = compareSourceRecord(sourceCatalog.records[0], catalog.records[0]);
    expect(directIssue).toMatchObject({
      code: "CONTENT_CHANGED",
      source: {
        file: "src/prompts/greeting.ts",
        line: 12,
        functionName: "renderGreeting",
      },
      fieldsChanged: ["template", "variables"],
    });

    const report = buildDriftReport({ sourceCatalog, catalog });
    const parsed = parseResponse(report);

    expect(parsed.payload.added).toEqual([]);
    expect(parsed.payload.removed).toEqual([]);
    expect(parsed.payload.changed).toHaveLength(1);
    expect(parsed.payload.changed[0]).toMatchObject({
      id: "src/prompts/greeting.ts:12:renderGreeting",
      code: "CONTENT_CHANGED",
      source: {
        file: "src/prompts/greeting.ts",
        line: 12,
        functionName: "renderGreeting",
      },
      fieldsChanged: ["template", "variables"],
      before: {
        sourceKey: "src/prompts/greeting.ts:12:renderGreeting",
        template: "Hello {name}",
        variables: ["name"],
      },
      after: {
        sourceKey: "src/prompts/greeting.ts:12:renderGreeting",
        template: "Hello {name} and {date}",
        variables: ["name", "date"],
      },
    });
  });

  it("reports binding-name drift as a source change", () => {
    const sourceCatalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-500",
          name: "Binding Prompt",
          version: "v1",
          source: {
            file: "src/prompts/binding.ts",
            line: 6,
            functionName: "renderBinding",
            bindingName: "systemPrompt",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-500",
          name: "Binding Prompt",
          version: "v1",
          source: {
            file: "src/prompts/binding.ts",
            line: 6,
            functionName: "renderBinding",
            bindingName: "assistantPrompt",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    const directIssue = compareSourceRecord(sourceCatalog.records[0], catalog.records[0]);
    expect(directIssue).toMatchObject({
      code: "SOURCE_CHANGED",
      source: {
        file: "src/prompts/binding.ts",
        line: 6,
        functionName: "renderBinding",
        bindingName: "systemPrompt",
      },
      fieldsChanged: ["source.bindingName"],
    });

    const report = buildDriftReport({ sourceCatalog, catalog });
    const parsed = parseResponse(report);

    expect(parsed.payload.added).toEqual([]);
    expect(parsed.payload.removed).toEqual([]);
    expect(parsed.payload.changed).toHaveLength(1);
    expect(parsed.payload.changed[0]).toMatchObject({
      id: "src/prompts/binding.ts:6:renderBinding:systemPrompt",
      code: "SOURCE_CHANGED",
      source: {
        file: "src/prompts/binding.ts",
        line: 6,
        functionName: "renderBinding",
        bindingName: "systemPrompt",
      },
      fieldsChanged: ["source.bindingName"],
      before: {
        sourceKey: "src/prompts/binding.ts:6:renderBinding:assistantPrompt",
      },
      after: {
        sourceKey: "src/prompts/binding.ts:6:renderBinding:systemPrompt",
      },
    });
    expect(parsed.payload.summary).toMatchObject({
      matchedPromptCount: 1,
      changedPromptCount: 1,
      addedPromptCount: 0,
      removedPromptCount: 0,
    });
  });

  it("reports location and function-name drift with actionable source details", () => {
    const cases = [
      {
        name: "location drift",
        sourceRecord: {
          id: "P-200",
          name: "Moved Prompt",
          version: "v1",
          source: {
            file: "src/prompts/moved.ts",
            line: 20,
          },
          template: "Hello {name}",
          variables: ["name"],
        },
        catalogRecord: {
          id: "P-200",
          name: "Moved Prompt",
          version: "v1",
          source: {
            file: "src/prompts/original.ts",
            line: 7,
          },
          template: "Hello {name}",
          variables: ["name"],
        },
        code: "LOCATION_CHANGED",
        changedFields: ["source.file", "source.line"],
        id: "src/prompts/moved.ts:20",
      },
      {
        name: "function-name drift",
        sourceRecord: {
          id: "P-300",
          name: "Greeting Prompt",
          version: "v1",
          source: {
            file: "src/prompts/greeting.ts",
            line: 12,
            functionName: "renderGreetingV2",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
        catalogRecord: {
          id: "P-300",
          name: "Greeting Prompt",
          version: "v1",
          source: {
            file: "src/prompts/greeting.ts",
            line: 12,
            functionName: "renderGreeting",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
        code: "FUNCTION_CHANGED",
        changedFields: ["source.functionName"],
        id: "src/prompts/greeting.ts:12:renderGreetingV2",
      },
    ] as const;

    for (const testCase of cases) {
      const sourceCatalog = validateCatalog({
        version: 1,
        records: [testCase.sourceRecord],
      });

      const catalog = validateCatalog({
        version: 1,
        records: [testCase.catalogRecord],
      });

      const report = buildDriftReport({ sourceCatalog, catalog });
      const parsed = parseResponse(report);

      expect(parsed.payload.added).toEqual([]);
      expect(parsed.payload.removed).toEqual([]);
      expect(parsed.payload.changed).toHaveLength(1);
      expect(parsed.payload.changed[0]).toMatchObject({
        id: testCase.id,
        code: testCase.code,
        source: testCase.sourceRecord.source,
        fieldsChanged: testCase.changedFields,
      });

      if (testCase.code === "LOCATION_CHANGED") {
        expect(parsed.payload.changed[0].before).toMatchObject({
          sourceKey: "src/prompts/original.ts:7",
        });
        expect(parsed.payload.changed[0].after).toMatchObject({
          sourceKey: "src/prompts/moved.ts:20",
        });
      } else {
        expect(parsed.payload.changed[0].before).toMatchObject({
          sourceKey: "src/prompts/greeting.ts:12:renderGreeting",
        });
        expect(parsed.payload.changed[0].after).toMatchObject({
          sourceKey: "src/prompts/greeting.ts:12:renderGreetingV2",
        });
      }
    }
  });

  it("deduplicates repeated source identities consistently", () => {
    const sourceCatalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-400-A",
          name: "Duplicate Prompt",
          version: "v1",
          source: {
            file: "src/prompts/duplicate.ts",
            line: 5,
          },
          template: "Hello {name}",
          variables: ["name"],
        },
        {
          id: "P-400-B",
          name: "Duplicate Prompt Copy",
          version: "v1",
          source: {
            file: "src/prompts/duplicate.ts",
            line: 5,
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-400",
          name: "Duplicate Prompt",
          version: "v1",
          source: {
            file: "src/prompts/duplicate.ts",
            line: 5,
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    expect(indexBySourceIdentity(sourceCatalog.records).size).toBe(1);

    const report = buildDriftReport({ sourceCatalog, catalog });
    const parsed = parseResponse(report);

    expect(parsed.payload.summary).toMatchObject({
      sourcePromptCount: 2,
      catalogPromptCount: 1,
      uniqueSourcePromptCount: 1,
      uniqueCatalogPromptCount: 1,
      matchedPromptCount: 1,
      addedPromptCount: 0,
      removedPromptCount: 0,
      changedPromptCount: 0,
      duplicateSourceCount: 1,
      duplicateCatalogCount: 0,
    });
    expect(parsed.payload.added).toEqual([]);
    expect(parsed.payload.removed).toEqual([]);
    expect(parsed.payload.changed).toEqual([]);
    expect(JSON.parse(serializeJson(report))).toEqual(parsed);
  });
});
