import { requestJson } from './client';
import {
  attemptDetailResponseSchema,
  logChunkResponseSchema,
  logCommandsResponseSchema,
  projectsResponseSchema,
  runDetailSchema,
  runEventsResponseSchema,
  runsPageResponseSchema,
} from './schemas';
import type {
  AttemptDetailResponse,
  AttemptId,
  CommandId,
  LogChunkResponse,
  LogCommandsResponse,
  LogStream,
  ProjectIdentity,
  ProjectsResponse,
  RunDetail,
  RunEventsResponse,
  RunId,
  RunsPageResponse,
} from './schemas';

export interface FetchRunsParams {
  page?: number;
  pageSize?: number;
  project?: ProjectIdentity | null;
  checkout?: string | null;
}

export interface FetchAttemptDetailParams {
  runId: RunId;
  attemptId: AttemptId;
}

export interface FetchRunEventsParams {
  runId: RunId;
  after?: number;
  limit?: number;
  attemptId?: AttemptId;
}

export interface FetchLogChunkParams {
  runId: RunId;
  command: CommandId;
  stream?: LogStream;
  offset?: number;
  limit?: number;
}

function runPath(runId: RunId): string {
  return `/api/runs/${encodeURIComponent(runId)}`;
}

export function fetchProjects(signal: AbortSignal): Promise<ProjectsResponse> {
  return requestJson('/api/projects', projectsResponseSchema, signal);
}

export function fetchRuns(
  params: FetchRunsParams,
  signal: AbortSignal,
): Promise<RunsPageResponse> {
  const query = new URLSearchParams();
  if (params.page !== undefined) query.set('page', String(params.page));
  if (params.pageSize !== undefined) {
    query.set('pageSize', String(params.pageSize));
  }
  if (params.project) {
    query.set('projectKind', params.project.kind);
    query.set('project', params.project.id);
  }
  if (params.checkout) {
    query.set('checkout', params.checkout);
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return requestJson(`/api/runs${suffix}`, runsPageResponseSchema, signal);
}

export function fetchRunDetail(
  runId: RunId,
  signal: AbortSignal,
): Promise<RunDetail> {
  return requestJson(runPath(runId), runDetailSchema, signal);
}

export function fetchAttemptDetail(
  params: FetchAttemptDetailParams,
  signal: AbortSignal,
): Promise<AttemptDetailResponse> {
  return requestJson(
    `${runPath(params.runId)}/attempts/${encodeURIComponent(params.attemptId)}`,
    attemptDetailResponseSchema,
    signal,
  );
}

export function fetchRunEvents(
  params: FetchRunEventsParams,
  signal: AbortSignal,
): Promise<RunEventsResponse> {
  const query = new URLSearchParams({
    after: String(params.after ?? 0),
    limit: String(params.limit ?? 100),
  });
  if (params.attemptId !== undefined) {
    query.set('attemptId', params.attemptId);
  }
  return requestJson(
    `${runPath(params.runId)}/events?${query.toString()}`,
    runEventsResponseSchema,
    signal,
  );
}

export function fetchLogCommands(
  runId: RunId,
  signal: AbortSignal,
): Promise<LogCommandsResponse> {
  return requestJson(
    `${runPath(runId)}/logs`,
    logCommandsResponseSchema,
    signal,
  );
}

export function fetchLogChunk(
  params: FetchLogChunkParams,
  signal: AbortSignal,
): Promise<LogChunkResponse> {
  const query = new URLSearchParams({
    command: params.command,
    stream: params.stream ?? 'stdout',
    offset: String(params.offset ?? 0),
    limit: String(params.limit ?? 65536),
  });
  return requestJson(
    `${runPath(params.runId)}/logs?${query.toString()}`,
    logChunkResponseSchema,
    signal,
  );
}
