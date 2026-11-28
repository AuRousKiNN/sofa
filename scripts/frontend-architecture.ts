import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import type { ArchitectureDiagnostic } from './architecture.js';

export const ALLOWED_EXTERNAL_DEPENDENCIES: ReadonlySet<string> =
  new Set<string>([
    'react',
    'react-dom',
    'react-dom/client',
    'lucide-react',
    'zod',
    'react-markdown',
    'remark-gfm',
    '@fontsource-variable/jetbrains-mono',
  ]);

const FORBIDDEN_DOMAIN_DOM_GLOBALS = new Set<string>([
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'sessionStorage',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLSelectElement',
  'HTMLTextAreaElement',
  'HTMLAnchorElement',
  'HTMLButtonElement',
  'Element',
  'SVGElement',
  'Node',
  'Document',
  'Window',
  'DOMParser',
  'CustomEvent',
  'Event',
  'MouseEvent',
  'KeyboardEvent',
  'InputEvent',
  'PopStateEvent',
]);

type FrontendDiagnosticCode =
  'frontend-boundary' | 'frontend-layer' | 'frontend-cycle';

type BarrelLayerKind = 'api' | 'domain' | 'router' | 'state' | 'ui' | 'pages';

function isBarrelLayer(
  layer: FrontendLayer,
): layer is Extract<FrontendLayer, { readonly kind: BarrelLayerKind }> {
  return (
    layer.kind === 'api' ||
    layer.kind === 'domain' ||
    layer.kind === 'router' ||
    layer.kind === 'state' ||
    layer.kind === 'ui' ||
    layer.kind === 'pages'
  );
}

type FrontendLayer =
  | { readonly kind: 'api'; readonly isEntry: boolean }
  | { readonly kind: 'domain'; readonly isEntry: boolean }
  | { readonly kind: 'router'; readonly isEntry: boolean }
  | { readonly kind: 'state'; readonly isEntry: boolean }
  | { readonly kind: 'ui'; readonly isEntry: boolean }
  | {
      readonly kind: 'feature';
      readonly feature: string;
      readonly isEntry: boolean;
      readonly isView: boolean;
    }
  | { readonly kind: 'pages'; readonly isEntry: boolean }
  | { readonly kind: 'app' }
  | { readonly kind: 'main' }
  | { readonly kind: 'unknown'; readonly relPath: string };

function isAllowedExternalDependency(specifier: string): boolean {
  return (
    ALLOWED_EXTERNAL_DEPENDENCIES.has(specifier) ||
    specifier.startsWith('@fontsource-variable/jetbrains-mono/')
  );
}

function classifyLayer(options: {
  readonly frontendRoot: string;
  readonly filePath: string;
}): FrontendLayer {
  const rel = relative(options.frontendRoot, options.filePath)
    .split(sep)
    .join('/');
  const parts = rel.split('/');
  const top = parts[0];
  const isLayerEntry =
    parts.length === 2 && (parts[1] === 'index.ts' || parts[1] === 'index.tsx');
  if (
    top === 'api' ||
    top === 'domain' ||
    top === 'router' ||
    top === 'state' ||
    top === 'ui' ||
    top === 'pages'
  ) {
    return { kind: top, isEntry: isLayerEntry };
  }
  if (top === 'features' && parts.length >= 3 && parts[1]) {
    const isEntry =
      parts.length === 3 &&
      (parts[2] === 'index.ts' || parts[2] === 'index.tsx');
    return {
      kind: 'feature',
      feature: parts[1],
      isEntry,
      isView: options.filePath.endsWith('.tsx'),
    };
  }
  if (rel === 'app.tsx' || rel === 'app.ts') return { kind: 'app' };
  if (rel === 'main.tsx' || rel === 'main.ts') return { kind: 'main' };
  return { kind: 'unknown', relPath: rel };
}

function isTypeOnlyImport(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    if (
      !clause.name &&
      clause.namedBindings &&
      ts.isNamedImports(clause.namedBindings) &&
      clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((element) => element.isTypeOnly)
    ) {
      return true;
    }
    return false;
  }
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    if (
      node.exportClause &&
      ts.isNamedExports(node.exportClause) &&
      node.exportClause.elements.length > 0 &&
      node.exportClause.elements.every((element) => element.isTypeOnly)
    ) {
      return true;
    }
    return false;
  }
  if (ts.isImportTypeNode(node)) return true;
  return false;
}

