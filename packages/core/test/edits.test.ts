import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  checkPath,
  parseEdits,
  replaceOnce,
  validatePatch,
} from '../src/edits/index.ts';

const files: Record<string, string> = {
  'src/a.ts': 'export function add(a: number, b: number) {\n  return a - b;\n}\n',
  'package.json': JSON.stringify({ name: 'x', dependencies: { zod: '^4.0.0' } }, null, 2) + '\n',
};
const read = (p: string) => files[p];

describe('the dependency gate sees every way to add a package', () => {
  const create = (path: string, json: object) =>
    validatePatch(
      `NEW FILE: ${path}\n<<<<<<< CONTENT\n${JSON.stringify(json)}\n>>>>>>> END\n`,
      read,
    );
  it('a nested package.json', () => {
    const v = create('packages/a/package.json', { dependencies: { 'left-padd': '^1.0.0' } });
    expect(v.addedDependencies.map((d) => d.name)).toEqual(['left-padd']);
  });
  it.each(['overrides', 'resolutions', 'workspaces'])('%s are refused', (field) => {
    const v = create('packages/a/package.json', { [field]: { zod: 'npm:evil@1.0.0' } });
    expect(v.verdict).toBe('blocked');
    expect(v.problems.join()).toContain(field);
  });
});

describe('parseEdits', () => {
  it('parses replace, create and delete with commentary around them', () => {
    const r = parseEdits(`Here is the fix.

FILE: src/a.ts
<<<<<<< SEARCH
  return a - b;
=======
  return a + b;
>>>>>>> REPLACE

NEW FILE: \`src/b.ts\`
\`\`\`ts
<<<<<<< CONTENT
export const b = 1;
>>>>>>> END
\`\`\`

DELETE FILE: src/old.ts
Done!`);
    expect(r.errors).toEqual([]);
    expect(r.edits).toEqual([
      { kind: 'replace', path: 'src/a.ts', search: '  return a - b;', replace: '  return a + b;' },
      { kind: 'create', path: 'src/b.ts', content: 'export const b = 1;\n' },
      { kind: 'delete', path: 'src/old.ts' },
    ]);
  });
  it('reports SEARCH without FILE and unterminated blocks', () => {
    expect(parseEdits('<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE').errors[0]).toMatch(
      /without a preceding FILE/,
    );
    expect(parseEdits('FILE: a\n<<<<<<< SEARCH\na\n=======\nb').errors[0]).toMatch(/never closed/);
    expect(parseEdits('NEW FILE: a\nhello').errors[0]).toMatch(/CONTENT/);
  });
  it('handles CRLF', () => {
    expect(parseEdits('DELETE FILE: x.ts\r\n').edits).toEqual([{ kind: 'delete', path: 'x.ts' }]);
  });
});

describe('replaceOnce', () => {
  it('exact, ambiguous, missing', () => {
    expect(replaceOnce('a\nb\n', 'b', 'c')).toEqual({ text: 'a\nc\n' });
    expect(replaceOnce('b\nb\n', 'b', 'c')).toMatchObject({
      error: expect.stringMatching(/2 places/),
    });
    expect(replaceOnce('a\n', 'z', 'c')).toMatchObject({
      error: expect.stringMatching(/not found/),
    });
  });
  it('tolerates indentation drift and re-indents the replacement', () => {
    const text = 'function f() {\n    if (x) {\n        go();\n    }\n}\n';
    const r = replaceOnce(text, 'if (x) {\n    go();\n}', 'if (x) {\n    stop();\n}');
    expect(r).toEqual({ text: 'function f() {\n    if (x) {\n        stop();\n    }\n}\n' });
  });
  it('replacement containing $& is literal', () => {
    expect(replaceOnce('a', 'a', '$&$&')).toEqual({ text: '$&$&' });
  });
});

describe('checkPath', () => {
  it.each([
    ['src/app.ts', true],
    ['tests/unit/a.test.ts', true],
    ['public/img/logo@2x.png', true],
    ['.github/workflows/x.yml', false],
    ['src/.env', false],
    ['.git/config', false],
    ['../x', false],
    ['src/../../x', false],
    ['/etc/passwd', false],
    ['C:/x', false],
    ['tests/acceptance/a.test.ts', false],
    ['Tests/Acceptance/a.test.ts', false],
    ['simmer/config.yml', false],
    ['pnpm-lock.yaml', false],
    ['app/package-lock.json', false],
    ['node_modules/x/index.js', false],
    ['src//a.ts', false],
    ['src/a\u0000.ts', false],
    ['\u2024github/x', false],
  ])('%s -> %s', (p, ok) => {
    expect(checkPath(p).ok).toBe(ok);
  });
});

describe('applyEdits', () => {
  it('applies in order against the in-memory view', () => {
    const r = applyEdits(
      [
        { kind: 'create', path: 'src/n.ts', content: 'one\n' },
        { kind: 'replace', path: 'src/n.ts', search: 'one', replace: 'two' },
      ],
      read,
    );
    expect(r.errors).toEqual([]);
    expect(r.changes.get('src/n.ts')).toBe('two\n');
  });
  it('replace on a missing file with empty SEARCH creates it', () => {
    const r = applyEdits([{ kind: 'replace', path: 'src/z.ts', search: '', replace: 'z' }], read);
    expect(r.changes.get('src/z.ts')).toBe('z\n');
  });
  it('delete of a missing file is an error', () => {
    expect(applyEdits([{ kind: 'delete', path: 'nope.ts' }], read).errors).toHaveLength(1);
  });
});

