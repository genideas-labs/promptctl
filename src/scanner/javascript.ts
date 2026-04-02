import * as ts from "typescript";

import type { PromptCandidate } from "./index.js";

interface CandidateEntry extends PromptCandidate {
  start: number;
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

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;

  while (true) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }

    if (ts.isAsExpression(current) || ts.isTypeAssertionExpression(current)) {
      current = current.expression;
      continue;
    }

    if (ts.isNonNullExpression(current)) {
      current = current.expression;
      continue;
    }

    if (ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }

    return current;
  }
}

function getPropertyNameText(propertyName: ts.PropertyName, sourceFile: ts.SourceFile): string | undefined {
  if (ts.isIdentifier(propertyName)) {
    return propertyName.text;
  }

  if (ts.isStringLiteralLike(propertyName) || ts.isNumericLiteral(propertyName)) {
    return propertyName.text;
  }

  if (ts.isComputedPropertyName(propertyName)) {
    const expression = unwrapExpression(propertyName.expression);
    if (ts.isIdentifier(expression)) {
      return expression.text;
    }

    if (ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression)) {
      return expression.text;
    }

    return sourceFile.text.slice(expression.getStart(sourceFile), expression.getEnd());
  }

  return undefined;
}

function getAssignmentTargetName(expression: ts.Expression, sourceFile: ts.SourceFile): string | undefined {
  const target = unwrapExpression(expression);

  if (ts.isIdentifier(target)) {
    return target.text;
  }

  if (ts.isPropertyAccessExpression(target)) {
    return target.name.text;
  }

  if (ts.isElementAccessExpression(target)) {
    const argument = target.argumentExpression && unwrapExpression(target.argumentExpression);
    if (argument !== undefined) {
      if (ts.isIdentifier(argument)) {
        return argument.text;
      }

      if (ts.isStringLiteralLike(argument) || ts.isNumericLiteral(argument)) {
        return argument.text;
      }

      return sourceFile.text.slice(argument.getStart(sourceFile), argument.getEnd());
    }
  }

  return undefined;
}

function renderStandalonePromptExpression(expression: ts.Expression, sourceFile: ts.SourceFile): string | undefined {
  const current = unwrapExpression(expression);

  if (ts.isStringLiteralLike(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
    return current.text;
  }

  if (ts.isNumericLiteral(current)) {
    return current.text;
  }

  switch (current.kind) {
    case ts.SyntaxKind.TrueKeyword:
      return "true";
    case ts.SyntaxKind.FalseKeyword:
      return "false";
    case ts.SyntaxKind.NullKeyword:
      return "null";
    default:
      break;
  }

  if (ts.isTemplateExpression(current)) {
    return renderTemplateExpression(current, sourceFile);
  }

  if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = renderStandalonePromptExpression(current.left, sourceFile);
    const right = renderStandalonePromptExpression(current.right, sourceFile);
    if (left !== undefined && right !== undefined) {
      return left + right;
    }
  }

  return undefined;
}

function renderTemplateSpanExpression(expression: ts.Expression, sourceFile: ts.SourceFile): string | undefined {
  const current = unwrapExpression(expression);

  if (ts.isIdentifier(current) || ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    const expressionText = sourceFile.text.slice(current.getStart(sourceFile), current.getEnd());
    return `\${${expressionText}}`;
  }

  return renderStandalonePromptExpression(current, sourceFile);
}

function renderTemplateExpression(node: ts.TemplateExpression, sourceFile: ts.SourceFile): string | undefined {
  let text = node.head.text;

  for (const span of node.templateSpans) {
    const renderedExpression = renderTemplateSpanExpression(span.expression, sourceFile);
    if (renderedExpression === undefined) {
      return undefined;
    }

    text += renderedExpression + span.literal.text;
  }

  return text;
}

function getPromptStartNode(expression: ts.Expression): ts.Node {
  const current = unwrapExpression(expression);

  if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return getPromptStartNode(current.left);
  }

  return current;
}

function getFunctionLikeName(node: ts.Node, sourceFile: ts.SourceFile): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
    return node.name !== undefined ? getPropertyNameText(node.name, sourceFile) : undefined;
  }

  if (ts.isFunctionExpression(node)) {
    if (node.name !== undefined) {
      return node.name.text;
    }
  }

  if (ts.isArrowFunction(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }

    if (ts.isPropertyAssignment(parent)) {
      return getPropertyNameText(parent.name, sourceFile);
    }

    if (ts.isPropertyDeclaration(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }

    if (ts.isParameter(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }

    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return getAssignmentTargetName(parent.left, sourceFile);
    }
  }

  if (ts.isFunctionExpression(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }

    if (ts.isPropertyAssignment(parent)) {
      return getPropertyNameText(parent.name, sourceFile);
    }

    if (ts.isPropertyDeclaration(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }

    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return getAssignmentTargetName(parent.left, sourceFile);
    }
  }

  return undefined;
}

