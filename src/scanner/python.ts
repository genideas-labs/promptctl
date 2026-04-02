import type { PromptCandidate } from "./index.js";

interface Cursor {
  index: number;
  line: number;
}

interface ParsedLiteral {
  text: string;
  endIndex: number;
  endLine: number;
  startLine: number;
}

function isIdentifierStart(character: string): boolean {
  return /[A-Za-z_]/u.test(character);
}

function isIdentifierPart(character: string): boolean {
  return /[A-Za-z0-9_]/u.test(character);
}

function isPromptLikeName(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    normalized === "prompt" ||
    normalized === "system" ||
    normalized.startsWith("prompt") ||
    normalized.startsWith("system") ||
    normalized.endsWith("prompt") ||
    normalized.endsWith("system") ||
    normalized.includes("_prompt") ||
    normalized.includes("_system")
  );
}

function countIndentation(line: string): number {
  let width = 0;
  for (const character of line) {
    if (character === " ") {
      width += 1;
      continue;
    }

    if (character === "\t") {
      width += 4;
      continue;
    }

    break;
  }

  return width;
}

function skipTrivia(source: string, cursor: Cursor): Cursor {
  let { index, line } = cursor;

  while (index < source.length) {
    const character = source[index];

    if (character === " " || character === "\t" || character === "\f" || character === "\v") {
      index += 1;
      continue;
    }

    if (character === "\r") {
      if (source[index + 1] === "\n") {
        index += 1;
      }

      index += 1;
      line += 1;
      continue;
    }

    if (character === "\n") {
      index += 1;
      line += 1;
      continue;
    }

    if (character === "#") {
      while (index < source.length && source[index] !== "\n" && source[index] !== "\r") {
        index += 1;
      }
      continue;
    }

    break;
  }

  return { index, line };
}

function skipOpeners(source: string, cursor: Cursor): Cursor {
  let current = skipTrivia(source, cursor);

  while (current.index < source.length) {
    const character = source[current.index];
    if (character === "(" || character === "[" || character === "{") {
      current = skipTrivia(source, { index: current.index + 1, line: current.line });
      continue;
    }

    break;
  }

  return current;
}

function readIdentifier(source: string, startIndex: number): { text: string; endIndex: number } {
  let index = startIndex + 1;
  while (index < source.length && isIdentifierPart(source[index])) {
    index += 1;
  }

  return {
    text: source.slice(startIndex, index),
    endIndex: index,
  };
}

function consumeEscapeSequence(source: string, index: number, line: number): ParsedLiteral | undefined {
  const next = source[index + 1];
  if (next === undefined) {
    return {
      text: "\\",
      endIndex: index + 1,
      endLine: line,
      startLine: line,
    };
  }

  if (next === "\r" || next === "\n") {
    let endIndex = index + 2;
    let endLine = line + 1;
    if (next === "\r" && source[index + 2] === "\n") {
      endIndex += 1;
    }

    return {
      text: "",
      endIndex,
      endLine,
      startLine: line,
    };
  }

  switch (next) {
    case "\\":
    case "'":
    case '"':
      return {
        text: next,
        endIndex: index + 2,
        endLine: line,
        startLine: line,
      };
    case "a":
      return { text: "\u0007", endIndex: index + 2, endLine: line, startLine: line };
    case "b":
      return { text: "\b", endIndex: index + 2, endLine: line, startLine: line };
    case "f":
      return { text: "\f", endIndex: index + 2, endLine: line, startLine: line };
    case "n":
      return { text: "\n", endIndex: index + 2, endLine: line, startLine: line };
    case "r":
      return { text: "\r", endIndex: index + 2, endLine: line, startLine: line };
    case "t":
      return { text: "\t", endIndex: index + 2, endLine: line, startLine: line };
    case "v":
      return { text: "\v", endIndex: index + 2, endLine: line, startLine: line };
    case "x": {
      const digits = source.slice(index + 2, index + 4);
      if (/^[0-9A-Fa-f]{2}$/u.test(digits)) {
        return {
          text: String.fromCharCode(Number.parseInt(digits, 16)),
          endIndex: index + 4,
          endLine: line,
          startLine: line,
        };
      }
      break;
    }
    case "u": {
      const digits = source.slice(index + 2, index + 6);
      if (/^[0-9A-Fa-f]{4}$/u.test(digits)) {
        return {
          text: String.fromCodePoint(Number.parseInt(digits, 16)),
          endIndex: index + 6,
          endLine: line,
          startLine: line,
        };
      }
      break;
    }
    case "U": {
      const digits = source.slice(index + 2, index + 10);
      if (/^[0-9A-Fa-f]{8}$/u.test(digits)) {
        return {
          text: String.fromCodePoint(Number.parseInt(digits, 16)),
          endIndex: index + 10,
          endLine: line,
          startLine: line,
        };
      }
      break;
    }
    default:
      return {
        text: next,
        endIndex: index + 2,
        endLine: line,
        startLine: line,
      };
  }

  return {
    text: next,
    endIndex: index + 2,
    endLine: line,
    startLine: line,
  };
}