function checkLayerViolation(options: {
  readonly from: FrontendLayer;
  readonly to: FrontendLayer;
  readonly typeOnly: boolean;
}): string | null {
  const { from, to, typeOnly } = options;

  if (from.kind === 'unknown') {
    return `未登记的前端分层目录：${from.relPath}`;
  }
  if (to.kind === 'unknown') {
    return `禁止导入未登记的前端分层目录：${to.relPath}`;
  }

  if (
    to.kind === 'feature' &&
    !to.isEntry &&
    (from.kind !== 'feature' || from.feature !== to.feature)
  ) {
    return `特性域外部仅允许通过公开入口导入：features/${to.feature}/index.ts`;
  }

  if (isBarrelLayer(to) && !to.isEntry && from.kind !== to.kind) {
    return `禁止跨层绕过公开入口导入：请改用 ../${to.kind}（${to.kind}/index.ts）`;
  }

  switch (from.kind) {
    case 'api':
      if (to.kind !== 'api') {
        return `底层 api/ 禁止导入上层模块：${to.kind}`;
      }
      return null;

    case 'domain':
      if (to.kind === 'domain') return null;
      if (to.kind === 'api') {
        return typeOnly
          ? null
          : '领域层 domain/ 仅允许以 import type 导入 api/';
      }
      return `领域层 domain/ 禁止导入上层模块：${to.kind}`;

    case 'router':
      if (to.kind === 'api' || to.kind === 'domain' || to.kind === 'router') {
        return null;
      }
      return `路由层 router/ 禁止导入上层或同级状态模块：${to.kind}`;

    case 'state':
      if (
        to.kind === 'api' ||
        to.kind === 'domain' ||
        to.kind === 'router' ||
        to.kind === 'state'
      ) {
        return null;
      }
      return `共享状态层 state/ 禁止导入上层模块：${to.kind}`;

    case 'ui':
      if (to.kind === 'domain' || to.kind === 'router' || to.kind === 'ui') {
        return null;
      }
      return `通用 UI 基元层 ui/ 禁止导入业务状态、API 或特性域模块：${to.kind}`;

    case 'feature':
      if (to.kind === 'feature') {
        if (to.feature !== from.feature) {
          return `禁止跨特性域横向导入：features/${from.feature} -> features/${to.feature}`;
        }
        return null;
      }
      if (to.kind === 'pages' || to.kind === 'app' || to.kind === 'main') {
        return `特性域 features/${from.feature} 禁止向上导入：${to.kind}`;
      }
      if (
        from.isView &&
        !typeOnly &&
        (to.kind === 'api' || to.kind === 'router' || to.kind === 'state')
      ) {
        return `特性域纯视图 features/${from.feature} (*.tsx) 禁止运行时导入 ${to.kind}/：请改用 Props 回调、../../ui 的 isPlainLeftClick 或 import type`;
      }
      return null;

    case 'pages':
      if (to.kind === 'app' || to.kind === 'main') {
        return `页面编排层 pages/ 禁止向上导入：${to.kind}`;
      }
      return null;

    case 'app':
      if (to.kind === 'main') {
        return '根组件 app.tsx 禁止导入浏览器启动入口 main.tsx';
      }
      return null;

    case 'main':
      return null;

    default: {
      const _exhaustive: never = from;
      return _exhaustive;
    }
  }
}

function collectBindingNames(name: ts.BindingName, names: Set<string>): void {
  if (ts.isIdentifier(name)) {
    names.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      collectBindingNames(element.name, names);
    }
  }
}

function collectStatementDeclarations(
  statements: readonly ts.Statement[],
  names: Set<string>,
): void {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        collectBindingNames(declaration.name, names);
      }
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      names.add(statement.name.text);
    } else if (ts.isImportDeclaration(statement) && statement.importClause) {
      const clause = statement.importClause;
      if (clause.name) names.add(clause.name.text);
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          names.add(clause.namedBindings.name.text);
        } else {
          for (const element of clause.namedBindings.elements) {
            names.add(element.name.text);
          }
        }
      }
    }
  }
}

