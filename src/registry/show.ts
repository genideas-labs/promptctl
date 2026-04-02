import { loadCatalog, type Catalog, type PromptRecord } from "../catalog/storage.js";
import { createDetailResponse, type JsonDetailResponse } from "../output/json.js";

export class RegistryNotFoundError extends Error {
  public readonly identifier: string;

  public constructor(identifier: string) {
    super(`Prompt not found: ${identifier}`);
    this.name = "RegistryNotFoundError";
    this.identifier = identifier;
  }
}

export class RegistryAmbiguousIdentifierError extends Error {
  public readonly identifier: string;
  public readonly matches: PromptRecord[];

  public constructor(identifier: string, matches: PromptRecord[]) {
    super(`Prompt identifier is ambiguous: ${identifier}`);
    this.name = "RegistryAmbiguousIdentifierError";
    this.identifier = identifier;
    this.matches = matches;
  }
}

function normalizeIdentifier(identifier: string): string {
  const normalized = identifier.trim();
  if (normalized.length === 0) {
    throw new TypeError("Prompt identifier must be a non-empty string.");
  }

  return normalized;
}

export function findRegistryPrompt(catalog: Catalog, identifier: string): PromptRecord | null {
  const normalizedIdentifier = normalizeIdentifier(identifier);
  const exactMatches = catalog.records.filter((record) => record.id === normalizedIdentifier);

  if (exactMatches.length === 1) {
    return exactMatches[0];
  }

  if (exactMatches.length > 1) {
    throw new RegistryAmbiguousIdentifierError(normalizedIdentifier, exactMatches);
  }

  const nameMatches = catalog.records.filter((record) => record.name === normalizedIdentifier);

  if (nameMatches.length === 1) {
    return nameMatches[0];
  }

  if (nameMatches.length > 1) {
    throw new RegistryAmbiguousIdentifierError(normalizedIdentifier, nameMatches);
  }

  return null;
}

export async function showRegistryPrompt(identifier: string, filePath?: string): Promise<JsonDetailResponse> {
  const catalog: Catalog = await loadCatalog(filePath);
  const record = findRegistryPrompt(catalog, identifier);

  if (record === null) {
    throw new RegistryNotFoundError(identifier);
  }

  return createDetailResponse(record);
}
