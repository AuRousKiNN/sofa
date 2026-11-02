// 后台角色与运行收尾的工件命名合同。测试注入夹具按这些名字在真实进程的
// 系统接口上定位临界区（见 docs/adr/0002-test-injection-freeze.md）；
// 改名或改换文件接口形态前先读该决定。此文件保持零依赖，夹具直接加载。
export const stateLockName = '.state.lock';
export const stateFileName = 'state.json';
export const reportFileName = 'report.json';
export const executorLeasePrefix = '.executor.';
export const executorLeaseSuffix = '.lock';
export const temporarySuffix = '.tmp';
export const completionFilePrefix = 'host-completed';
export const legacyCompletionFileName = 'host-completed.json';

/** 执行者租约锁；认领时创建并持有排他锁，锁载体永不删除。 */
export function executorLeaseName(lease: string) {
  return `${executorLeasePrefix}${lease}${executorLeaseSuffix}`;
}

/** 原子发布用的临时文件名；unique 使用 randomUUID。 */
export function temporaryName(name: string, unique: string) {
  return `.${name}.${unique}${temporarySuffix}`;
}

/** 每次执行专属的收尾事实文件名。 */
export function completionFileName(executionId: string) {
  return `${completionFilePrefix}.${executionId}.json`;
}