function inferEnclosingFunctionName(node: ts.Node, sourceFile: ts.SourceFile): string | undefined {
  let current: ts.Node | undefined = node.parent;

  while (current !== undefined) {
    const functionName = getFunctionLikeName(current, sourceFile);
    if (functionName !== undefined && functionName.trim().length > 0) {
      return functionName.trim();
    }

    current = current.parent;
  }

  return undefined;
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const lowerCasePath = filePath.toLowerCase();
  if (lowerCasePath.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }

  if (lowerCasePath.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }

  if (lowerCasePath.endsWith(".ts") || lowerCasePath.endsWith(".mts") || lowerCasePath.endsWith(".cts")) {
    return ts.ScriptKind.TS;
  }

  return ts.ScriptKind.JS;
}

function getCandidateLine(node: ts.Node, sourceFile: ts.SourceFile): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function createCandidate(
  filePath: string,
  sourceFile: ts.SourceFile,
  expression: ts.Expression,
  bindingName?: string,
): CandidateEntry | undefined {
  const template = renderStandalonePromptExpression(expression, sourceFile);
  if (template === undefined || template.trim().length === 0) {
    return undefined;
  }

  const startNode = getPromptStartNode(expression);
  const line = getCandidateLine(startNode, sourceFile);
  const functionName = inferEnclosingFunctionName(expression, sourceFile);

  return {
    file: filePath,
    line,
    functionName,
    bindingName: bindingName?.trim(),
    template,
    start: startNode.getStart(sourceFile),
  };
}

function visitNode(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  filePath: string,
  candidates: CandidateEntry[],
): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && isPromptLikeName(node.name.text)) {
    const candidate = createCandidate(filePath, sourceFile, node.initializer, node.name.text);
    if (candidate !== undefined) {
      candidates.push(candidate);
    }
  } else if (ts.isPropertyAssignment(node) && node.initializer !== undefined) {
    const propertyName = getPropertyNameText(node.name, sourceFile);
    if (propertyName !== undefined && isPromptLikeName(propertyName)) {
      const candidate = createCandidate(filePath, sourceFile, node.initializer, propertyName);
      if (candidate !== undefined) {
        candidates.push(candidate);
      }
    }
  } else if (ts.isPropertyDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && isPromptLikeName(node.name.text)) {
    const candidate = createCandidate(filePath, sourceFile, node.initializer, node.name.text);
    if (candidate !== undefined) {
      candidates.push(candidate);
    }
  } else if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && isPromptLikeName(node.name.text)) {
    const candidate = createCandidate(filePath, sourceFile, node.initializer, node.name.text);
    if (candidate !== undefined) {
      candidates.push(candidate);
    }
  } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const targetName = getAssignmentTargetName(node.left, sourceFile);
    if (targetName !== undefined && isPromptLikeName(targetName)) {
      const candidate = createCandidate(filePath, sourceFile, node.right, targetName);
      if (candidate !== undefined) {
        candidates.push(candidate);
      }
    }
  }

  ts.forEachChild(node, (child) => visitNode(child, sourceFile, filePath, candidates));
}

export function scanJavaScriptSource(filePath: string, sourceText: string): PromptCandidate[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath),
  );

  const candidates: CandidateEntry[] = [];
  visitNode(sourceFile, sourceFile, filePath, candidates);

  candidates.sort((left, right) => {
    return (
      left.line - right.line ||
      left.start - right.start ||
      left.template.localeCompare(right.template, "en", { sensitivity: "base" }) ||
      (left.functionName ?? "").localeCompare(right.functionName ?? "", "en", {
        sensitivity: "base",
      })
    );
  });

  const seen = new Set<string>();
  const results: PromptCandidate[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.file}\u0000${candidate.line}\u0000${candidate.template}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    results.push({
      file: candidate.file,
      line: candidate.line,
      functionName: candidate.functionName,
      bindingName: candidate.bindingName,
      template: candidate.template,
    });
  }

  return results;
}
