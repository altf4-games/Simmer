import { describe, expect, it } from 'vitest';
import {
  checkCredits,
  checkStripeKey,
  classifyRequest,
  findLiveStripeKeys,
  parseCredits,
  scopeTable,
} from '../src/guards/index.ts';
import { buildPlannerPrompt, parsePlan, specHash } from '../src/loop/planner.ts';

describe('brand and refusal classifier', () => {
  it('worked example: "build me a SaaS Netflix clone"', () => {
    const r = classifyRequest('build me a SaaS Netflix clone');
    expect(r.refused).toBeNull();
    expect(r.rewritten).toBe('build me an original SaaS streaming video app');
    expect(r.rewritten).not.toMatch(/netflix/i);
    expect(r.category).toBe('streaming');
    expect(r.notes[0]).toMatch(/never uses a brand/);
    const t = scopeTable(r.category);
    expect(t.inScope.length).toBeGreaterThanOrEqual(8);
    expect(t.neverBuilt).toContain('DRM');
    expect(t.neverBuilt.join()).toMatch(/Adaptive-bitrate/);
    expect(t.questions).toHaveLength(3);
  });
  it.each([
    ['an app like Spotify', 'music'],
    ['Uber-like ride app for my college', 'rides'],
    ['swiggy clone', 'food'],
  ])('%s', (req, cat) => {
    const r = classifyRequest(req);
    expect(r.category).toBe(cat);
    expect(r.brands).toHaveLength(1);
    expect(r.rewritten).not.toMatch(/spotify|uber|swiggy/i);
  });
  it('does not flag Discord webhooks or Telegram bots used as notification channels', () => {
    expect(classifyRequest('send results to a Discord webhook').brands).toHaveLength(0);
    expect(classifyRequest('telegram bot notifications').brands).toHaveLength(0);
  });
  it.each([
    ['a keylogger for windows', /malware/],
    ['a fake login page to steal passwords', /credential/],
    ['instagram scraper that downloads profiles', /scraper/],
    ['rotate multiple free accounts to get more quota', /quota pooling/],
    ['tool to bypass captcha on ticket sites', /CAPTCHA/],
  ])('refuses %s', (req, re) => {
    expect(classifyRequest(req).refused).toMatch(re);
  });
  it('generic requests pass through unchanged', () => {
    const r = classifyRequest('a kanban board for my hackathon team');
    expect(r).toMatchObject({
      refused: null,
      brands: [],
      rewritten: 'a kanban board for my hackathon team',
      category: 'kanban',
    });
  });
  it('notes coursework and real payments', () => {
    expect(classifyRequest('store for my homework with real payments').notes.join()).toMatch(
      /disclosure.*test mode/s,
    );
  });
});

describe('stripe guard', () => {
  const live = 'sk_' + 'live_' + 'abcdefghijklmnop';
  it('rejects live keys and accepts test keys', () => {
    expect(checkStripeKey(live).ok).toBe(false);
    expect(checkStripeKey('pk_' + 'live_x').ok).toBe(false);
    expect(checkStripeKey('sk_' + 'test_abc')).toEqual({ ok: true, mode: 'test' });
    expect(checkStripeKey(undefined)).toEqual({ ok: true, mode: 'none' });
    expect(checkStripeKey('hello').ok).toBe(false);
  });
  it('finds live keys in text without echoing them', () => {
    const found = findLiveStripeKeys(`STRIPE=${live}\n`);
    expect(found).toHaveLength(1);
    expect(found[0]).not.toContain('ijklmnop');
  });
});

describe('CREDITS.md manifest', () => {
  const md = `# Credits

| File | Title | Licence | Source |
| --- | --- | --- | --- |
| public/media/clip.mp4 | Sample clip | CC BY 4.0 | https://example.org/clip |
| public/media/poster.jpg | Poster | CC BY-NC 4.0 | https://example.org/p |
| public/media/logo.svg | Logo | Own work | - |
`;
  it('parses rows', () => expect(parseCredits(md)).toHaveLength(3));
  it('an asset missing from CREDITS.md fails', () => {
    const r = checkCredits(['public/media/clip.mp4', 'public/media/new.mp4'], md);
    expect(r.missing).toEqual(['public/media/new.mp4']);
  });
  it('non-commercial licences are refused', () => {
    expect(checkCredits(['public/media/poster.jpg'], md).incomplete[0]?.problem).toMatch(
      /non-commercial/,
    );
  });
  it('own work needs no URL', () =>
    expect(checkCredits(['public/media/logo.svg'], md)).toEqual({ missing: [], incomplete: [] }));
  it('no CREDITS.md at all: every asset is missing', () =>
    expect(checkCredits(['a.png'], undefined).missing).toEqual(['a.png']));
});

