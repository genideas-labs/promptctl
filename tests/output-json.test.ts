import { describe, expect, it, vi } from "vitest";

import { validateCatalog } from "../src/catalog/schema.js";
import { createJsonResponse } from "../src/output/json.js";
import { assertJsonSerializable, serializeJson, writeJson } from "../src/output/serialize.js";

function buildCatalog() {
  return validateCatalog({
    version: 1,
    catalogNote: "kept on the envelope",
    records: [
      {
        id: "P-002",
        name: "Second Prompt",
        version: "v2",
        source: {
          file: "src/prompts/second.ts",
          line: 12,
          functionName: "renderSecond",
        },
        templateText: "legacy alias text",
        template: "Hello {name}",
        variables: ["name", "name"],
        tags: ["production", "production"],
        history: [
          {
            version: "v1",
            templateText: "older alias text",
            template: "Hello {name}",
            variables: ["name", "name"],
            changes: "initial",
            notes: "history extension field",
          },
        ],
        status: "active",
        regressionStatus: "PASS",
        notes: "record extension field",
      },
      {
        id: "P-001",
        name: "First Prompt",
        version: "v1",
        source: {
          file: "src/prompts/first.ts",
          line: 3,
        },
        template: "Hi {name}",
        variables: ["name"],
        extra: "preserved",
      },
    ],
  });
}

