import { loadCatalog, type Catalog } from "../catalog/storage.js";
import { createListResponse, type JsonListResponse } from "../output/json.js";

import { normalizeRegistryTags } from "./tag.js";

export interface ListRegistryPromptsOptions {
  tag?: string;
}

export async function listRegistryPrompts(
  filePath?: string,
  options?: ListRegistryPromptsOptions,
): Promise<JsonListResponse> {
  const catalog: Catalog = await loadCatalog(filePath);
  if (options?.tag === undefined) {
    return createListResponse(catalog);
  }

  const [normalizedTag] = normalizeRegistryTags([options.tag]);
  const records = catalog.records.filter((record) => record.tags?.includes(normalizedTag) === true);

  return createListResponse({
    ...catalog,
    records,
  });
}