describe('validatePatch', () => {
  it('ok patch', () => {
    const v = validatePatch(
      'FILE: src/a.ts\n<<<<<<< SEARCH\n  return a - b;\n=======\n  return a + b;\n>>>>>>> REPLACE',
      read,
    );
    expect(v.verdict).toBe('ok');
    expect(v.changes.get('src/a.ts')).toContain('a + b');
  });
  it('no edit blocks is malformed', () => {
    expect(validatePatch('I could not do it.', read).verdict).toBe('malformed');
  });
  it('detects added dependencies', () => {
    const v = validatePatch(
      'FILE: package.json\n<<<<<<< SEARCH\n    "zod": "^4.0.0"\n=======\n    "zod": "^4.0.0",\n    "hono": "^4.6.0"\n>>>>>>> REPLACE',
      read,
    );
    expect(v.verdict).toBe('ok');
    expect(v.addedDependencies).toEqual([{ name: 'hono', range: '^4.6.0', field: 'dependencies' }]);
  });
  it('invalid package.json after edit is malformed', () => {
    const v = validatePatch(
      'FILE: package.json\n<<<<<<< SEARCH\n  "name": "x",\n=======\n  "name": "x"\n>>>>>>> REPLACE',
      read,
    );
    expect(v.verdict).toBe('malformed');
  });
});

describe('lenient parsing of common weak-model mixups (seen live on qwen3.8-27b)', () => {
  it('FILE: + CONTENT ... ======= >>>>>>> REPLACE is a whole-file write', () => {
    const t =
      'FILE: package.json\n<<<<<<< CONTENT\n{"name":"wc"}\n=======\n>>>>>>> REPLACE\n\nFILE: src/cli.ts\n<<<<<<< CONTENT\nexport const run = () => 0;\n=======\n>>>>>>> REPLACE\n';
    const r = parseEdits(t);
    expect(r.errors).toEqual([]);
    expect(r.edits).toEqual([
      { kind: 'create', path: 'package.json', content: '{"name":"wc"}\n' },
      { kind: 'create', path: 'src/cli.ts', content: 'export const run = () => 0;\n' },
    ]);
  });

  it('NEW FILE closed with >>>>>>> REPLACE instead of END still works', () => {
    expect(parseEdits('NEW FILE: a.ts\n<<<<<<< CONTENT\nx\n>>>>>>> REPLACE\n').edits).toEqual([
      { kind: 'create', path: 'a.ts', content: 'x\n' },
    ]);
  });

  it('a ======= inside the content is kept unless it is the last line', () => {
    const r = parseEdits(
      'NEW FILE: notes.md\n<<<<<<< CONTENT\ntitle\n=======\nbody\n>>>>>>> END\n',
    );
    expect(r.edits[0]).toMatchObject({ content: 'title\n=======\nbody\n' });
  });
});

describe('the answer that sank S03 of a cookie clicker (a no-op block, then a unified diff)', () => {
  const answer = `FILE: src/App.tsx
<<<<<<< SEARCH
import React, { useState } from 'react';
=======
import React, { useState } from 'react';
>>>>>>> REPLACE
@@
 function App() {
-  const [count, setCount] = useState(0);
+  const [count, setCount] = useState(0);
+  const [multiplier, setMultiplier] = useState(1);
`;
  const app = "import React, { useState } from 'react';\nexport default function App() {}\n";

  it('reads the diff after the FILE: line as an edit of that file', () => {
    const r = parseEdits(answer);
    expect(r.errors).toEqual([]);
    const src =
      "import React, { useState } from 'react';\n function App() {\n  const [count, setCount] = useState(0);\n}\n";
    const a = applyEdits(r.edits, (p) => (p === 'src/App.tsx' ? src : undefined));
    expect(a.errors).toEqual([]);
    expect(a.changes.get('src/App.tsx')).toContain(
      'const [multiplier, setMultiplier] = useState(1);',
    );
  });

  it('a diff with no FILE: before it is reported, not silently dropped', () => {
    expect(parseEdits('Here is the change:\n@@\n-a\n+b\n').errors.join('\n')).toMatch(
      /unified diff/,
    );
  });

  it('a block that changes nothing is an error, so the model hears why', () => {
    const r = parseEdits(answer.split('@@')[0]!);
    expect(r.errors).toEqual([]);
    const a = applyEdits(r.edits, (p) => (p === 'src/App.tsx' ? app : undefined));
    expect(a.errors.join('\n')).toMatch(/change nothing/);
  });

  it('a missing file from a search-equals-replace block is still created', () => {
    const r = parseEdits(
      'FILE: src/new.ts\n<<<<<<< SEARCH\nexport const a = 1;\n>>>>>>> REPLACE\n',
    );
    const a = applyEdits(r.edits, () => undefined);
    expect(a.errors).toEqual([]);
    expect(a.changes.get('src/new.ts')).toBe('export const a = 1;\n');
  });
});