describe("output JSON serialization", () => {
  it("serializes catalog-backed list and detail responses with canonical fields", () => {
    const catalog = buildCatalog();
    const listResponse = createJsonResponse("list", catalog);
    const detailResponse = createJsonResponse("detail", catalog.records[1]);

    const listJson = serializeJson(listResponse);
    const detailJson = serializeJson(detailResponse);
    const parsedList = JSON.parse(listJson) as {
      kind: string;
      payload: typeof catalog;
    };
    const parsedDetail = JSON.parse(detailJson) as {
      kind: string;
      payload: typeof catalog.records[1];
    };

    expect(listJson.startsWith('{\n  "kind": "list",\n  "payload": {')).toBe(true);
    expect(listJson.endsWith("\n")).toBe(false);
    expect(listJson).not.toContain("\u001b[");
    expect(detailJson).not.toContain("\u001b[");

    expect(parsedList.kind).toBe("list");
    expect(parsedList.payload.catalogNote).toBe("kept on the envelope");
    expect(parsedList.payload.records.map((record) => record.id)).toEqual(["P-001", "P-002"]);
    expect(parsedList.payload.records[1]).toMatchObject({
      id: "P-002",
      name: "Second Prompt",
      version: "v2",
      source: {
        file: "src/prompts/second.ts",
        line: 12,
        functionName: "renderSecond",
      },
      template: "Hello {name}",
      variables: ["name"],
      tags: ["production"],
      history: [
        {
          version: "v1",
          template: "Hello {name}",
          variables: ["name"],
          changes: "initial",
          notes: "history extension field",
        },
      ],
      status: "active",
      regressionStatus: "PASS",
      notes: "record extension field",
    });
    expect(parsedList.payload.records[1]).not.toHaveProperty("templateText");
    expect(parsedList.payload.records[1].history?.[0]).not.toHaveProperty("templateText");

    expect(parsedDetail.kind).toBe("detail");
    expect(parsedDetail.payload).toMatchObject({
      id: "P-002",
      source: {
        file: "src/prompts/second.ts",
        line: 12,
        functionName: "renderSecond",
      },
      template: "Hello {name}",
      variables: ["name"],
      tags: ["production"],
      history: [
        {
          version: "v1",
          template: "Hello {name}",
          variables: ["name"],
          changes: "initial",
          notes: "history extension field",
        },
      ],
      status: "active",
      regressionStatus: "PASS",
      notes: "record extension field",
    });
    expect(parsedDetail.payload).not.toHaveProperty("templateText");

    expect(serializeJson(listResponse)).toBe(listJson);
  });

  it("serializes diff, test, and health payloads as structured machine-readable JSON", () => {
    const catalog = buildCatalog();
    const diffResponse = createJsonResponse("diff", {
      added: [catalog.records[0]],
      removed: [catalog.records[1]],
      changed: [
        {
          id: catalog.records[1].id,
          before: catalog.records[1],
          after: {
            ...catalog.records[1],
            template: "Hello there {name}",
            variables: ["name"],
            revision: "v3",
          },
          reason: "template updated",
          impact: "low",
        },
      ],
      summary: {
        added: 1,
        removed: 1,
        changed: 1,
      },
    });

    const testResponse = createJsonResponse("test", {
      summary: {
        total: 2,
        passed: 1,
        failed: 1,
        drifted: 0,
      },
      checks: [
        {
          id: "P-001",
          status: "PASS",
          expected: "Hi {name}",
          actual: "Hi {name}",
          snapshotPath: "snapshots/P-001.snap.json",
        },
        {
          id: "P-002",
          status: "FAIL",
          expected: "Hello {name}",
          actual: "Hello there {name}",
          message: "snapshot mismatch",
        },
      ],
      fixtureRoot: ".promptctl/fixtures",
    });

    const healthResponse = createJsonResponse("health", {
      status: "warn",
      problems: [
        {
          code: "OUT_OF_SYNC",
          message: "Catalog requires rescan",
          recordId: "P-002",
        },
      ],
      checkedAt: "2026-04-02T10:00:00Z",
    });

    const parsedDiff = JSON.parse(serializeJson(diffResponse)) as {
      kind: string;
      payload: typeof diffResponse.payload;
    };
    const parsedTest = JSON.parse(serializeJson(testResponse)) as {
      kind: string;
      payload: typeof testResponse.payload;
    };
    const parsedHealth = JSON.parse(serializeJson(healthResponse)) as {
      kind: string;
      payload: typeof healthResponse.payload;
    };

    expect(parsedDiff.kind).toBe("diff");
    expect(parsedDiff.payload.added).toHaveLength(1);
    expect(parsedDiff.payload.removed).toHaveLength(1);
    expect(parsedDiff.payload.changed[0]).toMatchObject({
      id: "P-002",
      before: {
        id: "P-002",
        template: "Hello {name}",
      },
      after: {
        template: "Hello there {name}",
        revision: "v3",
      },
      reason: "template updated",
      impact: "low",
    });

    expect(parsedTest.kind).toBe("test");
    expect(parsedTest.payload.summary).toMatchObject({
      total: 2,
      passed: 1,
      failed: 1,
      drifted: 0,
    });
    expect(parsedTest.payload.checks).toHaveLength(2);
    expect(parsedTest.payload.checks[0]).toMatchObject({
      id: "P-001",
      status: "PASS",
      snapshotPath: "snapshots/P-001.snap.json",
    });

    expect(parsedHealth.kind).toBe("health");
    expect(parsedHealth.payload.status).toBe("warn");
    expect(parsedHealth.payload.problems).toHaveLength(1);
    expect(parsedHealth.payload.problems[0]).toMatchObject({
      code: "OUT_OF_SYNC",
      message: "Catalog requires rescan",
      recordId: "P-002",
    });
  });

  it("writes exactly one newline-terminated JSON document", async () => {
    const catalog = buildCatalog();
    const response = createJsonResponse("detail", catalog.records[0]);
    const chunks: string[] = [];
    const sink = {
      write(chunk: string): void {
        chunks.push(chunk);
      },
    };

    await writeJson(response, sink);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toBe(`${serializeJson(response)}\n`);
    expect(JSON.parse(chunks[0].trimEnd())).toMatchObject({
      kind: "detail",
      payload: {
        id: "P-001",
        template: "Hi {name}",
      },
    });
  });

  it("rejects unsupported values before any write occurs", async () => {
    expect(() =>
      assertJsonSerializable({
        value: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(/non-finite number/i);

    const sink = {
      write: vi.fn(),
    };
    const payload: {
      kind: "health";
      payload: {
        status: "warn";
        problems: Array<{
          code: string;
          message: string;
          handler?: () => void;
        }>;
      };
    } = {
      kind: "health",
      payload: {
        status: "warn",
        problems: [
          {
            code: "BROKEN",
            message: "Function values cannot be serialized",
            handler: () => undefined,
          },
        ],
      },
    };

    await expect(writeJson(payload, sink)).rejects.toThrow(/function/i);
    expect(sink.write).not.toHaveBeenCalled();
  });
});
