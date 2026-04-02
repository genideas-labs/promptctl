import type { Catalog, PromptRecord } from "../catalog/schema.js";
import { assertJsonSerializable, serializeJson, writeJson } from "./serialize.js";

export type JsonOutputKind = "list" | "detail" | "diff" | "test" | "health";
export type JsonCommandKind = JsonOutputKind;

export interface JsonResponse<TKind extends JsonOutputKind, TPayload> {
  kind: TKind;
  payload: TPayload;
}

export type JsonEnvelope<TKind extends JsonOutputKind, TPayload> = JsonResponse<TKind, TPayload>;

export type JsonListPayload = Catalog;
export type JsonDetailPayload = PromptRecord;

export type JsonListResponse = JsonResponse<"list", JsonListPayload>;
export type JsonDetailResponse = JsonResponse<"detail", JsonDetailPayload>;

export interface JsonDiffChange<TItem = PromptRecord> {
  id: string;
  before?: TItem;
  after?: TItem;
  [key: string]: unknown;
}

export interface JsonDiffPayload<TItem = PromptRecord> {
  added: TItem[];
  removed: TItem[];
  changed: JsonDiffChange<TItem>[];
  [key: string]: unknown;
}

export type JsonDiffResponse<TItem = PromptRecord> = JsonResponse<"diff", JsonDiffPayload<TItem>>;

export type JsonTestStatus = "PASS" | "FAIL" | "DRIFT";

export interface JsonTestCheck {
  id: string;
  status: JsonTestStatus;
  [key: string]: unknown;
}

export interface JsonTestSummary {
  total: number;
  passed: number;
  failed: number;
  drifted?: number;
  [key: string]: unknown;
}

export interface JsonTestPayload<TCheck extends JsonTestCheck = JsonTestCheck> {
  summary: JsonTestSummary;
  checks: TCheck[];
  [key: string]: unknown;
}

export type JsonTestResponse<TCheck extends JsonTestCheck = JsonTestCheck> = JsonResponse<
  "test",
  JsonTestPayload<TCheck>
>;

export type JsonHealthStatus = "healthy" | "degraded" | "unhealthy" | "ok" | "warn" | "error";

export interface JsonHealthProblem {
  code: string;
  message: string;
  [key: string]: unknown;
}

export interface JsonHealthPayload {
  status: JsonHealthStatus;
  problems: JsonHealthProblem[];
  [key: string]: unknown;
}

export type JsonHealthResponse = JsonResponse<"health", JsonHealthPayload>;

export { assertJsonSerializable, serializeJson, writeJson } from "./serialize.js";

export function createJsonResponse<TKind extends JsonOutputKind, TPayload>(
  kind: TKind,
  payload: TPayload,
): JsonResponse<TKind, TPayload> {
  return {
    kind,
    payload,
  };
}

export function createListResponse(catalog: Catalog): JsonListResponse {
  return createJsonResponse("list", catalog);
}

export function createDetailResponse(record: PromptRecord): JsonDetailResponse {
  return createJsonResponse("detail", record);
}

export function createDiffResponse<TItem = PromptRecord>(
  payload: JsonDiffPayload<TItem>,
): JsonDiffResponse<TItem> {
  return createJsonResponse("diff", payload);
}

export function createTestResponse<TCheck extends JsonTestCheck = JsonTestCheck>(
  payload: JsonTestPayload<TCheck>,
): JsonTestResponse<TCheck> {
  return createJsonResponse("test", payload);
}

export function createHealthResponse(payload: JsonHealthPayload): JsonHealthResponse {
  return createJsonResponse("health", payload);
}
