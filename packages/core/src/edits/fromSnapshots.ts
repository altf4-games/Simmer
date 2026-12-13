/**
 * Turn "files before" and "files after" into edit blocks in the standard format. Used for workers
 * that change files directly (Claude Code in mode B): their result is converted back into a text
 * patch, so it goes through exactly the same parser, path allowlist and content scan as a patch
 * from a plain API call. The working tree itself is never trusted.
 */

const MARKER = /^(<<<<<<< |=======$|>>>>>>> )/m;

export interface SnapshotEdits {
  text: string;
  changed: string[];
  created: string[];
  deleted: string[];
  /** Files that cannot be expressed safely in the text format (e.g. they contain its markers). */
  unrepresentable: string[];
}

export function editsFromSnapshots(
  before: Map<string, string>,
  after: Map<string, string>,
): SnapshotEdits {
  const out: string[] = [];
  const r: SnapshotEdits = { text: '', changed: [], created: [], deleted: [], unrepresentable: [] };
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const path of paths) {
    const a = before.get(path);
    const b = after.get(path);
    if (a === b) continue;
    if ((a !== undefined && MARKER.test(a)) || (b !== undefined && MARKER.test(b))) {
      r.unrepresentable.push(path);
      continue;
    }
    if (b === undefined) {
      out.push(`DELETE FILE: ${path}`);
      r.deleted.push(path);
    } else if (a === undefined || a === '') {
      // An empty file has nothing to SEARCH for, so it is rewritten as delete + create.
      if (a === '') out.push(`DELETE FILE: ${path}`);
      out.push(`NEW FILE: ${path}\n<<<<<<< CONTENT\n${stripFinalNewline(b)}\n>>>>>>> END`);
      (a === undefined ? r.created : r.changed).push(path);
    } else {
      out.push(
        `FILE: ${path}\n<<<<<<< SEARCH\n${stripFinalNewline(a)}\n=======\n${stripFinalNewline(b)}\n>>>>>>> REPLACE`,
      );
      r.changed.push(path);
    }
  }
  r.text = out.join('\n\n') + (out.length ? '\n' : '');
  return r;
}

function stripFinalNewline(s: string): string {
  return s.endsWith('\n') ? s.slice(0, -1) : s;
}
