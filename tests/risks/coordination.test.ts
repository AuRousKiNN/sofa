import assert from 'node:assert/strict';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { scenarios, root } from '../support/environment.js';
import type { Environment } from '../support/environment.js';

const scenario = scenarios();
function host(env: Environment, workspace: string, id: string, hold = false) {
  return env.start(process.execPath, [
    '--import',
    join(root, 'node_modules/tsx/dist/loader.mjs'),
    join(root, 'tests/support/lock-host.ts'),
    join(env.home, '.sofa/sofa.db'),
    workspace,
    id,
    hold ? 'hold' : 'once',
  ]);
}
scenario(
  '多个真实宿主同树只读仍独占，异树并行，释放后重新准入',
  async (env) => {
    const first = host(env, env.repo, 'first', true);
    await first.ready(/acquired/);
    const competitor = host(env, env.repo, 'competitor');
    assert.match((await competitor.done).stdout, /conflict/);
    const other = join(env.state, 'other');
    await mkdir(other);
    const parallel = host(env, other, 'parallel', true);
    await parallel.ready(/acquired/);
    first.child.stdin.end('release\n');
    assert.equal((await first.done).code, 0);
    const next = host(env, env.repo, 'next');
    assert.match((await next.done).stdout, /acquired/);
    parallel.child.stdin.end('release\n');
    assert.equal((await parallel.done).code, 0);
  },
);
scenario(
  '符号链接指向同树时冲突，宿主硬退出后内核解锁且不依赖诊断清理',
  async (env) => {
    const alias = join(env.state, 'alias');
    await symlink(env.repo, alias);
    const first = host(env, env.repo, 'crashed', true);
    await first.ready(/acquired/);
    assert.match((await host(env, alias, 'alias').done).stdout, /conflict/);
    first.signal('SIGKILL');
    assert.equal((await first.done).signal, 'SIGKILL');
    const next = host(env, alias, 'after-crash');
    assert.match((await next.done).stdout, /acquired/);
  },
);
