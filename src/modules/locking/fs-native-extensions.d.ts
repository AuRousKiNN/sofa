declare module 'fs-native-extensions' {
  export function waitForLockSync(fd: number): void;
  export function tryLock(fd: number, options?: { shared?: boolean }): boolean;
}
