// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { spawnSync } from "node:child_process";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { tmpdir } from "node:os";
// @ts-ignore - Node typings are not included in the scaffold tsconfig.
import { basename, dirname, join, resolve } from "node:path";

import {
  DEFAULT_CATALOG_RELATIVE_PATH,
  loadCatalog,
  saveCatalog,
  type Catalog,
  type PromptRecord,
} from "./catalog/storage.js";
import {
  createDetailResponse,
  createJsonResponse,
  createListResponse,
  writeJson,
  type JsonHealthResponse,
} from "./output/json.js";
import { listRegistryPrompts } from "./registry/list.js";
import { findRegistryPrompt, RegistryNotFoundError, showRegistryPrompt } from "./registry/show.js";
import { normalizeRegistryTags, tagRegistryPrompt } from "./registry/tag.js";
import { buildHealthReport, type HealthReportPayload } from "./report/health.js";
import { scanPromptSources, type ScanLanguage } from "./scanner/index.js";
import {
  runPromptRegression,
  type RegressionCaseDefinition,
  type RegressionExecutor,
} from "./testing/regression.js";
import { appendPromptVersion } from "./versioning/history.js";
import {
  buildPromptVersionDiffResponse,
} from "./versioning/diff.js";

declare const process:
  | {
      argv: string[];
      exitCode?: number;
      env?: Record<string, string | undefined>;
      stdout?: {
        write(chunk: string): void;
      };
      stderr?: {
        write(chunk: string): void;
      };
    }
  | undefined;

export interface RegistryListCommand {
  command: "list";
  catalogPath?: string;
  tag?: string;
}

export interface RegistryShowCommand {
  command: "show";
  identifier: string;
  catalogPath?: string;
}

export interface RegistryTagCommand {
  command: "tag";
  identifier: string;
  tags: string[];
  catalogPath?: string;
}

export interface ScanCommand {
  command: "scan";
  path: string;
  language?: ScanLanguage;
  catalogPath?: string;
}

export interface EditCommand {
  command: "edit";
  identifier: string;
  catalogPath?: string;
}

export interface DiffCommand {
  command: "diff";
  identifier: string;
  catalogPath?: string;
}

export interface TestCommand {
  command: "test";
  identifier?: string;
  all?: boolean;
  tag?: string;
  updateSnapshot?: boolean;
  catalogPath?: string;
}

export interface ReportCommand {
  command: "report";
  format?: "json" | "text";
  catalogPath?: string;
}

export type RegistryCommand =
  | RegistryListCommand
  | RegistryShowCommand
  | RegistryTagCommand
  | ScanCommand
  | EditCommand
  | DiffCommand
  | TestCommand
  | ReportCommand;

export class RegistryCommandParseError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "RegistryCommandParseError";
  }
}

type ParsedOptionValue = string | boolean;

interface OptionSpec {
  name: string;
  kind: "value" | "boolean";
}

interface ParsedArguments {
  positionals: string[];
  options: Map<string, ParsedOptionValue>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMainModule(): boolean {
  return (import.meta as { main?: boolean }).main === true;
}

export function formatCommandError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function parseCommandArguments(args: string[], optionSpecs: readonly OptionSpec[]): ParsedArguments {
  const specs = new Map(optionSpecs.map((spec) => [spec.name, spec] as const));
  const options = new Map<string, ParsedOptionValue>();
  const positionals: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];

    if (!argument.startsWith("-")) {
      positionals.push(argument);
      continue;
    }

    if (!argument.startsWith("--")) {
      throw new RegistryCommandParseError(`Unknown option: ${argument}`);
    }

    const equalsIndex = argument.indexOf("=");
    const optionName = equalsIndex === -1 ? argument : argument.slice(0, equalsIndex);
    const spec = specs.get(optionName);

    if (spec === undefined) {
      throw new RegistryCommandParseError(`Unknown option: ${optionName}`);
    }

    if (options.has(optionName)) {
      throw new RegistryCommandParseError(`${optionName} was provided more than once.`);
    }

