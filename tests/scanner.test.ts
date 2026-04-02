import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { createEmptyCatalog, validateCatalog } from "../src/catalog/schema.js";
import { scanPromptSources } from "../src/scanner/index.js";

const tempRoots = new Set<string>();

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "promptctl-scanner-"));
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

async function writeFixture(rootDirectory: string, relativePath: string, content: string): Promise<string> {
  const filePath = join(rootDirectory, relativePath);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
  return filePath;
}

function getRecordByFilePath(
  catalog: Awaited<ReturnType<typeof scanPromptSources>>,
  filePath: string,
) {
  return catalog.records.find((record) => record.source.file === filePath);
}

afterEach(async () => {
  await cleanupTempDirs();
});

describe("scanPromptSources", () => {
  it("extracts prompt metadata from Python, JavaScript, and TypeScript source", async () => {
    const rootDirectory = await makeTempDir();

    await writeFixture(
      rootDirectory,
      "python.py",
      [
        "def build_prompt(topic):",
        '    system = f"""Hello {topic}',
        "Use {{team}} for review.\"\"\"",
        "    return system",
      ].join("\n"),
    );

    await writeFixture(
      rootDirectory,
      "javascript.js",
      'const prompt = "Hello {name} and ${recipient} and {{team}}";',
    );

    await writeFixture(
      rootDirectory,
      "nested/ts/render.ts",
      [
        "export function renderPrompt() {",
        "  const systemPrompt = `Line 1",
        "Line 2 with ${speaker} and {audience}`;",
        "  return systemPrompt;",
        "}",
      ].join("\n"),
    );

    const catalog = await scanPromptSources(rootDirectory);
    const pythonRecord = getRecordByFilePath(catalog, "python.py");
    const javascriptRecord = getRecordByFilePath(catalog, "javascript.js");
    const typescriptRecord = getRecordByFilePath(catalog, "nested/ts/render.ts");

    expect(catalog.records).toHaveLength(3);
    expect(pythonRecord).toBeDefined();
    expect(javascriptRecord).toBeDefined();
    expect(typescriptRecord).toBeDefined();

    expect(pythonRecord).toMatchObject({
      id: "P-003",
      name: "build_prompt",
      version: "v1",
      source: {
        file: "python.py",
        line: 2,
        functionName: "build_prompt",
      },
      template: "Hello {topic}\nUse {team} for review.",
      variables: ["topic", "team"],
    });

    expect(javascriptRecord).toMatchObject({
      id: "P-001",
      name: "javascript:1",
      version: "v1",
      source: {
        file: "javascript.js",
        line: 1,
      },
      template: "Hello {name} and ${recipient} and {{team}}",
      variables: ["name", "recipient", "team"],
    });
    expect(javascriptRecord?.source.functionName).toBeUndefined();

    expect(typescriptRecord).toMatchObject({
      id: "P-002",
      name: "renderPrompt",
      version: "v1",
      source: {
        file: "nested/ts/render.ts",
        line: 2,
        functionName: "renderPrompt",
      },
      template: "Line 1\nLine 2 with ${speaker} and {audience}",
      variables: ["speaker", "audience"],
    });
  });

  it("returns an empty catalog for dynamic prompts and non-prompt files", async () => {
    const rootDirectory = await makeTempDir();

    await writeFixture(
      rootDirectory,
      "dynamic.py",
      [
        "def build_prompt(name):",
        '    prompt = f"""Hello {name.upper()}"""',
        "    return prompt",
      ].join("\n"),
    );

    await writeFixture(
      rootDirectory,
      "dynamic.ts",
      [
        "const prompt = `Hello ${format(name)}`;",
        'const helper = "plain text";',
      ].join("\n"),
    );

    await writeFixture(rootDirectory, "notes.md", "prompt = \"ignored\"");

    await expect(scanPromptSources(rootDirectory)).resolves.toEqual(createEmptyCatalog());
  });

  it("deduplicates repeated discoveries and respects language filters deterministically", async () => {
    const rootDirectory = await makeTempDir();

    await writeFixture(
      rootDirectory,
      "dup.js",
      'const prompt = "Repeat {name}"; const systemPrompt = "Repeat {name}";',
    );

    await writeFixture(
      rootDirectory,
      "only-python.py",
      [
        "def make_prompt():",
        '    system = """Hello {topic}"""',
        "    return system",
      ].join("\n"),
    );

    await writeFixture(
      rootDirectory,
      "nested/render.ts",
      [
        "export function renderPrompt() {",
        "  const systemPrompt = `Line 1",
        "Line 2`;",
        "  return systemPrompt;",
        "}",
      ].join("\n"),
    );

    const first = await scanPromptSources(rootDirectory);
    const second = await scanPromptSources(rootDirectory);

    expect(second).toEqual(first);
    expect(first.records).toHaveLength(3);
    expect(first.records.filter((record) => record.source.file === "dup.js")).toHaveLength(1);

    const pythonOnly = await scanPromptSources(rootDirectory, { language: "python" });
    const javascriptOnly = await scanPromptSources(rootDirectory, { language: "javascript" });
    const typescriptOnly = await scanPromptSources(rootDirectory, { language: "typescript" });

    expect(pythonOnly.records.map((record) => record.source.file)).toEqual(["only-python.py"]);
    expect(javascriptOnly.records.map((record) => record.source.file)).toEqual(["dup.js"]);
    expect(typescriptOnly.records.map((record) => record.source.file)).toEqual(["nested/render.ts"]);
  });

  it("reuses the same prompt id on rescans when the prompt anchor stays the same", async () => {
    const rootDirectory = await makeTempDir();

    await writeFixture(
      rootDirectory,
      "rescan.ts",
      'export const systemPrompt = "Hello {name}";',
    );

    const initial = await scanPromptSources(rootDirectory);
    expect(initial.records).toHaveLength(1);
    expect(initial.records[0]).toMatchObject({
      id: "P-001",
      source: {
        file: "rescan.ts",
        line: 1,
        bindingName: "systemPrompt",
      },
      template: "Hello {name}",
    });

    await writeFixture(
      rootDirectory,
      "rescan.ts",
      [
        "",
        'export const systemPrompt = "Hello {name} and {date}";',
      ].join("\n"),
    );

    const rescanned = await scanPromptSources(rootDirectory, { existingCatalog: initial });

    expect(rescanned.records).toHaveLength(1);
    expect(rescanned.records[0]).toMatchObject({
      id: "P-001",
      source: {
        file: "rescan.ts",
        line: 2,
        bindingName: "systemPrompt",
      },
      template: "Hello {name} and {date}",
      variables: ["name", "date"],
    });
  });

  it("reuses legacy prompt ids when the catalog entry predates binding-name tracking", async () => {
    const rootDirectory = await makeTempDir();

    await writeFixture(
      rootDirectory,
      "legacy.ts",
      'export const systemPrompt = "Hello {name}";',
    );

    const legacyCatalog = validateCatalog({
      version: 1,
      records: [
        {
          id: "P-001",
          name: "systemPrompt",
          version: "v1",
          source: {
            file: "legacy.ts",
            line: 1,
          },
          template: "Hello {name}",
          variables: ["name"],
        },
      ],
    });

    const rescanned = await scanPromptSources(rootDirectory, { existingCatalog: legacyCatalog });

    expect(rescanned.records).toHaveLength(1);
    expect(rescanned.records[0]).toMatchObject({
      id: "P-001",
      source: {
        file: "legacy.ts",
        line: 1,
        bindingName: "systemPrompt",
      },
      template: "Hello {name}",
    });
  });

  it("throws when the scan root does not exist", async () => {
    const rootDirectory = await makeTempDir();
    const missingPath = join(rootDirectory, "missing");

    await expect(scanPromptSources(missingPath)).rejects.toThrow(/scan root does not exist/i);
  });
});
