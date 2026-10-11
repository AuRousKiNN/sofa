import { DatabaseSync } from 'node:sqlite';

// 只在独立测试 CLI 中注入：结束写入和释放后制造真实延迟外键约束，令 COMMIT 失败。
// 原生方法只通过 exec.call(this, ...) 使用，接收者始终是实际连接。
// eslint-disable-next-line @typescript-eslint/unbound-method
const exec = DatabaseSync.prototype.exec;
let injected = false;
DatabaseSync.prototype.exec = function (statement: string) {
  if (
    statement === 'COMMIT' &&
    !injected &&
    this.prepare(
      "SELECT name FROM sqlite_schema WHERE name = 'run_events'",
    ).get() &&
    this.prepare("SELECT id FROM run_events WHERE kind = 'finished'").get()
  ) {
    injected = true;
    exec.call(this, 'PRAGMA defer_foreign_keys = ON');
    this.prepare(
      "INSERT INTO run_events (run_id, host_process_id, workflow, kind, status, reason, recorded_at) VALUES ('missing', -1, 'fault', 'started', 'running', NULL, 'fault')",
    ).run();
  }
  return exec.call(this, statement);
};
await import('../../src/main.js');
