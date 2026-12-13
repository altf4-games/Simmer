import { describe, expect, it } from 'vitest';
import { parseEdits } from '../src/edits/format.ts';
import { validatePatch } from '../src/edits/validate.ts';
import { recoverToolPatch } from '../src/providers/openaiCompat.ts';

// The shape gpt-oss produced live on Groq (2026-12-13) when it called its built-in apply_patch tool.
const PATCH = `*** Begin Patch
*** Update File: src/cli.js
@@
-export async function run(args) {
-  // Placeholder
-  return { stdout: '', stderr: '', exitCode: 0 };
+export async function run(args) {
+  const out = args.join(' ');
+  return { stdout: out, stderr: '', exitCode: 0 };
 }
*** Add File: src/count.js
+export const words = (s) => s.split(/\\s+/).filter(Boolean).length;
*** Delete File: src/old.js
*** End Patch`;

const BEFORE: Record<string, string> = {
  'src/cli.js':
    "export async function run(args) {\n  // Placeholder\n  return { stdout: '', stderr: '', exitCode: 0 };\n}\n",
  'src/old.js': 'x\n',
};

describe('apply_patch (V4A) answers', () => {
  it('turn into the same edits as the native format', () => {
    const r = parseEdits(PATCH);
    expect(r.errors).toEqual([]);
    expect(r.edits.map((e) => [e.kind, e.path])).toEqual([
      ['replace', 'src/cli.js'],
      ['create', 'src/count.js'],
      ['delete', 'src/old.js'],
    ]);
    const v = validatePatch(PATCH, (p) => BEFORE[p]);
    expect(v.verdict).toBe('ok');
    expect(v.changes.get('src/cli.js')).toContain("const out = args.join(' ');");
    expect(v.changes.get('src/cli.js')).toMatch(/\n}\n$/);
    expect(v.changes.get('src/count.js')).toBe(
      'export const words = (s) => s.split(/\\s+/).filter(Boolean).length;\n',
    );
    expect(v.changes.get('src/old.js')).toBeNull();
  });

  it('several hunks in one file, separated by @@', () => {
    const p =
      '*** Begin Patch\n*** Update File: a.ts\n@@ first\n-const a = 1;\n+const a = 2;\n@@ second\n-const b = 1;\n+const b = 3;\n*** End Patch';
    const v = validatePatch(p, () => 'const a = 1;\nconst x = 0;\nconst b = 1;\n');
    expect(v.changes.get('a.ts')).toBe('const a = 2;\nconst x = 0;\nconst b = 3;\n');
  });

  it('is held to the same path rules', () => {
    const p = '*** Begin Patch\n*** Add File: .github/workflows/x.yml\n+on: push\n*** End Patch';
    expect(validatePatch(p, () => undefined).verdict).toBe('blocked');
  });

  it('an unterminated patch is malformed, not silently truncated', () => {
    expect(parseEdits('*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n').errors[0]).toMatch(
      /End Patch/,
    );
  });
});

describe('recovering a patch the model sent as a tool call', () => {
  it("from Groq's 400 tool_use_failed", () => {
    const body = JSON.stringify({
      error: {
        message: 'Tool choice is none, but model called a tool',
        code: 'tool_use_failed',
        failed_generation: JSON.stringify({
          name: 'repo_browser.apply_patch',
          arguments: { patch: PATCH },
        }),
      },
    });
    expect(recoverToolPatch(body)).toBe(PATCH);
  });

  it('from tool_calls in a normal response', () => {
    const body = JSON.stringify({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { function: { name: 'apply_patch', arguments: JSON.stringify({ input: PATCH }) } },
            ],
          },
        },
      ],
    });
    expect(recoverToolPatch(body)).toBe(PATCH);
  });

  it('ignores other errors and other tools', () => {
    expect(recoverToolPatch('{"error":{"code":"rate_limit_exceeded"}}')).toBeNull();
    expect(
      recoverToolPatch(
        JSON.stringify({
          error: {
            code: 'tool_use_failed',
            failed_generation: '{"name":"browser.search","arguments":{"q":"x"}}',
          },
        }),
      ),
    ).toBeNull();
    expect(recoverToolPatch('not json')).toBeNull();
  });
});
