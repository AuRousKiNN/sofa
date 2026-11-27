import { checkFrontend } from './frontend-architecture.js';
import { fileURLToPath } from 'node:url';
import { checkArchitecture } from './architecture.js';

try {
  const diagnostics = checkArchitecture(
    fileURLToPath(new URL('../', import.meta.url)),
  );
  diagnostics.push(
    ...checkFrontend(fileURLToPath(new URL('../', import.meta.url))),
  );
  for (const diagnostic of diagnostics) {
    console.error(
      `${diagnostic.file}:${diagnostic.line} [${diagnostic.code}] ${diagnostic.message}`,
    );
  }
  process.exitCode = diagnostics.length ? 1 : 0;
  if (!diagnostics.length) console.log('主程序与内置工作流架构检查通过');
} catch (error: unknown) {
  console.error('架构检查失败：', error);
  process.exitCode = 1;
}
