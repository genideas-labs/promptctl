declare const process:
  | {
      stdout?: {
        write(chunk: string): void;
      };
    }
  | undefined;

export interface JsonSink {
  write(chunk: string): void | Promise<void>;
}

type JsonPrimitive = string | number | boolean | null;

export type JsonSerializable =
  | JsonPrimitive
  | JsonSerializable[]
  | {
      [key: string]: JsonSerializable;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSimpleKey(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key);
}

function formatObjectPath(path: string, key: string): string {
  if (isSimpleKey(key)) {
    return `${path}.${key}`;
  }

  return `${path}[${JSON.stringify(key)}]`;
}

function createSerializationError(message: string): TypeError {
  return new TypeError(`JSON output cannot serialize ${message}.`);
}

function assertJsonSerializableAt(value: unknown, path: string, ancestors: WeakSet<object>): void {
  const valueType = typeof value;

  if (value === null || valueType === "string" || valueType === "boolean") {
    return;
  }

  if (valueType === "number") {
    if (!Number.isFinite(value)) {
      throw createSerializationError(`non-finite number at ${path}`);
    }

    return;
  }

  if (valueType === "undefined") {
    throw createSerializationError(`undefined at ${path}`);
  }

  if (valueType === "bigint") {
    throw createSerializationError(`bigint at ${path}`);
  }

  if (valueType === "symbol") {
    throw createSerializationError(`symbol at ${path}`);
  }

  if (valueType === "function") {
    throw createSerializationError(`function at ${path}`);
  }

  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw createSerializationError(`non-plain object at ${path}`);
  }

  if (ancestors.has(value)) {
    throw createSerializationError(`circular reference at ${path}`);
  }

  ancestors.add(value);
  try {
    const symbolKeys = Object.getOwnPropertySymbols(value);
    if (symbolKeys.length > 0) {
      throw createSerializationError(`symbol-keyed properties at ${path}`);
    }

    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          throw createSerializationError(`sparse array at ${path}[${index}]`);
        }

        assertJsonSerializableAt(value[index], `${path}[${index}]`, ancestors);
      }

      const ownKeys = Object.keys(value);
      if (ownKeys.length !== value.length) {
        throw createSerializationError(`extended array at ${path}`);
      }

      return;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw createSerializationError(`non-plain object at ${path}`);
    }

    for (const key of Object.keys(value)) {
      assertJsonSerializableAt(value[key], formatObjectPath(path, key), ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

export function assertJsonSerializable(value: unknown): void {
  assertJsonSerializableAt(value, "$", new WeakSet<object>());
}

function normalizeJsonOutputKey(this: unknown, key: string, value: unknown): unknown {
  // Drop legacy template aliases when the canonical field is present.
  if (
    key === "templateText" &&
    typeof this === "object" &&
    this !== null &&
    !Array.isArray(this) &&
    Object.prototype.hasOwnProperty.call(this, "template")
  ) {
    return undefined;
  }

  return value;
}

export function serializeJson<T>(value: T): string {
  assertJsonSerializable(value);

  const text = JSON.stringify(value, normalizeJsonOutputKey, 2);
  if (text === undefined) {
    throw createSerializationError("the top-level value is not JSON serializable");
  }

  return text;
}

function createStdoutSink(): JsonSink {
  if (typeof process !== "undefined" && process !== undefined) {
    const stdout = process.stdout;
    if (stdout !== undefined && typeof stdout.write === "function") {
      return {
        write(chunk: string): void {
          stdout.write(chunk);
        },
      };
    }
  }

  throw new Error("No stdout sink is available for JSON output.");
}

export async function writeJson<T>(
  value: T,
  sink: JsonSink = createStdoutSink(),
): Promise<void> {
  const text = `${serializeJson(value)}\n`;
  await sink.write(text);
}
