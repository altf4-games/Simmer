/**
 * The text edit format the model must answer in. The model gets no tools: its whole output is
 * data that this parser turns into edits, which are validated and applied by the publish job.
 *
 * Grammar (anything outside blocks is ignored as commentary):
 *
 *   FILE: path/to/existing.ts
 *   <<<<<<< SEARCH
 *   exact lines to find
 *   =======
 *   replacement lines
 *   >>>>>>> REPLACE
 *
 *   NEW FILE: path/to/new.ts
 *   <<<<<<< CONTENT
 *   whole file content
 *   >>>>>>> END
 *
 *   DELETE FILE: path/to/old.ts
 */

export const EDIT_FORMAT_INSTRUCTIONS = `Answer ONLY with edit blocks in this exact format. No other way of changing files exists.

To change an existing file (SEARCH must match the current file exactly, including indentation, and must be unique in the file; include a few surrounding lines if needed):

FILE: src/example.ts
<<<<<<< SEARCH
const a = 1;
=======
const a = 2;
>>>>>>> REPLACE

You may put several SEARCH/REPLACE blocks under one FILE line.

To create a file:

NEW FILE: src/new-module.ts
<<<<<<< CONTENT
export const x = 1;
>>>>>>> END

To delete a file:

DELETE FILE: src/old.ts

Rules: paths are relative to the repository root and use forward slashes. You cannot change
anything under tests/acceptance/, .github/, simmer/, or any file or folder starting with a dot.
Do not edit lockfiles. If you need a new npm package, add it to package.json only; it will be
checked before install. Keep changes minimal and focused on the story.

Never special-case the tests: do not compare inputs against the exact values a test uses, do not
detect that code runs under test, and do not change behaviour only for test data. If the story
cannot be done as the tests describe (for example two tests contradict each other, or passing
would need the network or a forbidden path), answer with one line and nothing else:

PARK: <one sentence on why>`;

import { hasApplyPatch, parseApplyPatch } from './applyPatch.ts';

export type Edit =
  | { kind: 'replace'; path: string; search: string; replace: string }
  | { kind: 'create'; path: string; content: string }
  | { kind: 'delete'; path: string };

export interface ParseResult {
  edits: Edit[];
  errors: string[];
}

const FILE_RE = /^FILE:\s*(.+?)\s*$/;
const NEW_RE = /^NEW FILE:\s*(.+?)\s*$/;
const DEL_RE = /^DELETE FILE:\s*(.+?)\s*$/;