function isInsideTypeContext(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (
      ts.isTypeNode(current) ||
      ts.isInterfaceDeclaration(current) ||
      ts.isTypeAliasDeclaration(current) ||
      ts.isTypeParameterDeclaration(current)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function isNonValueIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (ts.isQualifiedName(parent) && parent.right === node) {
    return true;
  }
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isModuleDeclaration(parent) ||
      ts.isTypeParameterDeclaration(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (
    ts.isBindingElement(parent) &&
    (parent.name === node || parent.propertyName === node)
  ) {
    return true;
  }
  if (
    ts.isImportClause(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent)
  ) {
    return true;
  }
  if (
    (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) &&
    parent.label === node
  ) {
    return true;
  }
  return false;
}

function isDeclaredInScope(
  scopeStack: readonly ReadonlySet<string>[],
  name: string,
): boolean {
  for (let index = scopeStack.length - 1; index >= 0; index -= 1) {
    if (scopeStack[index]?.has(name)) return true;
  }
  return false;
}

function checkDomainDomGlobals(options: {
  readonly source: ts.SourceFile;
  readonly report: (
    code: FrontendDiagnosticCode,
    node: ts.Node,
    message: string,
  ) => void;
}): void {
  const { source, report } = options;
  const scopeStack: Set<string>[] = [];

  function withScope(names: Set<string>, fn: () => void): void {
    scopeStack.push(names);
    fn();
    scopeStack.pop();
  }

  function visitNode(node: ts.Node): void {
    if (ts.isSourceFile(node)) {
      const scope = new Set<string>();
      collectStatementDeclarations(node.statements, scope);
      withScope(scope, () => {
        ts.forEachChild(node, visitNode);
      });
      return;
    }

    if (ts.isBlock(node) || ts.isModuleBlock(node)) {
      const scope = new Set<string>();
      collectStatementDeclarations(node.statements, scope);
      withScope(scope, () => {
        ts.forEachChild(node, visitNode);
      });
      return;
    }

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      const scope = new Set<string>();
      if (
        (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) &&
        node.name
      ) {
        scope.add(node.name.text);
      }
      for (const parameter of node.parameters) {
        collectBindingNames(parameter.name, scope);
      }
      withScope(scope, () => {
        ts.forEachChild(node, visitNode);
      });
      return;
    }

    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node)
    ) {
      const scope = new Set<string>();
      if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
        for (const declaration of node.initializer.declarations) {
          collectBindingNames(declaration.name, scope);
        }
      }
      withScope(scope, () => {
        ts.forEachChild(node, visitNode);
      });
      return;
    }

    if (ts.isCatchClause(node)) {
      const scope = new Set<string>();
      if (node.variableDeclaration) {
        collectBindingNames(node.variableDeclaration.name, scope);
      }
      withScope(scope, () => {
        ts.forEachChild(node, visitNode);
      });
      return;
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'globalThis' &&
      FORBIDDEN_DOMAIN_DOM_GLOBALS.has(node.name.text) &&
      !isDeclaredInScope(scopeStack, 'globalThis') &&
      !isInsideTypeContext(node)
    ) {
      report(
        'frontend-layer',
        node,
        `领域层 domain/ 禁止引用浏览器 DOM 全局对象：globalThis.${node.name.text}`,
      );
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'globalThis' &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      FORBIDDEN_DOMAIN_DOM_GLOBALS.has(node.argumentExpression.text) &&
      !isDeclaredInScope(scopeStack, 'globalThis') &&
      !isInsideTypeContext(node)
    ) {
      report(
        'frontend-layer',
        node,
        `领域层 domain/ 禁止引用浏览器 DOM 全局对象：globalThis.${node.argumentExpression.text}`,
      );
    } else if (
      ts.isIdentifier(node) &&
      FORBIDDEN_DOMAIN_DOM_GLOBALS.has(node.text) &&
      !isNonValueIdentifier(node) &&
      !isInsideTypeContext(node) &&
      !isDeclaredInScope(scopeStack, node.text)
    ) {
      report(
        'frontend-layer',
        node,
        `领域层 domain/ 禁止引用浏览器 DOM 全局对象：${node.text}`,
      );
    }

    ts.forEachChild(node, visitNode);
  }

  visitNode(source);
}