function skipQuotedString(source: string, cursor: Cursor): Cursor | undefined {
  const quote = source[cursor.index];
  if (quote !== "'" && quote !== '"') {
    return undefined;
  }

  const isTriple = source.slice(cursor.index, cursor.index + 3) === quote.repeat(3);
  let index = cursor.index + (isTriple ? 3 : 1);
  let line = cursor.line;

  while (index < source.length) {
    if (isTriple && source.slice(index, index + 3) === quote.repeat(3)) {
      return {
        index: index + 3,
        line,
      };
    }

    const character = source[index];
    if (character === "\\") {
      const escaped = consumeEscapeSequence(source, index, line);
      if (escaped === undefined) {
        return undefined;
      }

      index = escaped.endIndex;
      line = escaped.endLine;
      continue;
    }

    if (!isTriple && (character === "\n" || character === "\r")) {
      return undefined;
    }

    if (!isTriple && character === quote) {
      return {
        index: index + 1,
        line,
      };
    }

    if (character === "\n") {
      line += 1;
    }

    index += 1;
  }

  return undefined;
}

function stripPythonFormatSpec(expressionText: string): string {
  let depth = 0;
  let index = 0;
  let quote: "'" | '"' | undefined;

  while (index < expressionText.length) {
    const character = expressionText[index];

    if (quote !== undefined) {
      if (character === "\\") {
        index += 2;
        continue;
      }

      if (character === quote) {
        quote = undefined;
      }

      index += 1;
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      index += 1;
      continue;
    }

    if (character === "(" || character === "[" || character === "{") {
      depth += 1;
      index += 1;
      continue;
    }

    if (character === ")" || character === "]" || character === "}") {
      depth = Math.max(0, depth - 1);
      index += 1;
      continue;
    }

    if (depth === 0 && (character === "!" || character === ":")) {
      return expressionText.slice(0, index).trim();
    }

    index += 1;
  }

  return expressionText.trim();
}

function parsePythonStringSnippet(snippet: string): string | undefined {
  const parsed = readPythonStringLiteralAt(snippet, 0, 1);
  if (parsed === undefined || parsed.endIndex !== snippet.length) {
    return undefined;
  }

  return parsed.text;
}

function renderPythonFStringExpression(expressionText: string): string | undefined {
  const trimmed = stripPythonFormatSpec(expressionText.trim());
  if (trimmed.length === 0) {
    return undefined;
  }

  const stringValue = parsePythonStringSnippet(trimmed);
  if (stringValue !== undefined) {
    return stringValue;
  }

  if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(trimmed)) {
    return trimmed;
  }

  if (/^(?:True|False|None)$/u.test(trimmed)) {
    return trimmed;
  }

  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*|\[[^\]]+\])*$/u.test(trimmed)) {
    return `{${trimmed}}`;
  }

  return undefined;
}

