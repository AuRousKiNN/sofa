import { relative, resolve, sep } from 'node:path';
import ts from 'typescript';

// 与 docs/adr/0001-foundation-module-architecture.md 的一级依赖表一致。
const dependencies = new Map<string, readonly string[]>(
  Object.entries({
    cli: ['projects', 'configuration', 'workflows', 'runs', 'delivery'],
    runs: [
      'projects',
      'configuration',
      'workflows',
      'delivery',
      'agents',
      'checks',
      'workspaces',
      'coordination',
      'processes',
      'storage',
    ],
    projects: ['workspaces', 'configuration', 'coordination', 'storage'],
    configuration: ['storage'],
    workflows: [],
    delivery: ['agents', 'checks', 'workspaces', 'coordination', 'storage'],
    agents: ['workspaces', 'processes', 'storage'],
    checks: ['processes', 'storage'],
    workspaces: ['processes'],
    coordination: ['processes', 'storage'],
    processes: ['storage'],
    storage: [],
  }),
);

export interface ArchitectureDiagnostic {
  readonly code: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

interface Dependency {
  readonly node: ts.Node;
  readonly specifier: string | undefined;
  readonly typeOnly: boolean;
  readonly resolutionMode: ts.ResolutionMode;
}

function imports(
  source: ts.SourceFile,
  options: ts.CompilerOptions,
): Dependency[] {
  const result: Dependency[] = [];
  function add(
    node: ts.Node,
    argument: ts.Node | undefined,
    typeOnly: boolean,
  ) {
    result.push({
      node,
      specifier:
        argument && ts.isStringLiteralLike(argument)
          ? argument.text
          : undefined,
      typeOnly,
      // 普通 require 在 TS 源文件中不一定被编译器登记为模块引用，
      // 此时 usage 没有 parent；按其语义直接选择 CommonJS 条件分支。
      resolutionMode:
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require'
          ? ts.ModuleKind.CommonJS
          : argument && ts.isStringLiteralLike(argument)
            ? ts.getModeForUsageLocation(source, argument, options)
            : undefined,
    });
  }
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause?.isTypeOnly === true ||
        (clause?.name === undefined &&
          bindings !== undefined &&
          ts.isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((element) => element.isTypeOnly));
      add(node, node.moduleSpecifier, typeOnly);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      add(node, node.moduleSpecifier, typeOnly);
    } else if (ts.isImportTypeNode(node)) {
      add(
        node,
        ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined,
        true,
      );
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node, node.moduleReference.expression, node.isTypeOnly);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === 'require'))
    ) {
      add(node, node.arguments[0], false);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return result;
}

function projectConfig(path: string): ts.ParsedCommandLine {
  const config = ts.readConfigFile(path, (file) => ts.sys.readFile(file));
  if (config.error)
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, '\n'),
    );
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    resolve(path, '..'),
  );
  if (parsed.errors.length) {
    throw new Error(
      ts.formatDiagnosticsWithColorAndContext(parsed.errors, {
        getCurrentDirectory: () => ts.sys.getCurrentDirectory(),
        getCanonicalFileName: (name) => name,
        getNewLine: () => '\n',
      }),
    );
  }
  return parsed;
}

function canonical(path: string): string {
  return ts.sys.realpath?.(path) ?? resolve(path);
}

