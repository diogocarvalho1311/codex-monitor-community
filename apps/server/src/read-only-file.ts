import { constants, closeSync, fstatSync, lstatSync, openSync } from 'node:fs';
import type { Stats } from 'node:fs';

/** Open a stable regular file read-only; callers own closing the returned descriptor. */
export function openReadOnlyFile(path: string): number {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink())
    throw new Error('Expected a regular file');
  const descriptor = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(descriptor);
    const after = lstatSync(path);
    // O_NOFOLLOW is not enforced on Windows; verify the directory entry before reading bytes.
    if (!sameFile(before, opened) || !sameFile(after, opened))
      throw new Error('File changed while opening');
    return descriptor;
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

/** Reject links, special files and replacements observed around the read-only open. */
function sameFile(entry: Stats, opened: Stats): boolean {
  return (
    entry.isFile() &&
    !entry.isSymbolicLink() &&
    opened.isFile() &&
    entry.dev === opened.dev &&
    entry.ino === opened.ino &&
    entry.birthtimeMs === opened.birthtimeMs
  );
}
