export type {
  AttemptDataLookupState,
  AttemptInspectorCallbacks,
  AttemptInspectorProps,
  AttemptInspectorViewModel,
  BuilderProtectionViolationViewModel,
  CommandLogsTabViewModel,
  DecomposerTaskViewModel,
  EventItemViewModel,
  EventsTabViewModel,
  GenericKeyValueEntry,
  InspectorHeaderViewModel,
  InspectorRoleHeaderMeta,
  InspectorTabDescriptor,
  InspectorTabId,
  LogCommandOptionViewModel,
  ModelRuntimeMeta,
  ModelSettingComparisonRow,
  ModelTabViewModel,
  OutputResultViewModel,
  OutputTabViewModel,
  PinnedErrorBannerViewModel,
  PromptCardId,
  PromptCardViewModel,
  PromptViewMode,
  QualityCheckViewModel,
  RawJsonTabViewModel,
  ReviewAxisViewModel,
  ReviewFindingViewModel,
  RoundGateStageViewModel,
  ScoutFindingViewModel,
  SiblingAttemptPill,
  UseAttemptInspectorOptions,
} from './contracts';

export {
  computeInspectorTabs,
  shapeEventsTab,
  shapeInspectorHeader,
  shapeLogCommandOptions,
  shapeModelTab,
  shapeOutputTab,
  shapePinnedErrorBanner,
  shapeRawJsonTab,
  tryParseAgentRecord,
} from './shaping';

export { useAttemptData } from './use-attempt-data';
export type {
  UseAttemptDataOptions,
  UseAttemptDataResult,
} from './use-attempt-data';

export { useInspectorTabs } from './use-inspector-tabs';
export type {
  UseInspectorTabsOptions,
  UseInspectorTabsResult,
} from './use-inspector-tabs';

export { useCommandLogs } from './use-command-logs';
export type {
  UseCommandLogsOptions,
  UseCommandLogsResult,
} from './use-command-logs';

export { useAttemptInspector } from './use-attempt-inspector';
