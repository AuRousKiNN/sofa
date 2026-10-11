import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readRunLogFile } from '../src/modules/runs/index.js';

await test('3.3 日志查询有界读取开始时的字节，不订阅后续追加，空文件正常关闭', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'sofa-log-query-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'output.log');
  const initial = '开头' + '中'.repeat(100_000) + '结尾';
  writeFileSync(path, initial);
  let result = '',
    appended = false;
  for await (const chunk of readRunLogFile(path)) {
    result += chunk;
    if (!appended) {
      appendFileSync(path, '追加内容');
      appended = true;
    }
  }
  assert.equal(result, initial);
  writeFileSync(path, '');
  const empty: string[] = [];
  for await (const chunk of readRunLogFile(path)) empty.push(chunk);
  assert.deepEqual(empty, []);
});
