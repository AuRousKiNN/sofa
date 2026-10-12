import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import type { DeliveryDocumentOutput } from '../../workflow-contract.js';
import type { Workspaces } from '../workspaces/index.js';
import {
  read,
  ordinary,
  replace,
  sha256,
  publicationError,
} from './artifacts.js';
import {
  publicationDocuments,
  parseOverview,
  overviewPage,
  specificationIndexHeader,
} from './overview.js';
import { buildRepository } from './build-repository.js';
import type { DeliveryPublication } from './build-repository.js';
import type { PlanningContext } from './types.js';
import { planningRepository } from './repository.js';

export async function immutable(
  root: string,
  path: string,
  content: string,
): Promise<void> {
  if ((await ordinary(root, dirname(path))) === null)
    await mkdir(dirname(path), { recursive: true });
  const old = await read(root, path);
  if (old !== null && old !== content)
    throw new Error(`不可变报告或回执内容冲突：${path}`);
  await replace(
    { workspacePath: root, signal: new AbortController().signal },
    path,
    old,
    content,
  );
}
export async function reportHistory(
  context: PlanningContext,
  key: string,
): Promise<string[]> {
  const directory = join(context.workspacePath, 'specs', key, 'executions');
  if ((await ordinary(context.workspacePath, directory)) === null) return [];
  const result: string[] = [];
  for (const run of (await readdir(directory)).sort()) {
    const path = join(directory, run);
    if ((await ordinary(context.workspacePath, path)) !== 'directory')
      throw new Error('执行历史目录无效');
    for (const file of (await readdir(path)).sort()) {
      if (!file.endsWith('.md')) continue;
      const report = join(path, file);
      if (!(await read(context.workspacePath, report))?.trim())
        throw new Error('执行历史报告为空');
      result.push(relative(context.workspacePath, report));
    }
  }
  return result;
}
export async function preparePublication(
  context: PlanningContext,
  saved: DeliveryPublication,
  output: DeliveryDocumentOutput,
) {
  const data = saved.contents,
    bound = data.context;
  if (
    output.executionDraftPath !== bound.executionDraftPath ||
    output.overviewDraftPath !== bound.overviewDraftPath ||
    output.documentedFiles.some(
      (path) => !bound.changes.changedFiles.includes(path),
    )
  )
    throw new Error('documenter 改变了绑定草稿路径或声明未捕获的变更');
  const declared = output.artifacts.map((ref) => ref.path);
  if (
    declared.length !== 2 ||
    !declared.includes(bound.executionDraftPath) ||
    !declared.includes(bound.overviewDraftPath)
  )
    throw new Error('documenter artifacts 必须恰好包含两份绑定草稿');
  const drafts = await Promise.all([
    read(data.dataPath, bound.executionDraftPath),
    read(data.dataPath, bound.overviewDraftPath),
  ]);
  const [execution, overview] = drafts;
  if (
    !execution?.trim() ||
    !overview?.trim() ||
    drafts.some(
      (text) => text?.startsWith('---') || text?.includes('<!-- sofa:'),
    )
  )
    throw new Error('草稿必须为非空正文，不能含宿主管理元数据');
  const nav = [...bound.history, bound.documentPath]
    .map(
      (path) =>
        `- [${path}](${encodeURI(relative(join(context.workspacePath, 'specs', data.specKey), join(context.workspacePath, path)))})`,
    )
    .join('\n');
  const documents = await publicationDocuments(
    context,
    {
      specPath: bound.specPath,
      specKey: data.specKey,
      overview: bound.overview,
    },
    bound.specText,
    undefined,
    undefined,
    {
      observedAt: data.observedAt,
      baseline: bound.changes.baseline,
      acceptance: '待完成',
      body: overview.trim() + '\n\n## 执行报告导航\n\n' + nav + '\n',
    },
  );
  const reportText =
    `---\nrun_id: ${JSON.stringify(context.runId)}\nexecution_id: ${JSON.stringify(bound.executionId)}\nspec_path: ${JSON.stringify(bound.specPath)}\nrevision: ${data.revision}\nbaseline: ${bound.changes.baseline}\nobserved_at: ${JSON.stringify(data.observedAt)}\nscope: 整个规格\nfinish: 待完成\n---\n\n[规格](../../spec.md) · [现状](../../README.md)\n\n` +
    execution.trim() +
    '\n';
  return {
    ...data,
    reportText,
    overviewText: documents.overviewAfter,
    indexAfter: documents.indexAfter,
  };
}
export async function recoverPublication(
  context: PlanningContext,
  executionId?: string,
): Promise<DeliveryPublication> {
  const repo = buildRepository(context.database.db);
  let saved = repo.publication(context.runId, executionId);
  if (!saved || saved.state === 'drafting')
    throw new Error('没有经过验证并保存的发布内容，不能 recover');
  const data = saved.contents;
  if (
    data.workspacePath !== context.workspacePath ||
    data.projectId !== context.projectId
  )
    throw new Error('发布恢复工作树或项目归属冲突');
  const reportPath = join(context.workspacePath, data.context.documentPath);
  if (saved.state === 'published') {
    if ((await read(context.workspacePath, reportPath)) !== data.reportText)
      throw new Error('不可变正式报告内容冲突');
    return saved;
  }
  if (
    data.reportText === null ||
    data.overviewText === null ||
    data.indexAfter === null
  )
    throw new Error('已验证发布内容不完整');
  try {
    context.signal.throwIfAborted();
    await immutable(context.workspacePath, reportPath, data.reportText);
    context.database.transaction((db) =>
      buildRepository(db).updatePublication(saved!.executionId, {
        state: 'report-written',
        error: null,
      }),
    );
    await replace(
      context,
      join(context.workspacePath, 'specs', data.specKey, 'README.md'),
      data.context.overview,
      data.overviewText,
    );
    context.database.transaction((db) =>
      buildRepository(db).updatePublication(saved!.executionId, {
        state: 'overview-written',
      }),
    );
    await replace(
      context,
      join(context.workspacePath, 'specs/README.md'),
      data.indexBefore,
      data.indexAfter,
    );
    await immutable(data.dataPath, data.handoffPath, data.reportText);
    context.signal.throwIfAborted();
    context.database.transaction((db) =>
      buildRepository(db).updatePublication(saved!.executionId, {
        state: 'published',
      }),
    );
    saved = repo.publication(context.runId, saved.executionId);
    if (!saved) throw new Error('发布记录丢失');
    return saved;
  } catch (cause) {
    try {
      context.database.transaction((db) =>
        buildRepository(db).updatePublication(data.context.executionId, {
          error: publicationError(cause),
        }),
      );
    } catch (error) {
      throw new AggregateError([cause, error], '发布及错误保存失败', {
        cause: error,
      });
    }
    throw cause;
  }
}
export async function syncPublication(
  context: PlanningContext,
  workspaces: Workspaces,
  executionId?: string,
): Promise<void> {
  const repo = buildRepository(context.database.db);
  const saved = repo.publication(context.runId, executionId);
  if (
    !saved ||
    saved.finishState === 'pending_finish' ||
    saved.accepted === null ||
    saved.finishedAt === null
  )
    throw new Error('结束事实未知，不能 sync；sync 不重新执行交付 finish');
  if (saved.state !== 'published')
    throw new Error('文档发布尚未完成，先 recover');
  if (saved.finishState === 'synced') return;
  let data = saved.contents;
  const overviewPath = join(
    context.workspacePath,
    'specs',
    data.specKey,
    'README.md',
  );
  try {
    const acceptance = {
      executionId: saved.executionId,
      runId: context.runId,
      specPath: data.context.specPath,
      scope: '整个规格',
      accepted: saved.accepted,
      baseline: data.context.changes.baseline,
      review: data.context.decision.receiptPath,
      checks: data.context.checks,
      finishedAt: saved.finishedAt,
    };
    // 范围验收是确定结束事实的不可变投影；之后索引或 Git 失败不改写它。
    context.database.transaction((db) =>
      buildRepository(db).acceptance({
        executionId: saved.executionId,
        runId: context.runId,
        projectId: context.projectId,
        workspacePath: context.workspacePath,
        specPath: data.context.specPath,
        baseline: data.context.changes.baseline,
        accepted: saved.accepted!,
        contents: JSON.stringify(acceptance),
        recordedAt: saved.finishedAt!,
      }),
    );
    if (data.projection === null) {
      if (data.overviewText === null) throw new Error('发布概览缺失');
      const { meta, body } = parseOverview(
        data.overviewText,
        data.context.specPath,
      );
      meta.acceptance = saved.accepted ? '通过' : '未验收';
      const projection = overviewPage(
        meta,
        body,
        sha256(data.context.specText),
      );
      const docs = await publicationDocuments(
        context,
        {
          specPath: data.context.specPath,
          specKey: data.specKey,
          overview: projection,
        },
        data.context.specText,
      );
      const projectionIndexBefore = await read(
        context.workspacePath,
        join(context.workspacePath, 'specs/README.md'),
      );
      data = {
        ...data,
        projection,
        projectionIndex: docs.indexAfter,
        projectionIndexBefore,
      };
      context.database.transaction((db) =>
        buildRepository(db).updatePublication(saved.executionId, {
          contents: JSON.stringify(data),
        }),
      );
    }
    if (data.projection === null || data.projectionIndex === null)
      throw new Error('结束投影内容缺失');
    await replace(context, overviewPath, data.overviewText, data.projection);
    await replace(
      context,
      join(context.workspacePath, 'specs/README.md'),
      data.projectionIndexBefore,
      data.projectionIndex,
    );
    context.database.transaction((db) =>
      buildRepository(db).updatePublication(saved.executionId, {
        finishState: 'projected',
      }),
    );
    if (
      saved.accepted &&
      (await read(
        context.workspacePath,
        join(context.workspacePath, data.context.documentPath),
      )) !== data.reportText
    )
      throw new Error('正式报告与已验证内容不一致，不能提交结束同步');
    const sha = saved.accepted
      ? await workspaces.commit(
          context.workspacePath,
          '同步规格验收事实与索引',
          [
            data.context.documentPath,
            `specs/${data.specKey}/README.md`,
            'specs/README.md',
          ],
          { signal: context.signal },
        )
      : null;
    context.database.transaction((db) =>
      buildRepository(db).updatePublication(saved.executionId, {
        finishState: 'synced',
        projectionCommitSha: sha,
        error: null,
      }),
    );
  } catch (cause) {
    try {
      context.database.transaction((db) =>
        buildRepository(db).updatePublication(saved.executionId, {
          error: publicationError(cause),
        }),
      );
    } catch (error) {
      throw new AggregateError([cause, error], '结束同步及错误保存失败', {
        cause: error,
      });
    }
    throw cause;
  }
}
export async function rebuildDeliveryIndex(
  context: PlanningContext,
): Promise<readonly string[]> {
  const before = await read(
    context.workspacePath,
    join(context.workspacePath, 'specs/README.md'),
  );
  const directory = join(context.workspacePath, 'specs');
  if ((await ordinary(context.workspacePath, directory)) === null)
    throw new Error('执行工作树没有 specs 目录');
  const rows = (await readdir(directory)).sort();
  for (const key of rows) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) continue;
    const specPath = `specs/${key}/spec.md`;
    const spec = await read(
      context.workspacePath,
      resolve(context.workspacePath, specPath),
    );
    if (!spec) continue;
    const overview = await read(
      context.workspacePath,
      join(directory, key, 'README.md'),
    );
    if (overview === null) continue;
    const docs = await publicationDocuments(
      context,
      { specPath, specKey: key, overview },
      spec,
    );
    await replace(
      context,
      join(context.workspacePath, 'specs/README.md'),
      before,
      docs.indexAfter,
    );
    context.database.transaction((db) =>
      planningRepository(db).index(
        context.projectId,
        context.workspacePath,
        docs.rows.map((row) => ({
          specKey: row.specKey,
          specPath: row.specPath,
          revision: row.revision,
          sha256: row.sha256,
          title: row.title,
        })),
      ),
    );
    return docs.rows
      .filter((row) => row.meta.acceptance === '待完成')
      .map((row) => row.specPath);
  }
  await replace(
    context,
    join(context.workspacePath, 'specs/README.md'),
    before,
    specificationIndexHeader,
  );
  context.database.transaction((db) =>
    planningRepository(db).index(context.projectId, context.workspacePath, []),
  );
  return [];
}
