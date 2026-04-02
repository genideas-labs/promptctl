import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { validateCatalog } from "../src/catalog/schema.js";
import { loadCatalog } from "../src/catalog/storage.js";
import { writeJson } from "../src/output/json.js";
import { listRegistryPrompts } from "../src/registry/list.js";
import {
  findRegistryPrompt,
  RegistryAmbiguousIdentifierError,
  RegistryNotFoundError,
  showRegistryPrompt,
} from "../src/registry/show.js";
import {
  normalizeRegistryTags,
  RegistryTagValidationError,
  tagRegistryPrompt,
} from "../src/registry/tag.js";
import { main, parseRegistryCommand, RegistryCommandParseError } from "../src/index.js";

const tempRoots = new Set<string>();

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "promptctl-registry-"));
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

async function writeCatalogFixture(catalogPath: string, catalog: unknown): Promise<void> {
  await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
}

async function captureStdout(run: () => Promise<void>): Promise<string> {
  let output = "";
  const stdout = process.stdout as unknown as {
    write(chunk: unknown): boolean;
  };
  const spy = vi.spyOn(stdout, "write").mockImplementation((chunk: unknown) => {
    output += String(chunk);
    return true;
  });

  try {
    await run();
  } finally {
    spy.mockRestore();
  }

  return output;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTempDirs();
});

