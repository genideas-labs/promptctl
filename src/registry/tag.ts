import { loadCatalog, saveCatalog } from "../catalog/storage.js";
import { createDetailResponse, type JsonDetailResponse } from "../output/json.js";

import { findRegistryPrompt, RegistryNotFoundError } from "./show.js";

export const SUPPORTED_REGISTRY_TAGS = [
  "production",
  "staging",
  "experimental",
  "deprecated",
] as const;

export type RegistryTagName = (typeof SUPPORTED_REGISTRY_TAGS)[number];

const SUPPORTED_TAG_SET = new Set<RegistryTagName>(SUPPORTED_REGISTRY_TAGS);

export class RegistryTagValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "RegistryTagValidationError";
  }
}

function normalizeTag(tag: string): RegistryTagName {
  const normalized = tag.trim();
  if (normalized.length === 0) {
    throw new RegistryTagValidationError("Registry tags must be non-empty strings.");
  }

  if (!SUPPORTED_TAG_SET.has(normalized as RegistryTagName)) {
    throw new RegistryTagValidationError(
      `Unsupported registry tag: ${tag}. Supported tags: ${SUPPORTED_REGISTRY_TAGS.join(", ")}.`,
    );
  }

  return normalized as RegistryTagName;
}

export function normalizeRegistryTags(tags: ReadonlyArray<string>): RegistryTagName[] {
  if (tags.length === 0) {
    throw new RegistryTagValidationError("At least one registry tag must be provided.");
  }

  const seen = new Set<RegistryTagName>();
  const normalizedTags: RegistryTagName[] = [];

  for (const tag of tags) {
    const normalizedTag = normalizeTag(tag);
    if (!seen.has(normalizedTag)) {
      seen.add(normalizedTag);
      normalizedTags.push(normalizedTag);
    }
  }

  return normalizedTags;
}

function mergeRegistryTags(existingTags: ReadonlyArray<string> | undefined, newTags: ReadonlyArray<string>): string[] {
  const mergedTags = [...(existingTags ?? [])];
  const seen = new Set(mergedTags);

  for (const tag of newTags) {
    if (!seen.has(tag)) {
      seen.add(tag);
      mergedTags.push(tag);
    }
  }

  return mergedTags;
}

export async function tagRegistryPrompt(
  identifier: string,
  tags: ReadonlyArray<string>,
  filePath?: string,
): Promise<JsonDetailResponse> {
  const catalog = await loadCatalog(filePath);
  const record = findRegistryPrompt(catalog, identifier);

  if (record === null) {
    throw new RegistryNotFoundError(identifier);
  }

  const normalizedTags = normalizeRegistryTags(tags);
  record.tags = mergeRegistryTags(record.tags, normalizedTags);

  await saveCatalog(catalog, filePath);

  return createDetailResponse(record);
}