function readPythonStringLiteralAt(
  source: string,
  startIndex: number,
  startLine: number,
): ParsedLiteral | undefined {
  let index = startIndex;
  let prefixes = "";

  while (index < source.length && /[rRuUbBfF]/u.test(source[index]) && prefixes.length < 3) {
    prefixes += source[index];
    index += 1;
  }

  const quote = source[index];
  if (quote !== "'" && quote !== '"') {
    return undefined;
  }

  const isTriple = source.slice(index, index + 3) === quote.repeat(3);
  const isRaw = /r/u.test(prefixes);
  const isFString = /f/u.test(prefixes);
  index += isTriple ? 3 : 1;

  let text = "";
  let line = startLine;

  while (index < source.length) {
    if (isTriple && source.slice(index, index + 3) === quote.repeat(3)) {
      return {
        text,
        endIndex: index + 3,
        endLine: line,
        startLine,
      };
    }

    const character = source[index];

    if (!isRaw && character === "\\") {
      const escaped = consumeEscapeSequence(source, index, line);
      if (escaped === undefined) {
        return undefined;
      }

      text += escaped.text;
      index = escaped.endIndex;
      line = escaped.endLine;
      continue;
    }

    if (!isTriple && (character === "\n" || character === "\r")) {
      return undefined;
    }

    if (!isTriple && character === quote) {
      return {
        text,
        endIndex: index + 1,
        endLine: line,
        startLine,
      };
    }

    if (isFString && character === "{") {
      if (source[index + 1] === "{") {
        text += "{";
        index += 2;
        continue;
      }

      const expression = readPythonFStringExpression(source, index + 1, line);
      if (expression === undefined) {
        return undefined;
      }

      const rendered = renderPythonFStringExpression(expression.text);
      if (rendered === undefined) {
        return undefined;
      }

      text += rendered;
      index = expression.endIndex;
      line = expression.endLine;
      continue;
    }

    if (isFString && character === "}" && source[index + 1] === "}") {
      text += "}";
      index += 2;
      continue;
    }

    if (character === "\n") {
      text += "\n";
      line += 1;
      index += 1;
      continue;
    }

    text += character;
    index += 1;
  }

  return undefined;
}

function readPythonFStringExpression(
  source: string,
  startIndex: number,
  startLine: number,
): ParsedLiteral | undefined {
  let index = startIndex;
  let line = startLine;
  let depth = 1;
  let text = "";

  while (index < source.length) {
    const character = source[index];

    if (character === "'" || character === '"') {
      const skipped = skipQuotedString(source, { index, line });
      if (skipped === undefined) {
        return undefined;
      }

      text += source.slice(index, skipped.index);
      line = skipped.line;
      index = skipped.index;
      continue;
    }

    if (character === "{") {
      depth += 1;
      text += character;
      index += 1;
      continue;
    }

    if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          text,
          endIndex: index + 1,
          endLine: line,
          startLine,
        };
      }

      text += character;
      index += 1;
      continue;
    }

    if (character === "\r") {
      if (source[index + 1] === "\n") {
        index += 1;
      }

      text += "\n";
      line += 1;
      index += 1;
      continue;
    }

    if (character === "\n") {
      text += "\n";
      line += 1;
      index += 1;
      continue;
    }

    text += character;
    index += 1;
  }

  return undefined;
}

function inferPythonFunctionName(sourceText: string, candidateLine: number): string | undefined {
  const lines = sourceText.split(/\r?\n/);
  const candidateLineIndex = Math.max(0, candidateLine - 1);
  const candidateIndent = countIndentation(lines[candidateLineIndex] ?? "");

  for (let index = candidateLineIndex; index >= 0; index -= 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();

    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }

    const indent = countIndentation(line);
    if (indent >= candidateIndent) {
      continue;
    }

    const match = /^(?:async\s+def|def)\s+([A-Za-z_]\w*)\s*\(/u.exec(trimmed);
    if (match !== null) {
      return match[1];
    }
  }

  return undefined;
}

