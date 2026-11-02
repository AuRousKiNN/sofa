export interface CommandInput {
  command: string;
  args: readonly string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}
export interface CommandResult {
  status: 'exited' | 'failed' | 'cancelled';
  pid: number | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  error: string | null;
  cleanupErrors: string[];
  outputComplete: boolean;
  exitObserved: boolean;
}
export interface CommandInteraction {
  start(write: (message: string) => void, end: () => void): void;
  output(data: Buffer): void;
  closed(result: CommandResult): void;
}
export interface CommandScope {
  execute(
    input: CommandInput,
    logs: { stdout: string; stderr: string },
    interaction?: CommandInteraction,
  ): Promise<CommandResult>;
  close(): Promise<string[]>;
}