    if (spec.kind === "boolean") {
      if (equalsIndex !== -1) {
        throw new RegistryCommandParseError(`Option ${optionName} does not accept a value.`);
      }

      options.set(optionName, true);
      continue;
    }

    const value = equalsIndex === -1 ? args[index + 1] : argument.slice(equalsIndex + 1);
    if (value === undefined || (equalsIndex === -1 && value.startsWith("--")) || value.length === 0) {
      throw new RegistryCommandParseError(`Missing value for ${optionName}.`);
    }

    options.set(optionName, value);
    if (equalsIndex === -1) {
      index += 1;
    }
  }

  return {
    positionals,
    options,
  };
}

function getStringOption(options: Map<string, ParsedOptionValue>, name: string): string | undefined {
  const value = options.get(name);
  return typeof value === "string" ? value : undefined;
}

function getBooleanOption(options: Map<string, ParsedOptionValue>, name: string): boolean {
  return options.get(name) === true;
}

function normalizeScanLanguage(value: string): ScanLanguage {
  if (value === "python" || value === "javascript" || value === "typescript" || value === "js" || value === "ts") {
    return value;
  }

  throw new RegistryCommandParseError(
    `Unsupported scan language: ${value}. Supported languages: python, javascript, typescript, js, ts.`,
  );
}

function normalizeReportFormat(value: string): "json" | "text" {
  if (value === "json" || value === "text") {
    return value;
  }

  throw new RegistryCommandParseError("Supported report formats: json, text.");
}

function buildUsageError(): RegistryCommandParseError {
  return new RegistryCommandParseError("Usage: promptctl <scan|edit|diff|test|report|list|show|tag> [options]");
}

function parseListCommand(args: string[]): RegistryListCommand {
  const { positionals, options } = parseCommandArguments(args, [
    { name: "--catalog", kind: "value" },
    { name: "--tag", kind: "value" },
  ]);

  if (positionals.length !== 0) {
    throw new RegistryCommandParseError("The list command does not accept positional arguments.");
  }

  const tag = getStringOption(options, "--tag");
  const catalogPath = getStringOption(options, "--catalog");

  return {
    command: "list",
    ...(catalogPath !== undefined ? { catalogPath } : {}),
    ...(tag !== undefined ? { tag } : {}),
  };
}

function parseShowCommand(args: string[]): RegistryShowCommand {
  const { positionals, options } = parseCommandArguments(args, [{ name: "--catalog", kind: "value" }]);

  if (positionals.length !== 1) {
    throw new RegistryCommandParseError("The show command requires exactly one identifier.");
  }

  const catalogPath = getStringOption(options, "--catalog");

  return {
    command: "show",
    identifier: positionals[0],
    ...(catalogPath !== undefined ? { catalogPath } : {}),
  };
}

function parseTagCommand(args: string[]): RegistryTagCommand {
  const { positionals, options } = parseCommandArguments(args, [{ name: "--catalog", kind: "value" }]);

  if (positionals.length < 2) {
    throw new RegistryCommandParseError("The tag command requires an identifier and at least one tag.");
  }

  const catalogPath = getStringOption(options, "--catalog");

  return {
    command: "tag",
    identifier: positionals[0],
    tags: positionals.slice(1),
    ...(catalogPath !== undefined ? { catalogPath } : {}),
  };
}

function parseScanCommand(args: string[]): ScanCommand {
  const { positionals, options } = parseCommandArguments(args, [
    { name: "--catalog", kind: "value" },
    { name: "--lang", kind: "value" },
  ]);

  if (positionals.length !== 1) {
    throw new RegistryCommandParseError("The scan command requires exactly one path.");
  }

  const catalogPath = getStringOption(options, "--catalog");
  const language = getStringOption(options, "--lang");

  return {
    command: "scan",
    path: positionals[0],
    ...(catalogPath !== undefined ? { catalogPath } : {}),
    ...(language !== undefined ? { language: normalizeScanLanguage(language) } : {}),
  };
}

