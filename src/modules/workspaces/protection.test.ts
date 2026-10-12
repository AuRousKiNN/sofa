import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProtection } from './protection.js';
import { WorkspacePermissionError } from './types.js';

await test('恢复前外部编辑文件与 index 时拒绝覆盖，最终核查也不能覆盖冲突现场', async () => {
  // 参与者为角色越界、核查/恢复和外部编辑；同步点固定在观察之后、恢复之前。
  // 不变量：第二次编辑的内容和 index 永远保留，权限失败不会因最终核查而消失。
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sofa-restore-race-')));
  function git(args: readonly string[]) {
    const result = spawnSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  try {
    git(['init', '-b', 'main']);
    writeFileSync(join(root, 'code.txt'), '原始内容');
    writeFileSync(join(root, 'other.txt'), '原始其他文件');
    git(['add', '.']);
    const indexPath = join(root, '.git/index');
    let externalIndex: Buffer | undefined;
    const snapshot = await createProtection(
      { workspacePath: root, writes: [], protectedFiles: [] },
      (args) => Promise.resolve(git(args)),
      {
        beforeRestore(path) {
          if (path === indexPath) {
            writeFileSync(join(root, 'other.txt'), '外部并行编辑');
            git(['add', 'other.txt']);
            externalIndex = readFileSync(indexPath);
          } else if (path === join(root, 'code.txt'))
            writeFileSync(path, '外部再次编辑');
          return Promise.resolve();
        },
      },
    );
    try {
      writeFileSync(join(root, 'code.txt'), '角色越界');
      git(['add', 'code.txt']);
      await assert.rejects(snapshot.check(), (error: unknown) => {
        assert.ok(error instanceof WorkspacePermissionError);
        assert.ok(
          error.breaches.some(
            (item) => item.path === '@git-index' && item.status === 'conflict',
          ),
        );
        assert.ok(
          error.breaches.some(
            (item) => item.path === 'code.txt' && item.status === 'conflict',
          ),
        );
        return true;
      });
      assert.equal(
        readFileSync(join(root, 'code.txt'), 'utf8'),
        '外部再次编辑',
      );
      assert.deepEqual(readFileSync(indexPath), externalIndex);
      await assert.rejects(snapshot.check(), WorkspacePermissionError);
      assert.equal(
        readFileSync(join(root, 'code.txt'), 'utf8'),
        '外部再次编辑',
      );
      assert.deepEqual(readFileSync(indexPath), externalIndex);
    } finally {
      await snapshot.close();
    }
    await assert.rejects(snapshot.check(), /已关闭/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
