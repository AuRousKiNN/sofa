import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listResourceOccupancies } from '../src/modules/coordination/index.js';
import { getRunDetails, listRuns } from '../src/modules/runs/index.js';
import { openDatabase } from '../src/modules/storage/index.js';
import { repository } from './project-support.js';

const cliPath = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const sourcePath = fileURLToPath(new URL('../workflows/', import.meta.url));
export function environment(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sofa-runs-cli-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const main = join(directory, '中文项目 with spaces');
  repository(main);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: directory,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  function cli(args: readonly string[], cwd = directory) {
    const result = spawnSync(process.execPath, [cliPath, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  }
  function ok(args: readonly string[], cwd = directory) {
    const result = cli(args, cwd);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  }
  function configure(
    workspace = main,
    code = "console.log('真实检查:' + process.cwd()); console.error('检查 stderr');",
  ) {
    ok(
      [
        'config',
        'set',
        '--project',
        'quality.checks.test.argv',
        JSON.stringify([process.execPath, '-e', code]),
      ],
      workspace,
    );
    ok(
      [
        'config',
        'set',
        '--project',
        'quality.not_applicable',
        JSON.stringify({
          lint: '无 lint 规则',
          typecheck: '无类型源码',
          build: '无构建产物',
        }),
      ],
      workspace,
    );
  }
  function database() {
    return openDatabase({
      scope: 'global',
      path: join(directory, '.sofa/sofa.db'),
      busyTimeoutMs: 5000,
    });
  }
  function details(id: string) {
    const db = database();
    try {
      const detail = getRunDetails(db, id);
      assert.ok(detail);
      return detail;
    } finally {
      db.close();
    }
  }
  function occupancies() {
    const db = database();
    try {
      return listResourceOccupancies(db);
    } finally {
      db.close();
    }
  }
  function records() {
    const db = database();
    try {
      return listRuns(db);
    } finally {
      db.close();
    }
  }
  function run(
    id: string,
    args: readonly string[] = ['检查说明'],
    source = 'global:quality',
    cwd = main,
  ) {
    return cli(['run', source, '--run-id', id, ...args], cwd);
  }
  function start(
    id: string,
    args: readonly string[] = ['长检查'],
    source = 'global:quality',
    fixture?: string,
  ) {
    const child = spawn(
      process.execPath,
      [
        ...(fixture
          ? [
              '--import',
              createRequire(import.meta.url).resolve('tsx/esm'),
              fixture,
            ]
          : [cliPath]),
        'run',
        source,
        '--run-id',
        id,
        ...args,
      ],
      { cwd: main, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '',
      stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const result = new Promise<{
      status: number | null;
      signal: NodeJS.Signals | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => {
        resolve({ status, signal, stdout, stderr });
      });
    });
    return { child, result, output: () => stdout, errors: () => stderr };
  }
  ok(['project', 'init'], main);
  function install(path: string) {
    mkdirSync(join(path, 'common'), { recursive: true });
    writeFileSync(join(path, 'package.json'), '{"type":"module"}');
    cpSync(join(sourcePath, 'quality.ts'), join(path, 'quality.ts'));
    cpSync(
      join(sourcePath, 'common/request.ts'),
      join(path, 'common/request.ts'),
    );
  }
  install(join(directory, '.sofa/workflow'));
  install(join(main, '.sofa/workflows'));
  configure();
  return {
    directory,
    env,
    main,
    cli,
    ok,
    configure,
    database,
    details,
    occupancies,
    records,
    run,
    start,
  };
}