function resolveRelativeTarget(options: {
  readonly fromFile: string;
  readonly specifier: string;
}): string | undefined {
  const base = resolve(dirname(options.fromFile), options.specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
  ];
  return candidates.find((candidate) => ts.sys.fileExists(candidate));
}

/** 使用 TypeScript AST 检查 apps/web/src 的浏览器依赖边界、五层单向依赖与循环依赖。 */
export function checkFrontend(root: string): ArchitectureDiagnostic[] {
  const frontend = resolve(root, 'apps/web/src');
  const paths = ts.sys.readDirectory(frontend, ['.ts', '.tsx']);
  const graph = new Map<string, Set<string>>();
  const diagnostics: ArchitectureDiagnostic[] = [];
  const label = (filePath: string) =>
    relative(root, filePath).split(sep).join('/');

  for (const filePath of paths) {
    const raw = ts.sys.readFile(filePath) ?? '';
    const source = ts.createSourceFile(
      filePath,
      raw,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const fromLayer = classifyLayer({ frontendRoot: frontend, filePath });
    const edges = new Set<string>();
    graph.set(filePath, edges);

    function report(
      code: FrontendDiagnosticCode,
      node: ts.Node,
      message: string,
    ): void {
      diagnostics.push({
        code,
        file: label(filePath),
        line:
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        message,
      });
    }

    if (fromLayer.kind === 'domain' && filePath.endsWith('.tsx')) {
      report('frontend-layer', source, '领域层 domain/ 禁止包含 .tsx 文件');
    }

    function visit(node: ts.Node): void {
      let specifier: ts.Node | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        specifier = node.moduleSpecifier;
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument)
      ) {
        specifier = node.argument.literal;
      } else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === 'require'))
      ) {
        specifier = node.arguments[0];
        if (!specifier || !ts.isStringLiteral(specifier)) {
          report('frontend-boundary', node, '浏览器动态依赖必须使用静态字符串');
        }
      }

      if (specifier && ts.isStringLiteral(specifier)) {
        const name = specifier.text;
        if (name.startsWith('.')) {
          const target = resolveRelativeTarget({
            fromFile: filePath,
            specifier: name,
          });
          if (!target || !target.startsWith(frontend + sep)) {
            report(
              'frontend-boundary',
              node,
              `前端只允许导入自身源码和浏览器依赖：${name}`,
            );
          } else if (target.endsWith('.ts') || target.endsWith('.tsx')) {
            edges.add(target);
            const toLayer = classifyLayer({
              frontendRoot: frontend,
              filePath: target,
            });
            const violation = checkLayerViolation({
              from: fromLayer,
              to: toLayer,
              typeOnly: isTypeOnlyImport(node),
            });
            if (violation !== null) {
              report('frontend-layer', node, violation);
            }
          }
        } else if (!isAllowedExternalDependency(name)) {
          report('frontend-boundary', node, `未声明的浏览器依赖：${name}`);
        } else if (fromLayer.kind === 'domain') {
          report(
            'frontend-layer',
            node,
            `领域层 domain/ 禁止导入外部依赖：${name}`,
          );
        }
      }

      ts.forEachChild(node, visit);
    }

    visit(source);
    if (fromLayer.kind === 'domain') {
      checkDomainDomGlobals({ source, report });
    }
  }

  const visited = new Set<string>();
  const active = new Set<string>();
  function visitCycle(filePath: string): void {
    if (active.has(filePath)) {
      diagnostics.push({
        code: 'frontend-cycle',
        file: label(filePath),
        line: 1,
        message: '前端静态依赖存在循环',
      });
      return;
    }
    if (visited.has(filePath)) return;
    visited.add(filePath);
    active.add(filePath);
    for (const target of graph.get(filePath) ?? []) visitCycle(target);
    active.delete(filePath);
  }
  for (const filePath of graph.keys()) visitCycle(filePath);

  return diagnostics;
}