function parseEditCommand(args: string[]): EditCommand {
  const { positionals, options } = parseCommandArguments(args, [{ name: "--catalog", kind: "value" }]);

  if (positionals.length !== 1) {
    throw new RegistryCommandParseError("The edit command requires exactly one identifier.");
  }

  const catalogPath = getStringOption(options, "--catalog");

  return {
    command: "edit",
    identifier: positionals[0],
    ...(catalogPath !== undefined ? { catalogPath } : {}),
  };
}

function parseDiffCommand(args: string[]): DiffCommand {
  const { positionals, options } = parseCommandArguments(args, [{ name: "--catalog", kind: "value" }]);

  if (positionals.length !== 1) {
    throw new RegistryCommandParseError("The diff command requires exactly one identifier.");
  }

  const catalogPath = getStringOption(options, "--catalog");

  return {
    command: "diff",
    identifier: positionals[0],
    ...(catalogPath !== undefined ? { catalogPath } : {}),
  };
}

function parseTestCommand(args: string[]): TestCommand {
  const { positionals, options } = parseCommandArguments(args, [
    { name: "--catalog", kind: "value" },
    { name: "--tag", kind: "value" },
    { name: "--all", kind: "boolean" },
    { name: "--update-snapshot", kind: "boolean" },
  ]);

  if (positionals.length > 1) {
    throw new RegistryCommandParseError("The test command accepts at most one identifier.");
  }

  const all = getBooleanOption(options, "--all");
  const tag = getStringOption(options, "--tag");

  if (all && positionals.length === 1) {
    throw new RegistryCommandParseError("The test command does not accept an identifier when --all is present.");
  }

  if (all && tag !== undefined) {
    throw new RegistryCommandParseError("The test command does not allow --all together with --tag.");
  }

  if (!all && positionals.length === 0 && tag === undefined) {
    throw new RegistryCommandParseError("The test command requires an identifier, --all, or --tag.");
  }

  const catalogPath = getStringOption(options, "--catalog");
  const updateSnapshot = getBooleanOption(options, "--update-snapshot");

  return {
    command: "test",
    ...(positionals.length === 1 ? { identifier: positionals[0] } : {}),
    ...(all ? { all: true } : {}),
    ...(tag !== undefined ? { tag } : {}),
    ...(updateSnapshot ? { updateSnapshot: true } : {}),
    ...(catalogPath !== undefined ? { catalogPath } : {}),
  };
}

function parseReportCommand(args: string[]): ReportCommand {
  const { positionals, options } = parseCommandArguments(args, [
    { name: "--catalog", kind: "value" },
    { name: "--format", kind: "value" },
  ]);

  if (positionals.length !== 0) {
    throw new RegistryCommandParseError("The report command does not accept positional arguments.");
  }

  const catalogPath = getStringOption(options, "--catalog");
  const format = getStringOption(options, "--format");

  return {
    command: "report",
    ...(catalogPath !== undefined ? { catalogPath } : {}),
    ...(format !== undefined ? { format: normalizeReportFormat(format) } : {}),
  };
}

export function parseRegistryCommand(argv: string[]): RegistryCommand {
  if (argv.length === 0) {
    throw buildUsageError();
  }

  const [command, ...rest] = argv;

  if (command === "list") {
    return parseListCommand(rest);
  }

  if (command === "show") {
    return parseShowCommand(rest);
  }

  if (command === "tag") {
    return parseTagCommand(rest);
  }

  if (command === "scan") {
    return parseScanCommand(rest);
  }

  if (command === "edit") {
    return parseEditCommand(rest);
  }

  if (command === "diff") {
    return parseDiffCommand(rest);
  }

  if (command === "test") {
    return parseTestCommand(rest);
  }

  if (command === "report") {
    return parseReportCommand(rest);
  }

  throw new RegistryCommandParseError(`Unknown command: ${command}`);
}