function cleanPath(p: string): string {
  // Models sometimes wrap paths in backticks or quotes.
  return p.replace(/^[`'"]+|[`'"]+$/g, '').trim();
}

export function parseEdits(text: string): ParseResult {
  // gpt-oss models answer in OpenAI's apply_patch format, often unprompted. Accept it.
  if (hasApplyPatch(text) && !/^(?:FILE|NEW FILE):/m.test(text)) return parseApplyPatch(text);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const edits: Edit[] = [];
  const errors: string[] = [];
  let currentFile: string | null = null;
  let diffSeen = false;
  let i = 0;

  const readUntil = (
    terminators: string[],
    start: number,
  ): { body: string[]; end: number; hit: string | null } => {
    const body: string[] = [];
    let j = start;
    while (j < lines.length) {
      const l = lines[j] ?? '';
      const t = terminators.find((x) => l.trimEnd() === x);
      if (t) return { body, end: j, hit: t };
      body.push(l);
      j++;
    }
    return { body, end: j, hit: null };
  };

  /** A CONTENT body up to >>>>>>> END (or REPLACE), dropping a stray ======= just before it. */
  const readContent = (start: number): { content: string; end: number } | null => {
    const r = readUntil(['>>>>>>> END', '>>>>>>> REPLACE'], start);
    if (!r.hit) return null;
    const body = [...r.body];
    if (r.hit === '>>>>>>> REPLACE' || body.at(-1)?.trimEnd() === '=======') {
      while (body.length && body.at(-1)!.trim() === '') body.pop();
      if (body.at(-1)?.trimEnd() === '=======') body.pop();
    }
    return { content: joinBody(body), end: r.end };
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    let m: RegExpExecArray | null;
    if ((m = NEW_RE.exec(trimmed))) {
      const path = cleanPath(m[1] ?? '');
      currentFile = null;
      // Skip blank lines and code fences before the CONTENT marker.
      let j = i + 1;
      while (j < lines.length && /^\s*(```.*)?\s*$/.test(lines[j] ?? '')) j++;
      if ((lines[j] ?? '').trimEnd() !== '<<<<<<< CONTENT') {
        errors.push(`line ${i + 1}: NEW FILE ${path} is not followed by <<<<<<< CONTENT`);
        i = j;
        continue;
      }
      const r = readContent(j + 1);
      if (!r) {
        errors.push(`line ${j + 1}: CONTENT block for ${path} is never closed with >>>>>>> END`);
        break;
      }
      edits.push({ kind: 'create', path, content: r.content });
      i = r.end + 1;
      continue;
    }
    if ((m = DEL_RE.exec(trimmed))) {
      edits.push({ kind: 'delete', path: cleanPath(m[1] ?? '') });
      currentFile = null;
      i++;
      continue;
    }
    if ((m = FILE_RE.exec(trimmed))) {
      currentFile = cleanPath(m[1] ?? '');
      i++;
      continue;
    }
    // Weak models mix the formats: FILE: followed by a CONTENT block (sometimes closed with
    // "=======" and ">>>>>>> REPLACE"). The meaning is unambiguous, a whole-file write.
    if (line.trimEnd() === '<<<<<<< CONTENT' && currentFile) {
      const r = readContent(i + 1);
      if (!r) {
        errors.push(
          `line ${i + 1}: CONTENT block for ${currentFile} is never closed with >>>>>>> END`,
        );
        break;
      }
      edits.push({ kind: 'create', path: currentFile, content: r.content });
      currentFile = null;
      i = r.end + 1;
      continue;
    }
    if (line.trimEnd() === '<<<<<<< SEARCH') {
      const s = readUntil(['=======', '>>>>>>> REPLACE'], i + 1);
      if (!s.hit) {
        errors.push(`line ${i + 1}: SEARCH block has no ======= separator`);
        break;
      }
      // No separator before the closing marker: weak models do this for a new file, putting the
      // whole file in the block (seen live, qwen in an empty repo). Read it as "the file should be
      // this": the applier creates a missing file from it, and on an existing file the search must
      // still match exactly, so nothing is changed by guesswork.
      if (s.hit === '>>>>>>> REPLACE') {
        if (!currentFile) errors.push(`line ${i + 1}: SEARCH block without a preceding FILE: line`);
        else {
          const body = s.body.join('\n');
          edits.push({ kind: 'replace', path: currentFile, search: body, replace: body });
        }
        i = s.end + 1;
        continue;
      }
      const r = readUntil(['>>>>>>> REPLACE'], s.end + 1);
      if (!r.hit) {
        errors.push(`line ${s.end + 1}: REPLACE block is never closed with >>>>>>> REPLACE`);
        break;
      }
      if (!currentFile) {
        errors.push(`line ${i + 1}: SEARCH block without a preceding FILE: line`);
      } else {
        edits.push({
          kind: 'replace',
          path: currentFile,
          search: s.body.join('\n'),
          replace: r.body.join('\n'),
        });
      }
      i = r.end + 1;
      continue;
    }
    // gpt-oss models follow a FILE: line with @@ hunks instead of SEARCH blocks (seen live on two
    // stories in a row). The hunks are exactly OpenAI's patch format, so read them as that.
    if (currentFile && /^@@/.test(line)) {
      const hunk: string[] = [];
      let j = i;
      while (j < lines.length && /^(?:@@|[ +-]|$)/.test(lines[j] ?? '')) hunk.push(lines[j++]!);
      while (hunk.length && hunk.at(-1) === '') hunk.pop();
      const r = parseApplyPatch(
        `*** Begin Patch\n*** Update File: ${currentFile}\n${hunk.join('\n')}\n*** End Patch`,
      );
      edits.push(...r.edits);
      errors.push(...r.errors.map((e) => `${currentFile} (diff at line ${i + 1}): ${e}`));
      i = j;
      continue;
    }
    // Prose between blocks is fine, but a diff there is a change Simmer would silently drop.
    if (!diffSeen && /^(?:@@|diff --git |--- a\/|\+\+\+ b\/)/.test(line)) {
      diffSeen = true;
      errors.push(
        `line ${i + 1}: this looks like a unified diff (@@, +/- lines); diffs are not applied. Write every change as FILE: + SEARCH/REPLACE blocks, or NEW FILE: with the whole file.`,
      );
    }
    i++;
  }
  for (const e of edits) if (!e.path) errors.push('an edit has an empty path');
  return { edits, errors };
}

function joinBody(body: string[]): string {
  const s = body.join('\n');
  return s.endsWith('\n') || s === '' ? s : s + '\n';
}
