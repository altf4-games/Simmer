import type { Story } from '../stories.ts';

/**
 * A plan with a UI must end with something you can open. Seen live: a cookie clicker passed all ten
 * stories, the game logic and a tested React UI, and still had no index.html and no `npm run dev`,
 * because the planner never wrote that story. Rather than hope it remembers, Simmer adds the story
 * and writes its test itself. The test only reads files: it never starts a server or a build.
 */

export const RUNNABLE_TEST = 'tests/acceptance/open-in-browser.test.ts';

const TEST = `import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Written by Simmer, not the planner: a UI is only finished when you can open it.
const root = process.cwd();
const read = (f: string) => readFileSync(join(root, f), 'utf8');

describe('open it in a browser', () => {
  it('has npm run dev, served by Vite with the React plugin', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts?.dev ?? '').toMatch(/\\bvite\\b/);
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps).toHaveProperty('vite');
    expect(deps).toHaveProperty('@vitejs/plugin-react');
    expect(deps).toHaveProperty('react');
    expect(deps).toHaveProperty('react-dom');
  });

  it('has an index.html at the root that loads the entry module', () => {
    expect(existsSync(join(root, 'index.html'))).toBe(true);
    const html = read('index.html');
    expect(html).toMatch(/<div[^>]*id=["']root["']/);
    expect(html).toMatch(/<script[^>]*type=["']module["'][^>]*src=["']\\/src\\/main\\.(?:tsx|ts|jsx|js)["']/);
  });

  it('mounts the app from the entry module', () => {
    const entry = ['src/main.tsx', 'src/main.ts', 'src/main.jsx', 'src/main.js'].find((f) =>
      existsSync(join(root, f)),
    );
    expect(entry, 'src/main.tsx').toBeDefined();
    const src = read(entry!);
    expect(src).toMatch(/createRoot\\s*\\(/);
    expect(src).toMatch(/getElementById\\(\\s*["']root["']\\s*\\)/);
  });
});
`;

/** Is this plan building something with a browser UI? */
export function hasUi(tests: Map<string, string>): boolean {
  for (const [path, src] of tests)
    if (
      /\.(?:tsx|jsx)$/.test(path) ||
      /from\s+['"](?:react|react-dom|@testing-library\/react)['"]/.test(src)
    )
      return true;
  return false;
}

/** Does some story already make it openable (its tests look at index.html)? */
function hasEntry(tests: Map<string, string>): boolean {
  for (const src of tests.values()) if (/index\.html/.test(src)) return true;
  return false;
}

function nextId(stories: Story[]): string {
  const n = Math.max(0, ...stories.map((s) => Number(/^S(\d+)/.exec(s.id)?.[1] ?? 0)));
  return `S${String(n + 1).padStart(2, '0')}`;
}

/** Append the "open it in a browser" story when the plan has a UI and nothing serves it. */
export function addRunnableStory(stories: Story[], tests: Map<string, string>): Story | null {
  if (!stories.length || !hasUi(tests) || hasEntry(tests) || tests.has(RUNNABLE_TEST)) return null;
  const ui = stories.filter((s) =>
    s.acceptance.some((a) => hasUi(new Map([[a, tests.get(a) ?? '']]))),
  );
  const story: Story = {
    id: nextId(stories),
    title: 'Open it in a browser',
    description:
      'Make the app runnable with `npm run dev`: add vite and @vitejs/plugin-react to devDependencies (react and react-dom too if missing), a "dev": "vite" script, a vite.config.ts with the React plugin, an index.html at the root with <div id="root"></div> and <script type="module" src="/src/main.tsx"></script>, and src/main.tsx that renders the main component with createRoot(document.getElementById("root")!).',
    depends_on: (ui.length ? ui : stories).map((s) => s.id),
    acceptance: [RUNNABLE_TEST],
    size_class: 'XS',
    status: 'pending',
    attempts: [],
    parent: null,
    park_reason: null,
    retry_from: 0,
    touches: ['package.json', 'index.html', 'src/main.tsx', 'vite.config.ts'],
  };
  stories.push(story);
  tests.set(RUNNABLE_TEST, TEST);
  return story;
}
