import { stat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { WorkflowInput } from 'sofa';

/** 沿用普通文本/文件识别；请求文件始终按命令启动目录定位。 */
export async function readRequest(
  input: WorkflowInput,
  startupDirectory: string,
  workflow = 'quality',
): Promise<string> {
  return (await readRequestBinding(input, startupDirectory, workflow)).request;
}

export async function readRequestBinding(
  input: WorkflowInput,
  startupDirectory: string,
  workflow: string,
): Promise<{ request: string; filePath: string | null }> {
  const argument = input.positionals[0];
  if (
    input.positionals.length !== 1 ||
    !argument?.trim() ||
    argument.includes('\0')
  )
    throw new Error(`${workflow} 需要一个非空请求文本或文件路径`);
  if (Object.keys(input.options).length)
    throw new Error(`${workflow} 不接受业务选项`);
  const path = resolve(startupDirectory, argument);
  let file = false;
  try {
    file = (await stat(path)).isFile();
  } catch (cause) {
    // 不存在或不能作为文件路径的输入按普通文本处理。
    if (!(
      cause instanceof Error &&
      'code' in cause &&
      ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(String(cause.code))
    ))
      throw cause;
  }
  const request = file ? await readFile(path, 'utf8') : argument;
  if (!request.trim()) throw new Error('请求文件不能为空');
  return { request, filePath: file ? path : null };
}