function formatHealthReportText(report: JsonHealthResponse): string {
  const payload = report.payload as HealthReportPayload;
  const lines: string[] = [];

  lines.push(`status: ${payload.status}`);
  lines.push(`total prompts: ${payload.totalPromptCount}`);
  lines.push(`recent change window: ${payload.recentChangeWindow}`);

  if (payload.checkedAt !== undefined) {
    lines.push(`checked at: ${payload.checkedAt}`);
  }

  const versionDistribution = payload.versionDistribution
    .map((entry) => `${entry.version}=${entry.count}`)
    .join(", ");
  lines.push(`version distribution: ${versionDistribution.length > 0 ? versionDistribution : "none"}`);

  const coverage =
    payload.coverage.source === "provided"
      ? `${payload.coverage.coveredPromptCount}/${payload.coverage.totalPromptCount}` +
        (payload.coverage.coveragePercent !== undefined ? ` (${payload.coverage.coveragePercent}%)` : "")
      : "unavailable";
  lines.push(`coverage: ${coverage}`);

  if (payload.sourceSync.source === "provided") {
    const status = payload.sourceSync.status === "out_of_sync" ? "out of sync" : "synced";
    const syncDetails = [
      payload.sourceSync.sourcePromptCount !== undefined ? `source prompts: ${payload.sourceSync.sourcePromptCount}` : undefined,
      payload.sourceSync.catalogPromptCount !== undefined ? `catalog prompts: ${payload.sourceSync.catalogPromptCount}` : undefined,
      payload.sourceSync.matchedPromptCount !== undefined ? `matched: ${payload.sourceSync.matchedPromptCount}` : undefined,
      payload.sourceSync.addedPromptCount !== undefined ? `added: ${payload.sourceSync.addedPromptCount}` : undefined,
      payload.sourceSync.removedPromptCount !== undefined ? `removed: ${payload.sourceSync.removedPromptCount}` : undefined,
      payload.sourceSync.changedPromptCount !== undefined ? `changed: ${payload.sourceSync.changedPromptCount}` : undefined,
      payload.sourceSync.duplicateSourceCount !== undefined
        ? `duplicate source: ${payload.sourceSync.duplicateSourceCount}`
        : undefined,
      payload.sourceSync.duplicateCatalogCount !== undefined
        ? `duplicate catalog: ${payload.sourceSync.duplicateCatalogCount}`
        : undefined,
    ]
      .filter((entry): entry is string => entry !== undefined)
      .join(", ");
    lines.push(`source sync: ${status}${syncDetails.length > 0 ? ` (${syncDetails})` : ""}`);
  } else {
    lines.push("source sync: unavailable");
  }

  if (payload.problems.length > 0) {
    lines.push("problems:");
    for (const problem of payload.problems) {
      lines.push(`- ${problem.code}: ${problem.message}`);
    }
  }

  if (payload.recentChanges.length > 0) {
    lines.push("recent changes:");
    for (const change of payload.recentChanges) {
      lines.push(`- ${change.id} (${change.version} <- ${change.previousVersion}): ${change.changedFields.join(", ")}`);
    }
  }

  return lines.join("\n");
}

function writeTextOutput(text: string): void {
  if (process === undefined) {
    return;
  }

  process.stdout?.write(`${text}\n`);
}

function resolveRegressionBaseDirectory(catalogPath?: string): string {
  return dirname(resolve(catalogPath ?? DEFAULT_CATALOG_RELATIVE_PATH));
}

function resolveReportSourceRoot(catalogPath?: string): string {
  const resolvedCatalogPath = resolve(catalogPath ?? DEFAULT_CATALOG_RELATIVE_PATH);
  const catalogDirectory = dirname(resolvedCatalogPath);

  if (basename(catalogDirectory) === ".promptctl") {
    return dirname(catalogDirectory);
  }

  return catalogDirectory;
}

function isMissingFileError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as { code?: unknown; name?: unknown };
  return candidate.code === "ENOENT" || candidate.name === "NotFoundError";
}

