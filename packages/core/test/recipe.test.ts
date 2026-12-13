import { describe, expect, it } from 'vitest';
import { buildImplementerPrompt } from '../src/loop/prompt.ts';
import { buildPlannerPrompt } from '../src/loop/planner.ts';
import { classifyRequest, scopeTable } from '../src/guards/scoping.ts';
import {
  parseRecipe,
  RECIPE_LIMITS,
  recipePlannerNotes,
  recipeRequest,
  recipeScope,
  recipeTemplate,
  recipeText,
  mapRecipe,
} from '../src/recipe.ts';
import { story } from './fixtures.ts';

const HABITS = `# Habit tracker

## What to build
A small HTTP API for tracking daily habits, with streaks computed in the user's time zone.

## Who it is for
Me, from a phone shortcut.

## Features
- Create, list and delete habits
- Check in a habit for today
- [ ] Streaks that survive time zones
  and daylight-saving changes

## Later
- Weekly summary as Markdown

## Out of scope
- Accounts
- A web UI

## Tech stack
TypeScript, Hono, SQLite in memory for tests.

## Done means
1. POST /habits with {"name":"Read"} returns 201 and an id
2. Two check-ins on the same local day count once

## Rules
- No network in tests

## Notes for the builder
Use zod for request validation. Keep handlers under 40 lines.

## Random thoughts
whatever
`;

describe('RECIPE.md', () => {
  it('reads every section, with loose heading names', () => {
    const r = parseRecipe(HABITS);
    expect(r.problems).toEqual([]);
    const x = r.recipe!;
    expect(x.title).toBe('Habit tracker');
    expect(x.what).toMatch(/^A small HTTP API/);
    expect(
      parseRecipe('# T\n## What to build\nline one\nline two\n\nnext para\n').recipe!.what,
    ).toBe('line one line two\n\nnext para');
    expect(x.who).toBe('Me, from a phone shortcut.');
    expect(x.mustHave).toEqual([
      'Create, list and delete habits',
      'Check in a habit for today',
      'Streaks that survive time zones and daylight-saving changes',
    ]);
    expect(x.niceToHave).toEqual(['Weekly summary as Markdown']);
    expect(x.never).toEqual(['Accounts', 'A web UI']);
    expect(x.stack).toBe('TypeScript, Hono, SQLite in memory for tests.');
    expect(x.doneMeans).toHaveLength(2);
    expect(x.constraints).toEqual(['No network in tests']);
    expect(x.notes).toMatch(/zod/);
    expect(r.unknown).toEqual(['Random thoughts']);
  });

  it('needs only "What to build"; prose under the title counts', () => {
    expect(
      parseRecipe('# Tiny\n\nA word counter CLI that prints counts per file.\n').recipe?.what,
    ).toMatch(/word counter/);
    const bad = parseRecipe('# Empty\n\n## Stack\nNode\n');
    expect(bad.recipe).toBeNull();
    expect(bad.problems[0]).toMatch(/What to build/);
  });

  it('the untouched template is rejected (comments are ignored), and says why', () => {
    const r = parseRecipe(recipeTemplate());
    expect(r.recipe).toBeNull();
    expect(r.problems.join()).toMatch(/What to build/);
  });

  it('a filled-in template parses with no stray "-" items', () => {
    const t = recipeTemplate('Counter').replace(
      '## What to build\n',
      '## What to build\nA CLI that counts words in files and prints totals.\n',
    );
    const r = parseRecipe(t);
    expect(r.recipe?.mustHave).toEqual([]);
    expect(r.recipe?.never).toEqual([]);
    expect(r.warnings.join()).toMatch(/Done means/);
  });

  it('caps the builder notes and the file size', () => {
    const long = `# X\n## What to build\nA thing that does one job well.\n## Notes\n${'n'.repeat(5000)}\n`;
    const r = parseRecipe(long);
    expect(r.recipe!.notes!.length).toBe(RECIPE_LIMITS.maxNotesChars);
    expect(r.warnings.join()).toMatch(/only the first/);
    expect(parseRecipe('x'.repeat(RECIPE_LIMITS.maxChars + 1)).problems[0]).toMatch(/characters/);
  });

  it("the recipe's scope replaces the generic one and keeps the rules that always apply", () => {
    const x = parseRecipe(HABITS).recipe!;
    const s = recipeScope(x, scopeTable(classifyRequest(recipeRequest(x)).category));
    expect(s.inScope).toEqual(x.mustHave);
    expect(s.deferred).toEqual(['Weekly summary as Markdown']);
    expect(s.neverBuilt).toContain('Accounts');
    expect(s.neverBuilt.join()).toMatch(/Stripe runs in test mode/);
    expect(s.questions).toEqual([]);
  });

  it('the brand guard reads the whole recipe, not just the title', () => {
    const x = parseRecipe(
      '# My app\n## What to build\nA video site.\n## Features\n- Looks exactly like Netflix\n',
    ).recipe!;
    const c = classifyRequest(recipeText(x));
    expect(c.brands.length).toBeGreaterThan(0);
    const clean = mapRecipe(x, (s) => classifyRequest(s).rewritten);
    expect(recipeText(clean)).not.toMatch(/netflix/i);
  });

  it('planner gets the examples and constraints; implementer gets the house rules first', () => {
    const x = parseRecipe(HABITS).recipe!;
    const msgs = buildPlannerPrompt({
      request: recipeRequest(x),
      scope: recipeScope(x, scopeTable('generic')),
      answers: [],
      stack: x.stack!,
      recipeNotes: recipePlannerNotes(x),
    });
    expect(msgs[1]!.content).toMatch(/Done means[\s\S]*Two check-ins/);
    expect(msgs[1]!.content).toMatch(/No network in tests/);
    const p = buildImplementerPrompt({
      story: story('S01'),
      acceptance: [],
      fileList: [],
      files: [],
      lessons: '',
      failure: null,
      maxPromptTokens: 4000,
      guide: x.notes,
    });
    const user = p.messages[1]!.content;
    expect(user.indexOf('house rules')).toBeGreaterThan(-1);
    expect(user.indexOf('house rules')).toBeLessThan(user.indexOf('Story S01'));
  });
});
