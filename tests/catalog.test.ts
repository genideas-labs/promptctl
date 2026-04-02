import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import {
  createEmptyCatalog,
  extractPromptVariables,
  validateCatalog,
} from "../src/catalog/schema.js";
import { loadCatalog, saveCatalog } from "../src/catalog/storage.js";

const tempRoots = new Set<string>();

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "promptctl-catalog-"));
  tempRoots.add(directory);
  return directory;
}

async function createCatalogDirectory(baseDirectory: string): Promise<string> {
  const catalogDirectory = join(baseDirectory, ".promptctl");
  await mkdir(catalogDirectory, { recursive: true });
  return catalogDirectory;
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

describe("extractPromptVariables", () => {
  it("detects variable names across supported placeholder syntaxes", () => {
    const template = [
      "Hello {user}",
      "payload ${payload}",
      "repeat {{user}}",
      "embedded {{outer {inner}}}",
    ].join(" ");

    expect(extractPromptVariables(template)).toEqual(["user", "payload", "inner"]);
  });
});

describe("validateCatalog", () => {
  it("accepts supported record fields and future extension fields", () => {
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-002",
          name: "Second Prompt",
          version: "v2",
          source: {
            file: "src/prompts.ts",
            line: 9,
            functionName: "buildPrompt",
          },
          template: "Hello {name} and ${date} plus {{name}}",
          variables: ["name", "date", "name"],
          tags: ["experimental", "production", "experimental"],
          history: [
            {
              version: "v1",
              template: "Hello {name}",
              variables: ["name"],
              reason: "initial draft",
            },
          ],
          status: "active",
          regressionStatus: "PASS",
          notes: "future metadata stays attached",
        },
      ],
    });

    expect(catalog.records[0]).toMatchObject({
      id: "P-002",
      name: "Second Prompt",
      version: "v2",
      source: {
        file: "src/prompts.ts",
        line: 9,
        functionName: "buildPrompt",
      },
      template: "Hello {name} and ${date} plus {{name}}",
      variables: ["name", "date"],
      tags: ["experimental", "production"],
      history: [
        {
          version: "v1",
          template: "Hello {name}",
          variables: ["name"],
          reason: "initial draft",
        },
      ],
      status: "active",
      regressionStatus: "PASS",
      notes: "future metadata stays attached",
    });
  });

  it("rejects duplicate prompt ids", () => {
    expect(() =>
      validateCatalog({
        version: 1,
        records: [
          {
            id: "P-001",
            name: "First",
            version: "v1",
            source: { file: "a.ts", line: 1 },
            template: "Hello {name}",
            variables: ["name"],
          },
          {
            id: "P-001",
            name: "Duplicate",
            version: "v1",
            source: { file: "b.ts", line: 2 },
            template: "Hi {name}",
            variables: ["name"],
          },
        ],
      }),
    ).toThrow(/unique/i);
  });

  it("rejects malformed records", () => {
    expect(() =>
      validateCatalog({
        version: 1,
        records: [
          {
            id: "",
            name: "Broken",
            version: "v1",
            source: { file: "a.ts", line: 1 },
            template: "Hello",
            variables: [],
          },
        ],
      }),
    ).toThrow(/record\.id/i);
  });
});

describe("catalog storage", () => {
  it("returns an empty catalog when the file is missing", async () => {
    const directory = await makeTempDir();
    const filePath = join(directory, ".promptctl", "catalog.json");

    await expect(loadCatalog(filePath)).resolves.toEqual(createEmptyCatalog());
  });

  it("returns an empty catalog when the file exists but is blank", async () => {
    const directory = await makeTempDir();
    const filePath = join(directory, ".promptctl", "catalog.json");
    await createCatalogDirectory(directory);
    await writeFile(filePath, "   \n\t", "utf8");

    await expect(loadCatalog(filePath)).resolves.toEqual(createEmptyCatalog());
  });

  it("rejects invalid JSON", async () => {
    const directory = await makeTempDir();
    const filePath = join(directory, ".promptctl", "catalog.json");
    await createCatalogDirectory(directory);
    await writeFile(filePath, "{ not json", "utf8");

    await expect(loadCatalog(filePath)).rejects.toThrow(/invalid catalog json/i);
  });

  it("rejects malformed top-level shapes", async () => {
    const directory = await makeTempDir();
    const filePath = join(directory, ".promptctl", "catalog.json");
    await createCatalogDirectory(directory);
    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        records: {},
      }),
      "utf8",
    );

    await expect(loadCatalog(filePath)).rejects.toThrow(/records must be an array/i);
  });

  it("creates the catalog directory and writes stable JSON", async () => {
    const directory = await makeTempDir();
    const filePath = join(directory, ".promptctl", "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-002",
          name: "Second",
          version: "v1",
          source: { file: "src/b.ts", line: 12 },
          template: "Hi ${name}",
          variables: ["name"],
        },
        {
          id: "P-001",
          name: "First",
          version: "v1",
          source: { file: "src/a.ts", line: 3 },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    await saveCatalog(catalog, filePath);

    const catalogDirectory = await stat(join(directory, ".promptctl"));
    expect(catalogDirectory.isDirectory()).toBe(true);

    const written = await readFile(filePath, "utf8");
    expect(written).toMatch(/^\{\n  "version": 1,\n  "records": \[/);
    expect(written.endsWith("\n")).toBe(true);

    const parsed = JSON.parse(written) as { records: Array<{ id: string }> };
    expect(parsed.records.map((record) => record.id)).toEqual(["P-001", "P-002"]);
  });

  it("round-trips deterministically and preserves supported fields", async () => {
    const directory = await makeTempDir();
    const firstPath = join(directory, ".promptctl", "catalog.json");
    const secondPath = join(directory, ".promptctl", "catalog-round-trip.json");

    const initialCatalog = {
      version: 1,
      records: [
        {
          id: "P-010",
          name: "Tenth",
          version: "v3",
          source: {
            file: "src/prompts/tenth.ts",
            line: 42,
            functionName: "renderTenth",
          },
          template: "Line 1\nLine 2 with {value} and {{value}} and ${other}",
          variables: ["value", "other"],
          tags: ["production"],
          history: [
            {
              version: "v1",
              template: "Line 1",
              variables: [],
              changes: "initial",
            },
            {
              version: "v2",
              template: "Line 1\nLine 2 with {value}",
              variables: ["value"],
              changes: "added placeholder",
            },
          ],
          status: "active",
          regressionStatus: "DRIFT",
        },
        {
          id: "P-002",
          name: "Second",
          version: "v2",
          source: {
            file: "src/prompts/second.ts",
            line: 3,
          },
          template: "Hello {name}",
          variables: ["name"],
          tags: ["staging", "experimental"],
          history: [],
          status: "draft",
          regressionStatus: "PASS",
        },
      ],
    };

    await saveCatalog(initialCatalog, firstPath);
    const loaded = await loadCatalog(firstPath);
    await saveCatalog(loaded, secondPath);

    const firstContents = JSON.parse(await readFile(firstPath, "utf8")) as unknown;
    const secondContents = JSON.parse(await readFile(secondPath, "utf8")) as unknown;

    expect(secondContents).toEqual(firstContents);
    expect(loaded.records.map((record) => record.id)).toEqual(["P-002", "P-010"]);
    expect(loaded.records[1]).toMatchObject({
      template: "Line 1\nLine 2 with {value} and {{value}} and ${other}",
      variables: ["value", "other"],
      source: {
        file: "src/prompts/tenth.ts",
        line: 42,
        functionName: "renderTenth",
      },
    });
  });
});
