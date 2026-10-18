import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

export class HistoryQueryError extends Error {
  constructor(
    readonly code:
      | 'run_not_found'
      | 'attempt_not_found'
      | 'command_not_found'
      | 'invalid_query'
      | 'invalid_log',
    message: string,
  ) {
    super(message);
  }
}
export function validateLogRange(input: {
  stream: string;
  offset: number;
  limit: number;
}) {
  if (input.stream !== 'stdout' && input.stream !== 'stderr')
    throw new HistoryQueryError(
      'invalid_query',
      'stream 必须为 stdout 或 stderr',
    );
  if (!Number.isSafeInteger(input.offset) || input.offset < 0)
    throw new HistoryQueryError('invalid_query', 'offset 必须为非负安全整数');
  if (
    !Number.isSafeInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 1048576
  )
    throw new HistoryQueryError('invalid_query', 'limit 必须为 1–1048576');
  return input.stream;
}
export function readLogBytes(
  dataRoot: string,
  runId: string,
  reference: string,
  offset: number,
  limit: number,
) {
  const path = realpathSync(reference);
  const base = realpathSync(join(dataRoot, 'runs', runId));
  const tail = relative(base, path);
  if (
    !tail ||
    tail === '..' ||
    tail.startsWith('../') ||
    resolve(base, tail) !== path
  )
    throw new HistoryQueryError('invalid_log', '日志引用超出运行目录');
  // 非阻塞打开使 FIFO 等特殊文件也能在描述符检查时及时拒绝。
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile())
      throw new HistoryQueryError('invalid_log', '日志引用不是普通文件');
    const buffer = Buffer.alloc(limit);
    const size = readSync(fd, buffer, 0, buffer.length, offset);
    return buffer.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}
