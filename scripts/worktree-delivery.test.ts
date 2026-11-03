import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  array,
  backgroundCli,
  backgroundReady,
  builder,
  cli,
  config,
  object,
  review,
  setup,
  stages,
} from './fixtures/harness.ts';

for (const linkedOnly of [false, true]) {
  await test(
    `${linkedOnly ? '两棵关联工作树' : '主工作树与关联工作树'}并行 build，独立提交并按 runId 查询交付归属`,
    { timeout: 30000 },
    async (t) => {
      const steps = (file: string, content: string, message: string) => [
        {
          role: 'builder',
          writes: { [file]: content },
          output: builder('实施任务', message),
        },
        { role: 'reviewer', expectedHeadMessage: message, output: review() },
      ];
      const f = setup(t, steps('first.txt', '第一项实现', '完成第一项任务'));
      const release = join(f.root, 'release');
      const check = (name: string, marker: string, ready: string) => ({
        name,
        command: process.execPath,
        args: [
          '-e',
          `
            const fs = require('node:fs');
            const [ready, release, marker] = process.argv.slice(1);
            console.log(marker + ':stdout');
            console.error(marker + ':stderr');
            fs.writeFileSync(ready, 'ready');
            const deadline = Date.now() + 15000;
            const timer = setInterval(() => {
              if (fs.existsSync(release)) clearInterval(timer);
              else if (Date.now() > deadline) {
                console.error('等待另一工作树的质量检查到达超时');
                process.exit(1);
              }
            }, 20);
          `,
          ready,
          release,
          marker,
        ],
      });
      const firstReady = join(f.root, 'first.ready');
      const secondReady = join(f.root, 'second.ready');
      config(f, {
        project: '并行交付项目',
        maxRepairRounds: 0,
        quality: [check('第一项检查', 'first-check-marker', firstReady)],
      });
      const first = linkedOnly ? join(f.root, 'first') : f.checkout;
      if (linkedOnly) f.git('worktree', 'add', '-qb', 'first-task', first);
      else f.git('branch', '-m', 'first-task');
      const second = join(f.root, 'second');
      f.git('worktree', 'add', '-qb', 'second-task', second);
      config(
        {
          ...f,
          checkout: second,
          git: (...args: string[]) => f.git('-C', second, ...args),
        },
        { quality: [check('第二项检查', 'second-check-marker', secondReady)] },
      );
      const tasks = [
        {
          checkout: realpathSync(first),
          branch: 'first-task',
          file: 'first.txt',
          content: '第一项实现',
          message: '完成第一项任务',
          check: '第一项检查',
          marker: 'first-check-marker',
          extra: {},
        },
        {
          checkout: realpathSync(second),
          branch: 'second-task',
          file: 'second.txt',
          content: '第二项实现',
          message: '完成第二项任务',
          check: '第二项检查',
          marker: 'second-check-marker',
          extra: {
            SOFA_FIXTURE: join(f.root, 'second-scenario.json'),
            SOFA_TRACE: join(f.root, 'second-trace.jsonl'),
          },
        },
      ].map((task) => ({
        ...task,
        base: f.git('-C', task.checkout, 'rev-parse', 'HEAD'),
      }));
      writeFileSync(
        join(f.root, 'second-scenario.json'),
        JSON.stringify(steps('second.txt', '第二项实现', '完成第二项任务')),
      );
      const running = tasks.map((task) =>
        backgroundCli(
          f,
          t,
          ['build', task.message, '--cwd', task.checkout],
          task.extra,
        ),
      );
      let finished: PromiseSettledResult<Record<string, unknown>>[];
      try {
        // 只有两边的检查都仍在等待时才放行，串行执行会在此明确超时。
        await backgroundReady(
          () => existsSync(firstReady) && existsSync(secondReady),
        );
      } catch (cause) {
        throw new Error(
          `质量检查未能重叠：第一项到达=${existsSync(firstReady)}，第二项到达=${existsSync(secondReady)}`,
          { cause },
        );
      } finally {
        writeFileSync(release, 'release');
        // 失败时也等待两个 CLI 退出，再由 setup 删除临时仓库。
        finished = await Promise.allSettled(running.map((run) => run.result()));
      }
      const results = finished.map((entry) => {
        if (entry.status === 'rejected') assert.fail(String(entry.reason));
        return entry.value;
      });
      const runIds = results.map((result) => String(result.runId));
      assert.equal(new Set(runIds).size, 2);
      assert.deepEqual(
        array(f.run('runs').raw)
          .map((run) => object(run).id)
          .sort(),
        [...runIds].sort(),
      );
      for (const [index, task] of tasks.entries()) {
        const result = object(results[index]);
        const runId = String(result.runId);
        assert.equal(result.status, 'completed');
        assert.equal(result.acceptance, 'passed');
        assert.equal(result.checkout, task.checkout);
        assert.equal(
          f.git('-C', task.checkout, 'branch', '--show-current'),
          task.branch,
        );
        assert.equal(f.git('-C', task.checkout, 'status', '--porcelain'), '');
        const head = f.git('rev-parse', task.branch);
        assert.notEqual(head, task.base);
        assert.equal(
          f.git('rev-list', '--count', `${task.base}..${head}`),
          '1',
        );
        assert.equal(f.git('diff', '--name-only', task.base, head), task.file);
        assert.equal(f.git('show', `${head}:${task.file}`), task.content);
        assert.equal(
          f.git('log', '-1', '--format=%s', task.branch),
          task.message,
        );
        const detail = f.run('show', runId);
        assert.equal(detail.code, 0, detail.stderr);
        assert.equal(detail.data.checkout, task.checkout);
        assert.equal(detail.data.project, '并行交付项目');
        assert.equal(detail.data.status, 'completed');
        assert.equal(detail.data.acceptance, 'passed');
        assert.equal(object(detail.data.result).reviewBase, task.base);
        assert.deepEqual(
          stages(detail.data, 'implementation-commit').map(
            (stage) => stage.result,
          ),
          [{ status: 'committed', files: [task.file], commit: head }],
        );
        const qualityStage = object(stages(detail.data, 'quality')[0]);
        const quality = object(qualityStage.result);
        assert.equal(quality.passed, true);
        const checks = array(quality.checks).map(object);
        assert.deepEqual(
          checks.map((entry) => [entry.name, entry.passed]),
          [[task.check, true]],
        );
        const logs = f.run('logs', runId);
        assert.equal(logs.code, 0, logs.stderr);
        const commands = array(logs.raw).map(object);
        const reference = commands.find((entry) => entry.name === task.check);
        assert.ok(reference);
        const command = array(object(array(qualityStage.attempts)[0]).commands)
          .map(object)
          .find((entry) => entry.id === reference.id);
        assert.ok(command);
        assert.equal(command.name, task.check);
        assert.equal(command.cwd, task.checkout);
        assert.equal(object(command.result).exitCode, 0);
        const other = tasks.find((entry) => entry !== task);
        assert.ok(other);
        assert.ok(commands.every((entry) => entry.name !== other.check));
        for (const stream of ['stdout', 'stderr']) {
          const output: string = execFileSync(
            process.execPath,
            [
              cli,
              'logs',
              runId,
              '--command',
              String(command.id),
              '--stream',
              stream,
            ],
            { cwd: f.checkout, env: f.env, encoding: 'utf8', timeout: 5000 },
          );
          assert.equal(output, `${task.marker}:${stream}\n`);
          assert.ok(!output.includes(other.marker));
        }
      }
    },
  );
}
