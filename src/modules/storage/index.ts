export {
  openDatabase,
  migrateDatabase,
  backupDatabase,
  SchemaCompatibilityError,
  StorageOperationError,
} from './database.js';
export type {
  DatabaseScope,
  DatabaseOptions,
  BackupOptions,
  CompatibilityReason,
  StorageDatabase,
  StorageExecutor,
} from './database.js';
export {
  projects,
  processRecords,
  resourceOccupancies,
  runs,
  runEvents,
} from './schema/global.js';
export { projectIdentity } from './schema/project.js';