function buildCandidateFromLiteral(
  filePath: string,
  sourceText: string,
  literal: ParsedLiteral,
  bindingName?: string,
): PromptCandidate | undefined {
  if (literal.text.trim().length === 0) {
    return undefined;
  }

  const functionName = inferPythonFunctionName(sourceText, literal.startLine);
  return {
    file: filePath,
    line: literal.startLine,
    functionName,
    bindingName: bindingName?.trim(),
    template: literal.text,
  };
}

function readPromptCandidateAfterKeyword(
  sourceText: string,
  filePath: string,
  cursor: Cursor,
  bindingName: string,
): PromptCandidate | undefined {
  const afterTrivia = skipTrivia(sourceText, cursor);
  const operator = sourceText[afterTrivia.index];
  if (operator !== "=" && operator !== ":") {
    return undefined;
  }

  const afterOperator = skipOpeners(sourceText, {
    index: afterTrivia.index + 1,
    line: afterTrivia.line,
  });

  let current = afterOperator;
  let template = "";
  let literalStartLine: number | undefined;
  let sawLiteral = false;

  while (current.index < sourceText.length) {
    const literal = readPythonStringLiteralAt(sourceText, current.index, current.line);
    if (literal === undefined) {
      break;
    }

    sawLiteral = true;
    literalStartLine ??= literal.startLine;
    template += literal.text;
    current = {
      index: literal.endIndex,
      line: literal.endLine,
    };

    const next = skipTrivia(sourceText, current);
    if (sourceText[next.index] === "+") {
      current = {
        index: next.index + 1,
        line: next.line,
      };
      continue;
    }

    const adjacentLiteral = readPythonStringLiteralAt(sourceText, next.index, next.line);
    if (adjacentLiteral !== undefined) {
      current = {
        index: adjacentLiteral.endIndex,
        line: adjacentLiteral.endLine,
      };
      continue;
    }

    current = next;
    break;
  }

  if (!sawLiteral || literalStartLine === undefined) {
    return undefined;
  }

  return buildCandidateFromLiteral(
    filePath,
    sourceText,
    {
      text: template,
      endIndex: current.index,
      endLine: current.line,
      startLine: literalStartLine,
    },
    bindingName,
  );
}

export function scanPythonSource(filePath: string, sourceText: string): PromptCandidate[] {
  const candidates: PromptCandidate[] = [];
  let cursor: Cursor = {
    index: 0,
    line: 1,
  };

  while (cursor.index < sourceText.length) {
    const character = sourceText[cursor.index];

    if (character === "#" ) {
      while (cursor.index < sourceText.length && sourceText[cursor.index] !== "\n" && sourceText[cursor.index] !== "\r") {
        cursor.index += 1;
      }
      continue;
    }

    const literal = readPythonStringLiteralAt(sourceText, cursor.index, cursor.line);
    if (literal !== undefined) {
      cursor = {
        index: literal.endIndex,
        line: literal.endLine,
      };
      continue;
    }

    if (isIdentifierStart(character)) {
      const identifier = readIdentifier(sourceText, cursor.index);
      if (isPromptLikeName(identifier.text)) {
        const candidate = readPromptCandidateAfterKeyword(sourceText, filePath, {
          index: identifier.endIndex,
          line: cursor.line,
        }, identifier.text);
        if (candidate !== undefined && candidate.template.trim().length > 0) {
          candidates.push(candidate);
        }
      }

      cursor.index = identifier.endIndex;
      continue;
    }

    if (character === "\r") {
      if (sourceText[cursor.index + 1] === "\n") {
        cursor.index += 1;
      }

      cursor.index += 1;
      cursor.line += 1;
      continue;
    }

    if (character === "\n") {
      cursor.index += 1;
      cursor.line += 1;
      continue;
    }

    cursor.index += 1;
  }

  candidates.sort((left, right) => {
    return (
      left.line - right.line ||
      left.template.localeCompare(right.template, "en", { sensitivity: "base" }) ||
      (left.functionName ?? "").localeCompare(right.functionName ?? "", "en", {
        sensitivity: "base",
      })
    );
  });

  return candidates;
}