async function readJsonFile(filePath: string): Promise<unknown | null> {
  try {
    const text = await readFile(filePath, "utf8");
    if (text.trim().length === 0) {
      return null;
    }

    return JSON.parse(text);
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }

    if (error instanceof SyntaxError) {
      throw new Error(`Invalid JSON at ${filePath}: ${error.message}`);
    }

    throw error;
  }
}

interface PromptEditDraft {
  template: string;
  variables?: string[];
  changes?: string;
  reason?: string;
  createdAt?: string;
  [key: string]: unknown;
}

function normalizeStringArray(value: unknown, fieldName: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Edited prompt ${fieldName} must be an array of strings.`);
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      throw new Error(`Edited prompt ${fieldName} entries must be non-empty strings.`);
    }

    const trimmed = entry.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }

  return normalized;
}

function createPromptEditDraft(record: PromptRecord): PromptEditDraft {
  const draft: PromptEditDraft = {
    id: record.id,
    name: record.name,
    version: record.version,
    template: record.template,
    variables: record.variables,
  };

  const extraFields = record as Record<string, unknown>;
  for (const field of ["changes", "reason", "createdAt"] as const) {
    const value = extraFields[field];
    if (typeof value === "string") {
      draft[field] = value;
    }
  }

  return draft;
}

function normalizeEditablePromptDraft(value: unknown): PromptEditDraft {
  if (!isPlainObject(value)) {
    throw new Error("Edited prompt must be a JSON object.");
  }

  const templateValue = value.template ?? value.templateText;
  if (typeof templateValue !== "string" || templateValue.trim().length === 0) {
    throw new Error("Edited prompt must include a non-empty template.");
  }

  const draft: PromptEditDraft = {
    ...value,
    template: templateValue,
  };

  if (value.variables !== undefined) {
    draft.variables = normalizeStringArray(value.variables, "variables");
  }

  if (value.changes !== undefined) {
    if (typeof value.changes !== "string") {
      throw new Error("Edited prompt changes must be a string when provided.");
    }

    draft.changes = value.changes;
  }

  if (value.reason !== undefined) {
    if (typeof value.reason !== "string") {
      throw new Error("Edited prompt reason must be a string when provided.");
    }

    draft.reason = value.reason;
  }

  if (value.createdAt !== undefined) {
    if (typeof value.createdAt !== "string") {
      throw new Error("Edited prompt createdAt must be a string when provided.");
    }

    draft.createdAt = value.createdAt;
  }

  return draft;
}

function draftsAreEqual(left: PromptEditDraft, right: PromptEditDraft): boolean {
  if (left.template !== right.template) {
    return false;
  }

  const leftVariables = left.variables ?? [];
  const rightVariables = right.variables ?? [];
  if (leftVariables.length !== rightVariables.length) {
    return false;
  }

  for (let index = 0; index < leftVariables.length; index += 1) {
    if (leftVariables[index] !== rightVariables[index]) {
      return false;
    }
  }

  return (
    left.changes === right.changes &&
    left.reason === right.reason &&
    left.createdAt === right.createdAt
  );
}

function getConfiguredEditorCommand():
  | {
      command: string;
      args: string[];
    }
  | undefined {
  const editorValue = process?.env?.EDITOR ?? process?.env?.VISUAL;
  if (editorValue === undefined || editorValue.trim().length === 0) {
    return undefined;
  }

  const parts = editorValue.trim().split(/\s+/u).filter((part) => part.length > 0);
  if (parts.length === 0) {
    return undefined;
  }

  return {
    command: parts[0],
    args: parts.slice(1),
  };
}

function extractRegressionFixtures(value: unknown, filePath: string): readonly unknown[] | undefined {
  if (Array.isArray(value)) {
    return value;
  }

  if (!isPlainObject(value)) {
    return undefined;
  }

  for (const field of ["fixtures", "cases", "inputs"] as const) {
    if (Object.hasOwn(value, field)) {
      const candidate = value[field];
      if (!Array.isArray(candidate)) {
        throw new Error(`Regression fixtures at ${filePath} must store ${field} as an array.`);
      }

      return candidate;
    }
  }

  for (const field of ["input", "fixture"] as const) {
    if (Object.hasOwn(value, field)) {
      return [value[field]];
    }
  }

  return undefined;
}

async function loadRegressionFixturesForPrompt(
  fixturePath: string,
  snapshotPath: string,
): Promise<readonly unknown[]> {
  const explicitFixtureSource = await readJsonFile(fixturePath);
  if (explicitFixtureSource !== null) {
    const explicitFixtures = extractRegressionFixtures(explicitFixtureSource, fixturePath);
    if (explicitFixtures !== undefined) {
      return explicitFixtures;
    }
  }

  const snapshotSource = await readJsonFile(snapshotPath);
  if (snapshotSource !== null) {
    const snapshotFixtures = extractRegressionFixtures(snapshotSource, snapshotPath);
    if (snapshotFixtures !== undefined) {
      return snapshotFixtures;
    }
  }

  return [];
}

async function buildRegressionCases(
  catalog: Catalog,
  command: TestCommand,
): Promise<RegressionCaseDefinition[]> {
  const baseDirectory = resolveRegressionBaseDirectory(command.catalogPath);

  const selectedPrompts = (() => {
    if (command.identifier !== undefined) {
      const prompt = findRegistryPrompt(catalog, command.identifier);
      if (prompt === null) {
        throw new RegistryNotFoundError(command.identifier);
      }

      return [prompt];
    }

    if (command.tag !== undefined) {
      const [normalizedTag] = normalizeRegistryTags([command.tag]);
      return catalog.records.filter((record) => record.tags?.includes(normalizedTag) === true);
    }

    return catalog.records;
  })();

  const cases: RegressionCaseDefinition[] = [];
  for (const prompt of selectedPrompts) {
    const fixturePath = join(baseDirectory, "fixtures", `${prompt.id}.json`);
    const snapshotPath = join(baseDirectory, "snapshots", `${prompt.id}.snap.json`);
    const fixtures = await loadRegressionFixturesForPrompt(fixturePath, snapshotPath);

    cases.push({
      promptId: prompt.id,
      fixtures,
      snapshotPath,
    });
  }

  return cases;
}

async function runListCommand(command: RegistryListCommand): Promise<void> {
  const response = await listRegistryPrompts(
    command.catalogPath,
    command.tag !== undefined ? { tag: command.tag } : undefined,
  );
  await writeJson(response);
}

async function runShowCommand(command: RegistryShowCommand): Promise<void> {
  const response = await showRegistryPrompt(command.identifier, command.catalogPath);
  await writeJson(response);
}

async function runTagCommand(command: RegistryTagCommand): Promise<void> {
  const response = await tagRegistryPrompt(command.identifier, command.tags, command.catalogPath);
  await writeJson(response);
}

async function runScanCommand(command: ScanCommand): Promise<void> {
  const outputPath = command.catalogPath ?? join(command.path, DEFAULT_CATALOG_RELATIVE_PATH);
  const existingCatalog = await loadCatalog(outputPath);
  const scanOptions =
    command.language !== undefined
      ? { language: command.language, existingCatalog }
      : { existingCatalog };
  const catalog = await scanPromptSources(command.path, scanOptions);
  await saveCatalog(catalog, outputPath);
  await writeJson(createListResponse(catalog));
}

async function runEditCommand(command: EditCommand): Promise<void> {
  const catalog = await loadCatalog(command.catalogPath);
  const record = findRegistryPrompt(catalog, command.identifier);
  if (record === null) {
    throw new RegistryNotFoundError(command.identifier);
  }

  const editor = getConfiguredEditorCommand();
  if (editor === undefined) {
    const response = await showRegistryPrompt(command.identifier, command.catalogPath);
    await writeJson(createDetailResponse(response.payload));
    return;
  }

  const tempDirectory = await mkdtemp(join(tmpdir(), "promptctl-edit-"));
  const draftPath = join(tempDirectory, `${record.id}.json`);

  try {
    const originalDraft = createPromptEditDraft(record);
    await writeFile(draftPath, `${JSON.stringify(originalDraft, null, 2)}\n`, "utf8");

    const result = spawnSync(editor.command, [...editor.args, draftPath], {
      stdio: "inherit",
    });

    if (result.error !== undefined) {
      throw result.error;
    }

    if (result.status !== 0) {
      throw new Error(`Editor exited with status ${result.status ?? "unknown"}.`);
    }

    const editedSource = await readJsonFile(draftPath);
    if (editedSource === null) {
      await writeJson(createDetailResponse(record));
      return;
    }

    const editedDraft = normalizeEditablePromptDraft(editedSource);
    if (draftsAreEqual(originalDraft, editedDraft)) {
      await writeJson(createDetailResponse(record));
      return;
    }

    const updatedRecord = appendPromptVersion(record, editedDraft);
    catalog.records = catalog.records.map((existingRecord) =>
      existingRecord.id === record.id ? updatedRecord : existingRecord,
    );

    await saveCatalog(catalog, command.catalogPath);
    await writeJson(createDetailResponse(updatedRecord));
  } finally {
    await rm(tempDirectory, { force: true, recursive: true });
  }
}

async function runDiffCommand(command: DiffCommand): Promise<void> {
  const catalog = await loadCatalog(command.catalogPath);
  const record = findRegistryPrompt(catalog, command.identifier);
  if (record === null) {
    throw new RegistryNotFoundError(command.identifier);
  }

  const history = record.history ?? [];
  if (history.length === 0) {
    throw new Error(`Prompt has no prior version: ${command.identifier}.`);
  }

  const priorVersion = history[history.length - 1];
  const payload = buildPromptVersionDiffResponse(record, priorVersion);
  await writeJson(createJsonResponse("diff", payload));
}

async function runTestCommand(command: TestCommand): Promise<void> {
  const catalog = await loadCatalog(command.catalogPath);
  const cases = await buildRegressionCases(catalog, command);
  const executePrompt: RegressionExecutor = async (prompt, fixture) => {
    if (!isPlainObject(fixture)) {
      return prompt.template;
    }

    let rendered = prompt.template;
    for (const variable of prompt.variables) {
      const replacementValue = fixture[variable];
      if (replacementValue === undefined) {
        continue;
      }

      const replacement =
        typeof replacementValue === "string" ||
        typeof replacementValue === "number" ||
        typeof replacementValue === "boolean"
          ? String(replacementValue)
          : JSON.stringify(replacementValue);

      const escapedVariable = variable.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const pattern = new RegExp(`\\$\\{${escapedVariable}\\}|\\{\\{${escapedVariable}\\}\\}|\\{${escapedVariable}\\}`, "g");
      rendered = rendered.replace(pattern, replacement);
    }

    return rendered;
  };

  const response = await runPromptRegression({
    catalog,
    cases,
    executePrompt,
    updateBaseline: command.updateSnapshot,
  });

  await writeJson(response);
}

async function runReportCommand(command: ReportCommand): Promise<void> {
  const catalog = await loadCatalog(command.catalogPath);
  const sourceRoot = resolveReportSourceRoot(command.catalogPath);
  const sourceCatalog = await scanPromptSources(sourceRoot);
  const report = buildHealthReport({
    catalog,
    sourceCatalog,
  });

  if (command.format === "json") {
    await writeJson(report);
    return;
  }

  writeTextOutput(formatHealthReportText(report));
}

export async function main(argv: string[]): Promise<void> {
  const command = parseRegistryCommand(argv);

  switch (command.command) {
    case "list":
      await runListCommand(command);
      return;
    case "show":
      await runShowCommand(command);
      return;
    case "tag":
      await runTagCommand(command);
      return;
    case "scan":
      await runScanCommand(command);
      return;
    case "edit":
      await runEditCommand(command);
      return;
    case "diff":
      await runDiffCommand(command);
      return;
    case "test":
      await runTestCommand(command);
      return;
    case "report":
      await runReportCommand(command);
      return;
  }
}
