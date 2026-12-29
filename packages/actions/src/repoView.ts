import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSecretFile, rankFiles, type RepoFile, type Story } from '@simmer/core';
import { listFiles } from './git.ts';

const MAX_FILE_BYTES = 200_000;

/** Text files of the working tree, ranked for the prompt. Binary and huge files are skipped. */
export function repoFiles(workDir: string, story: Story): { list: string[]; files: RepoFile[] } {
  const list = listFiles(workDir).filter((p) => !p.startsWith('node_modules/'));
  const ranks = rankFiles(list, story);
  const files: RepoFile[] = [];
  for (const p of list) {
    if (p.startsWith('tests/acceptance/')) continue; // sent separately, read-only
    if (isSecretFile(p)) continue; // credentials never leave the machine
    const score = ranks.get(p) ?? 0;
    if (score < -100) continue;
    try {
      // lstat: a link could point at a file outside the repository.
      const st = lstatSync(join(workDir, p));
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      const buf = readFileSync(join(workDir, p));
      if (buf.includes(0)) continue;
      files.push({ path: p, content: buf.toString('utf8'), priority: score });
    } catch {
      continue;
    }
  }
  return { list, files };
}

export function readRepoFile(workDir: string): (p: string) => string | undefined {
  return (p: string) => {
    try {
      return readFileSync(join(workDir, p), 'utf8');
    } catch {
      return undefined;
    }
  };
}
