import type { Edit, ParseResult } from './format.ts';

/**
 * OpenAI's apply_patch ("V4A") format, which gpt-oss models are trained to emit:
 *
 *   *** Begin Patch
 *   *** Update File: src/a.ts      hunks of " " context, "-" removed, "+" added lines, split by @@
 *   *** Add File: src/b.ts         every line starts with "+"
 *   *** Delete File: src/c.ts
 *   *** End Patch
 *
 * Each hunk becomes a SEARCH/REPLACE edit (context plus removed lines -> context plus added
 * lines), so applying, path rules and content scanning are exactly those of the native format.
 */
export const hasApplyPatch = (text: string): boolean => /^\s*\*\*\* Begin Patch\s*$/m.test(text);

export function parseApplyPatch(text: string): ParseResult {
  const edits: Edit[] = [];
  const errors: string[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const begin = lines.findIndex((l) => l.trim() === '*** Begin Patch');
  const end = lines.findIndex((l, i) => i > begin && l.trim() === '*** End Patch');
  if (begin < 0) return { edits, errors: ['no *** Begin Patch line'] };
  if (end < 0)
    return { edits, errors: ['the patch has no *** End Patch line (was the answer cut off?)'] };

  let file: { kind: 'update' | 'add'; path: string } | null = null;
  let add: string[] = [];
  let search: string[] = [];
  let replace: string[] = [];
  const flushHunk = () => {
    if (file?.kind === 'update' && (search.length || replace.length)) {
      edits.push({
        kind: 'replace',
        path: file.path,
        search: search.join('\n'),
        replace: replace.join('\n'),
      });
    }
    search = [];
    replace = [];
  };
  const flushFile = () => {
    flushHunk();
    if (file?.kind === 'add')
      edits.push({
        kind: 'create',
        path: file.path,
        content: add.length ? `${add.join('\n')}\n` : '',
      });
    file = null;
    add = [];
  };
  for (let i = begin + 1; i < end; i++) {
    const l = lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^\*\*\* (Update|Add|Delete) File:\s*(.+?)\s*$/.exec(l))) {
      flushFile();
      const path = m[2]!.replace(/^[`'"]+|[`'"]+$/g, '');
      if (m[1] === 'Delete') edits.push({ kind: 'delete', path });
      else file = { kind: m[1] === 'Add' ? 'add' : 'update', path };
      continue;
    }
    if (/^\*\*\* Move to:/.test(l)) {
      errors.push(
        `line ${i + 1}: renames (*** Move to) are not supported; delete and add the file instead`,
      );
      continue;
    }
    if (/^\*\*\* End of File\s*$/.test(l)) continue;
    if (!file) {
      if (l.trim()) errors.push(`line ${i + 1}: text outside a file section: ${l.slice(0, 60)}`);
      continue;
    }
    if (file.kind === 'add') {
      add.push(l.startsWith('+') ? l.slice(1) : l);
      continue;
    }
    if (l.startsWith('@@')) {
      flushHunk();
      continue;
    }
    const tag = l[0];
    const body = l.slice(1);
    if (tag === '-') search.push(body);
    else if (tag === '+') replace.push(body);
    else if (tag === ' ' || l === '') {
      search.push(body);
      replace.push(body);
    } else errors.push(`line ${i + 1}: a hunk line must start with " ", "-" or "+"`);
  }
  flushFile();
  if (!edits.length && !errors.length) errors.push('the patch changes nothing');
  return { edits, errors };
}
