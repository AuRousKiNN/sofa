import { spawnSync } from 'node:child_process';

const [mode, ...filters] = process.argv.slice(2);
if (!['test', 'static', 'all', 'types'].includes(mode ?? ''))
  throw new Error('验证模式必须为 test、static、all 或 types');
const files: string[] = [],
  options: string[] = [];
for (let index = 0; index < filters.length; index++) {
  const argument = filters[index];
  if (!argument || argument === '--') continue;
  if (argument === '--test-name-pattern') {
    const pattern = filters[++index];
    if (!pattern) throw new Error('--test-name-pattern 需要名称表达式');
    options.push(`--test-name-pattern=${pattern}`);
  } else if (argument.startsWith('--test-name-pattern='))
    options.push(argument);
  else if (argument.startsWith('-'))
    throw new Error(`不支持的测试参数：${argument}`);
  else files.push(argument);
}
function run(file: string, args: string[]) {
  const result = spawnSync(file, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// 三个验收入口与独立类型检查共用构建；下游步骤不再隐式构建。
run('pnpm', ['run', 'build']);
if (mode !== 'test') {
  run('pnpm', ['exec', 'tsc', '--noEmit']);
  run('pnpm', ['exec', 'tsc', '-p', 'workflows/tsconfig.json']);
  if (mode !== 'types') {
    for (const script of ['lint', 'format:check']) run('pnpm', ['run', script]);
  }
}
if (mode === 'test' || mode === 'all') {
  run(process.execPath, [
    '--import',
    'tsx',
    '--test',
    '--test-concurrency=2',
    ...options,
    ...(files.length ? files : ['tests/**/*.test.ts']),
  ]);
}