describe("registry list, show, and tag commands", () => {
  it("lists every record through the catalog storage layer and preserves metadata", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      catalogNote: "preserved on list output",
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
          template: "Hello {name}",
          variables: ["name"],
          status: "active",
          tags: ["production"],
          history: [
            {
              version: "v1",
              template: "Hello there {name}",
              variables: ["name"],
              notes: "history extension field",
            },
          ],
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
          status: "draft",
          extra: "kept",
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    const response = await listRegistryPrompts(catalogPath);
    expect(response.kind).toBe("list");
    expect(response.payload.catalogNote).toBe("preserved on list output");
    expect(response.payload.records.map((record) => record.id)).toEqual(["P-001", "P-002"]);
    expect(response.payload.records[1]).toMatchObject({
      id: "P-002",
      name: "Second Prompt",
      version: "v2",
      status: "active",
      tags: ["production"],
      history: [
        {
          version: "v1",
          template: "Hello there {name}",
          variables: ["name"],
          notes: "history extension field",
        },
      ],
      notes: "record extension field",
    });

    const output = await captureStdout(async () => {
      await writeJson(response);
    });
    const parsed = JSON.parse(output) as typeof response;
    expect(parsed.kind).toBe("list");
    expect(parsed.payload.records).toHaveLength(2);
  });

  it("resolves show by exact id first and by unique name second", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-002",
          name: "Shared Name",
          version: "v2",
          source: {
            file: "src/prompts/second.ts",
            line: 12,
          },
          template: "Hello {name}",
          variables: ["name"],
          status: "active",
          history: [
            {
              version: "v1",
              template: "Hello there {name}",
              variables: ["name"],
            },
          ],
        },
        {
          id: "Shared Name",
          name: "Different Prompt",
          version: "v1",
          source: {
            file: "src/prompts/other.ts",
            line: 4,
          },
          template: "Hello from id match",
          variables: [],
          status: "draft",
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    await expect(showRegistryPrompt("P-002", catalogPath)).resolves.toMatchObject({
      kind: "detail",
      payload: {
        id: "P-002",
        name: "Shared Name",
        version: "v2",
        status: "active",
        template: "Hello {name}",
        history: [
          {
            version: "v1",
            template: "Hello there {name}",
            variables: ["name"],
          },
        ],
      },
    });

    await expect(showRegistryPrompt("Different Prompt", catalogPath)).resolves.toMatchObject({
      kind: "detail",
      payload: {
        id: "Shared Name",
        name: "Different Prompt",
        version: "v1",
        status: "draft",
      },
    });

    expect(findRegistryPrompt(catalog, "Shared Name")?.id).toBe("Shared Name");
  });

  it("reports not found and ambiguous lookups distinctly", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-001",
          name: "Duplicate",
          version: "v1",
          source: {
            file: "src/prompts/first.ts",
            line: 3,
          },
          template: "First",
          variables: [],
        },
        {
          id: "P-002",
          name: "Duplicate",
          version: "v1",
          source: {
            file: "src/prompts/second.ts",
            line: 4,
          },
          template: "Second",
          variables: [],
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    await expect(showRegistryPrompt("missing", catalogPath)).rejects.toBeInstanceOf(RegistryNotFoundError);
    await expect(showRegistryPrompt("Duplicate", catalogPath)).rejects.toBeInstanceOf(
      RegistryAmbiguousIdentifierError,
    );
    expect(() => findRegistryPrompt(catalog, "  ")).toThrow(/non-empty string/i);
  });

  it("normalizes and persists registry tags while preserving unknown fields", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      catalogNote: "catalog extension field",
      records: [
        {
          id: "P-003",
          name: "Tagged Prompt",
          version: "v3",
          source: {
            file: "src/prompts/tagged.ts",
            line: 9,
          },
          template: "Hello {name}",
          variables: ["name"],
          tags: ["staging"],
          history: [
            {
              version: "v2",
              template: "Hello {name}",
              variables: ["name"],
              notes: "history extension field",
            },
          ],
          notes: "record extension field",
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    expect(normalizeRegistryTags([" production ", "production", "experimental"])).toEqual([
      "production",
      "experimental",
    ]);
    expect(() => normalizeRegistryTags(["beta"])).toThrow(RegistryTagValidationError);

    const response = await tagRegistryPrompt("P-003", [" production ", "production", "experimental"], catalogPath);
    expect(response.kind).toBe("detail");
    expect(response.payload).toMatchObject({
      id: "P-003",
      name: "Tagged Prompt",
      version: "v3",
      tags: ["staging", "production", "experimental"],
      history: [
        {
          version: "v2",
          template: "Hello {name}",
          variables: ["name"],
          notes: "history extension field",
        },
      ],
      notes: "record extension field",
    });
    expect(response.payload).not.toHaveProperty("status");

    const reloaded = await loadCatalog(catalogPath);
    expect(reloaded.records[0]).toMatchObject({
      id: "P-003",
      tags: ["staging", "production", "experimental"],
      notes: "record extension field",
      history: [
        {
          version: "v2",
          template: "Hello {name}",
          variables: ["name"],
          notes: "history extension field",
        },
      ],
    });
    expect(reloaded.records[0].history?.[0]).toHaveProperty("notes", "history extension field");
  });

  it("wires registry commands through the CLI entrypoint and writes newline-terminated JSON", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-004",
          name: "CLI Prompt",
          version: "v1",
          source: {
            file: "src/prompts/cli.ts",
            line: 7,
          },
          template: "Hi {name}",
          variables: ["name"],
          tags: ["staging"],
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    const listOutput = await captureStdout(async () => {
      await main(["list", "--catalog", catalogPath]);
    });
    expect(listOutput.endsWith("\n")).toBe(true);
    expect(JSON.parse(listOutput)).toMatchObject({
      kind: "list",
      payload: {
        records: [
          {
            id: "P-004",
            name: "CLI Prompt",
            version: "v1",
            tags: ["staging"],
          },
        ],
      },
    });

    const tagOutput = await captureStdout(async () => {
      await main(["tag", "P-004", "production", " production ", "--catalog", catalogPath]);
    });
    expect(JSON.parse(tagOutput)).toMatchObject({
      kind: "detail",
      payload: {
        id: "P-004",
        tags: ["staging", "production"],
      },
    });

    const showOutput = await captureStdout(async () => {
      await main(["show", "P-004", "--catalog", catalogPath]);
    });
    expect(JSON.parse(showOutput)).toMatchObject({
      kind: "detail",
      payload: {
        id: "P-004",
        name: "CLI Prompt",
        tags: ["staging", "production"],
      },
    });

    await expect(main(["unknown", "--catalog", catalogPath])).rejects.toBeInstanceOf(RegistryCommandParseError);
    await expect(main(["show"])).rejects.toBeInstanceOf(RegistryCommandParseError);
    expect(parseRegistryCommand(["tag", "P-004", "production", "--catalog", catalogPath])).toMatchObject({
      command: "tag",
      identifier: "P-004",
      tags: ["production"],
      catalogPath,
    });
  });

  it("parses the documented top-level command surface", () => {
    expect(parseRegistryCommand(["list", "--tag", "production"])).toMatchObject({
      command: "list",
      tag: "production",
    });
    expect(parseRegistryCommand(["scan", "./my-project", "--lang", "python"])).toMatchObject({
      command: "scan",
      path: "./my-project",
      language: "python",
    });
    expect(parseRegistryCommand(["edit", "P-003"])).toMatchObject({
      command: "edit",
      identifier: "P-003",
    });
    expect(parseRegistryCommand(["diff", "P-003"])).toMatchObject({
      command: "diff",
      identifier: "P-003",
    });
    expect(() =>
      parseRegistryCommand(["test", "--all", "--tag", "production", "--update-snapshot"]),
    ).toThrow(/--all.*--tag/i);
    expect(parseRegistryCommand(["report", "--format", "json"])).toMatchObject({
      command: "report",
      format: "json",
    });
  });

  it("filters list output by tag through the CLI entrypoint", async () => {
    const directory = await makeTempDir();
    const catalogPath = join(directory, "catalog.json");
    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-005",
          name: "Production Prompt",
          version: "v1",
          source: {
            file: "src/prompts/production.ts",
            line: 1,
          },
          template: "Hello {name}",
          variables: ["name"],
          tags: ["production"],
        },
        {
          id: "P-006",
          name: "Staging Prompt",
          version: "v1",
          source: {
            file: "src/prompts/staging.ts",
            line: 1,
          },
          template: "Hello {name}",
          variables: ["name"],
          tags: ["staging"],
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    const listOutput = await captureStdout(async () => {
      await main(["list", "--tag", "production", "--catalog", catalogPath]);
    });

    expect(JSON.parse(listOutput)).toMatchObject({
      kind: "list",
      payload: {
        records: [
          {
            id: "P-005",
            tags: ["production"],
          },
        ],
      },
    });
  });

  it("reports source/catalog drift through the CLI entrypoint", async () => {
    const directory = await makeTempDir();
    const catalogDirectory = join(directory, ".promptctl");
    const catalogPath = join(catalogDirectory, "catalog.json");

    await mkdir(catalogDirectory, { recursive: true });
    await writeFile(
      join(directory, "greeting.ts"),
      [
        "function systemPrompt() {",
        '  const prompt = "Hello {name} and {date}";',
        "  return prompt;",
        "}",
      ].join("\n"),
      "utf8",
    );

    const catalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-001",
          name: "systemPrompt",
          version: "v1",
          source: {
            file: "greeting.ts",
            line: 2,
            functionName: "systemPrompt",
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    await writeCatalogFixture(catalogPath, catalog);

    const reportOutput = await captureStdout(async () => {
      await main(["report", "--catalog", catalogPath, "--format", "json"]);
    });

    const parsed = JSON.parse(reportOutput) as {
      kind: string;
      payload: {
        status: string;
        sourceSync: {
          source: string;
          status?: string;
          changedPromptCount?: number;
          addedPromptCount?: number;
          removedPromptCount?: number;
        };
        problems: Array<{ code: string; message: string }>;
      };
    };

    expect(parsed.kind).toBe("health");
    expect(parsed.payload.status).toBe("warn");
    expect(parsed.payload.sourceSync).toMatchObject({
      source: "provided",
      status: "out_of_sync",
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
