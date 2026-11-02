import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const mainWorktree = process.env.SOFA_MAIN_WORKTREE;
if (!mainWorktree) throw new Error('缺少主工作树路径');
const configuration: unknown = JSON.parse(readFileSync('sofa.json', 'utf8'));
if (
  !configuration ||
  typeof configuration !== 'object' ||
  !('project' in configuration)
)
  throw new Error('新树配置尚未就绪');
const report = {
  cwd: process.cwd(),
  source: process.env.SOFA_SOURCE_CHECKOUT,
  mainWorktree,
  path: process.env.SOFA_NEW_WORKTREE,
  args: process.argv.slice(2),
  project: configuration.project,
  marker: readFileSync(join(mainWorktree, 'main-marker.txt'), 'utf8'),
  inheritedPath: Boolean(process.env.PATH),
};
appendFileSync('init-events.jsonl', JSON.stringify(report) + '\n');
writeFileSync('.env.local', report.marker);
if (process.argv[2] === '--fail') {
  console.error('复制环境后初始化失败');
  process.exit(23);
}
console.log('项目初始化完成');
writeFileSync('initialized.json', JSON.stringify(report));
