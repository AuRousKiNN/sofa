import { setTimeout as delay } from 'node:timers/promises';

// 本地模拟 agent：六段真实等待，各 10 秒，不访问网络、不修改业务文件。
const role = process.argv[2];
if (role !== 'builder' && role !== 'reviewer') throw new Error('未知模拟角色');
for (let step = 1; step <= 6; step++) {
  const startedAt = new Date().toISOString();
  console.log(JSON.stringify({ phase: 'started', role, step, startedAt }));
  await delay(10_000);
  console.log(JSON.stringify({ phase: 'completed', role, step, startedAt }));
}