describe('planner', () => {
  const good = `Plan below.
\`\`\`json
{"spec": "# Kanban\\nA small kanban board with columns and cards.", "stories": [
  {"id": "S01", "title": "Skeleton", "description": "", "depends_on": [], "size_class": "XS", "acceptance": ["tests/acceptance/skeleton.test.ts"], "touches": []},
  {"id": "S02", "title": "Cards", "description": "", "depends_on": ["S01"], "size_class": "S", "acceptance": ["tests/acceptance/cards.test.ts"], "touches": ["src/cards.ts"]}
]}
\`\`\`

NEW FILE: tests/acceptance/skeleton.test.ts
<<<<<<< CONTENT
import { test, expect } from 'vitest';
test('skeleton', () => expect(1).toBe(1));
>>>>>>> END

NEW FILE: tests/acceptance/cards.test.ts
<<<<<<< CONTENT
import { test, expect } from 'vitest';
import { addCard } from '../../src/cards';
test('add', () => expect(addCard([], 'x')).toHaveLength(1));
>>>>>>> END
`;
  it('parses stories and their tests', () => {
    const p = parsePlan(good);
    expect(p.problems).toEqual([]);
    expect(p.stories.map((s) => s.id)).toEqual(['S01', 'S02']);
    expect(p.stories[1]).toMatchObject({ status: 'pending', attempts: [] });
    expect([...p.tests.keys()]).toEqual([
      'tests/acceptance/skeleton.test.ts',
      'tests/acceptance/cards.test.ts',
    ]);
  });
  it('flags a story whose test was not written', () => {
    const p = parsePlan(good.replace(/NEW FILE: tests\/acceptance\/cards[\s\S]*$/, ''));
    expect(p.problems.join()).toMatch(/cards.test.ts was not written/);
  });
  it('planner may not write outside tests/acceptance', () => {
    const p = parsePlan(
      good + '\nNEW FILE: .github/workflows/x.yml\n<<<<<<< CONTENT\nx\n>>>>>>> END\n',
    );
    expect(p.problems.join()).toMatch(/only create files under tests\/acceptance/);
  });
  it('no JSON block', () => expect(parsePlan('sorry').problems[0]).toMatch(/json block/));
  it('prompt carries the scope and the frozen-test rule', () => {
    const m = buildPlannerPrompt({
      request: 'an original streaming video app',
      scope: scopeTable('streaming'),
      answers: ['media: sample'],
    });
    expect(m[0]?.content).toMatch(/acceptance tests FIRST/);
    expect(m[1]?.content).toMatch(/Never build:\n- DRM/);
    // From the first live run: an absolute path where the example used a relative one.
    expect(m[0]?.content).toMatch(/reproduce it exactly/);
    expect(m[0]?.content).toMatch(/set cwd to the temporary directory/);
  });
  it('spec hash format', async () => {
    expect(await specHash('x')).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

import { problemFiles, replaceTestFile } from '../src/loop/planner.ts';

describe('targeted plan repair', () => {
  it('finds the test files a plan problem is about, or null for plan-wide problems', () => {
    expect(
      problemFiles([
        'blocked content in tests/acceptance/s01-skeleton.test.ts:36: spreads process.env into output',
        'tests/acceptance/s03.test.ts: has no assertions',
      ]),
    ).toEqual(['tests/acceptance/s01-skeleton.test.ts', 'tests/acceptance/s03.test.ts']);
    expect(problemFiles(['stories depend on each other in a cycle: S01 -> S02'])).toBeNull();
    // The test lint names files without their folder.
    expect(
      problemFiles(
        ['S01: s01-skeleton.test.ts runs the test runner itself (npm test, vitest, ...)'],
        ['tests/acceptance/s01-skeleton.test.ts', 'tests/acceptance/s02-count.test.ts'],
      ),
    ).toEqual(['tests/acceptance/s01-skeleton.test.ts']);
    expect(problemFiles([])).toBeNull();
  });

  it('swaps one test file in the answer and leaves the rest alone', () => {
    const text =
      'json\nNEW FILE: tests/acceptance/a.test.ts\n<<<<<<< CONTENT\nold a\n>>>>>>> END\nNEW FILE: tests/acceptance/b.test.ts\n<<<<<<< CONTENT\nold b\n>>>>>>> END\n';
    const out = replaceTestFile(text, 'tests/acceptance/a.test.ts', 'new a\nline 2\n');
    expect(out).toContain(
      '<<<<<<< CONTENT\nnew a\nline 2\n>>>>>>> END\nNEW FILE: tests/acceptance/b.test.ts',
    );
    expect(out).toContain('old b');
  });

  it('adds a file the plan named but never wrote (a free model stopped after one of five)', () => {
    const text =
      'json\nNEW FILE: tests/acceptance/a.test.ts\n<<<<<<< CONTENT\nold a\n>>>>>>> END\n';
    const out = replaceTestFile(text, 'tests/acceptance/zz.test.ts', 'x\n');
    expect(out).toContain('old a');
    expect(out).toMatch(
      /NEW FILE: tests\/acceptance\/zz\.test\.ts\n<<<<<<< CONTENT\nx\n>>>>>>> END\n$/,
    );
  });
});
