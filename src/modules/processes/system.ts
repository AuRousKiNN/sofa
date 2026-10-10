import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { ProcessIdentity, ProcessInspection } from './types.js';

export interface SystemProcess extends ProcessIdentity {
  readonly group: number;
  readonly zombie: boolean;
}

/** 内部 seam 只替换 OS 核查/信号，用于确定性注入权限拒绝和身份变化。 */
export interface ProcessSystem {
  snapshot(): readonly SystemProcess[];
  signal(group: number, signal: 'SIGTERM' | 'SIGKILL'): void;
}

function snapshot(): SystemProcess[] {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error(`受管进程暂不支持 ${process.platform}`);
  }
  const output = execFileSync(
    '/bin/ps',
    ['-ww', '-axo', 'pid=,pgid=,lstart=,stat=,command='],
    {
      encoding: 'utf8',
      timeout: 1000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const rows: SystemProcess[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const match = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) throw new Error('无法解析 OS 进程身份');
    const [, pidText, groupText, started, state, command] = match;
    if (!pidText || !groupText || !started || !state || !command)
      throw new Error('OS 进程身份字段缺失');
    const pid = Number(pidText);
    let startMarker = `darwin:${started}`;
    if (process.platform === 'linux') {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
        // comm 可包含空格和括号；从最后一个右括号后解析 stat 的第 22 字段。
        const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
        if (!ticks || !/^\d+$/.test(ticks)) throw new Error('缺少启动 ticks');
        const boot = readFileSync(
          '/proc/sys/kernel/random/boot_id',
          'utf8',
        ).trim();
        startMarker = `linux:${boot}:${ticks}`;
      } catch (cause) {
        // 列表与 /proc 之间退出的进程不再活动；权限或结构错误保留未知。
        if (
          cause instanceof Error &&
          'code' in cause &&
          cause.code === 'ENOENT'
        )
          continue;
        throw cause;
      }
    }
    rows.push({
      pid,
      group: Number(groupText),
      startMarker,
      command,
      zombie: state.startsWith('Z'),
    });
  }
  return rows;
}

export const processSystem: ProcessSystem = {
  snapshot,
  signal: (group, signal) => process.kill(-group, signal),
};

export function inspection(
  identity: ProcessIdentity,
  rows: readonly SystemProcess[],
): ProcessInspection {
  const actual = rows.find((row) => row.pid === identity.pid);
  if (!actual) return { status: 'exited', evidence: 'absent' };
  if (actual.startMarker !== identity.startMarker)
    return { status: 'exited', evidence: 'reused' };
  if (actual.zombie) return { status: 'exited', evidence: 'zombie' };
  // 同一进程可通过 exec 或修改标题改变命令，不能把变化当成退出。
  if (actual.command !== identity.command)
    return { status: 'unknown', cause: new Error('实际命令行发生变化') };
  return { status: 'alive', identity: actual };
}

/** 只读核查；查询失败与 PID 复用分别表达，不读取数据库 ended_at。 */
export function inspectProcess(identity: ProcessIdentity): ProcessInspection {
  if (
    !Number.isSafeInteger(identity.pid) ||
    identity.pid <= 0 ||
    !identity.startMarker ||
    !identity.command
  )
    throw new TypeError('进程身份必须包含有效 PID、启动标记与完整命令');
  try {
    return inspection(identity, processSystem.snapshot());
  } catch (cause) {
    return { status: 'unknown', cause };
  }
}