/** 检查两份 tsconfig 中的本地源码；包含类型依赖，不执行被检查的代码。 */
export function checkArchitecture(directory: string): ArchitectureDiagnostic[] {
  const root = canonical(directory);
  const diagnostics: ArchitectureDiagnostic[] = [];
  const files = new Map<
    string,
    { source: ts.SourceFile; options: ts.CompilerOptions }
  >();
  const graph = new Map<string, Set<string>>();
  const name = (path: string) => relative(root, path).split(sep).join('/');
  const moduleOf = (path: string) =>
    /^src\/modules\/([^/]+)\//.exec(name(path))?.[1];
  const inScope = (path: string) => {
    const local = name(path);
    return (
      !local.startsWith('../') &&
      !local.startsWith('dist/') &&
      !local.split('/').includes('node_modules')
    );
  };

  for (const configPath of ['tsconfig.json', 'workflows/tsconfig.json']) {
    const config = projectConfig(resolve(root, configPath));
    const program = ts.createProgram(config.fileNames, config.options);
    const ownedFiles = new Set(config.fileNames.map(canonical));
    for (const source of program.getSourceFiles()) {
      const path = canonical(source.fileName);
      if (inScope(path) && (!files.has(path) || ownedFiles.has(path))) {
        files.set(path, { source, options: config.options });
      }
    }
  }

  function report(
    code: string,
    source: ts.SourceFile,
    node: ts.Node,
    message: string,
  ) {
    diagnostics.push({
      code,
      file: name(canonical(source.fileName)),
      line:
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      message,
    });
  }

  for (const [path, { source, options }] of files) {
    const local = name(path);
    const owner = moduleOf(path);
    if (owner && !dependencies.has(owner)) {
      report(
        'unknown-module',
        source,
        source,
        `Module ${owner} 未在架构依赖表中声明`,
      );
    }
    const edges = new Set<string>();
    graph.set(path, edges);
    for (const dependency of imports(source, options)) {
      const { node, specifier, typeOnly, resolutionMode } = dependency;
      if (specifier === undefined) {
        report(
          'unverifiable-import',
          source,
          node,
          'import/require 必须使用静态字符串，才能检查依赖',
        );
        continue;
      }
      const packageImport =
        specifier === 'sofa' || specifier.startsWith('sofa/');
      if (specifier.startsWith('sofa/')) {
        report(
          'private-package-import',
          source,
          node,
          'SOFA 包导入只能经过公开入口 sofa',
        );
        continue;
      }
      // 主包自引用可能解析到 dist 声明；还原到源码以检查边界和循环。
      const resolved = packageImport
        ? resolve(root, 'src/index.ts')
        : ts.resolveModuleName(
            specifier,
            path,
            options,
            ts.sys,
            undefined,
            undefined,
            resolutionMode,
          ).resolvedModule?.resolvedFileName;
      if (!resolved) {
        if (/^(\.|\/|#)/.test(specifier)) {
          report(
            'unresolved-import',
            source,
            node,
            `无法解析本地依赖 ${specifier}`,
          );
        }
        continue;
      }
      const target = canonical(resolved);
      const targetName = name(target);
      if (files.has(target)) edges.add(target);
      if (target.split(sep).includes('node_modules')) continue;
      const targetOwner = moduleOf(target);
      const sameModule = owner !== undefined && owner === targetOwner;
      if (
        targetOwner &&
        !sameModule &&
        targetName !== `src/modules/${targetOwner}/index.ts`
      ) {
        report(
          'private-module-import',
          source,
          node,
          `跨 Module 只能导入 ${targetOwner}/index.ts，不能导入 ${targetName}`,
        );
      }
      if (
        owner &&
        targetOwner &&
        !sameModule &&
        !dependencies.get(owner)?.includes(targetOwner)
      ) {
        report(
          'forbidden-dependency',
          source,
          node,
          `Module ${owner} 不允许依赖 ${targetOwner}`,
        );
      }
      if (
        owner &&
        !targetOwner &&
        targetName.startsWith('src/') &&
        targetName !== 'src/workflow-contract.ts'
      ) {
        report(
          'module-root-import',
          source,
          node,
          `Module 不能反向导入顶层组装或入口文件 ${targetName}`,
        );
      }
      if (local.startsWith('src/') && !targetName.startsWith('src/')) {
        report(
          'host-scope-import',
          source,
          node,
          `主程序不能导入独立工作流、测试或工程脚本：${targetName}`,
        );
      }
      if (
        local.startsWith('workflows/') &&
        !targetName.startsWith('workflows/')
      ) {
        if (!(specifier === 'sofa' && typeOnly)) {
          report(
            'workflow-host-import',
            source,
            node,
            '独立工作流只能通过 import type 从 sofa 引用宿主公开类型',
          );
        }
      }
    }
  }

  // 所有静态依赖（包括类型、重导出与动态 import 的字面量）共同参与循环检查。
  const visited = new Set<string>();
  const active = new Set<string>();
  const stack: string[] = [];
  function visit(path: string): void {
    if (active.has(path)) {
      const cycle = [...stack.slice(stack.indexOf(path)), path];
      diagnostics.push({
        code: 'dependency-cycle',
        file: name(path),
        line: 1,
        message: `循环依赖：${cycle.map(name).join(' → ')}`,
      });
      return;
    }
    if (visited.has(path)) return;
    visited.add(path);
    active.add(path);
    stack.push(path);
    for (const target of graph.get(path) ?? []) visit(target);
    stack.pop();
    active.delete(path);
  }
  for (const path of graph.keys()) visit(path);
  return diagnostics;
}
