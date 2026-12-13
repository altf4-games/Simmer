import { BRAND } from './brand.ts';
import type { ScopeTable } from './guards/scoping.ts';

/**
 * RECIPE.md: the project brief a user writes once, instead of a one-line request. Plain Markdown
 * with a few known headings; every section except "What to build" is optional, and headings are
 * matched loosely ("Must have", "Features" and "In scope" are the same section).
 *
 * The recipe is the user's own text, but it still reaches a model, so it is passed to the planner
 * as data under fixed rules, and the brand/refusal classifier reads all of it.
 */

export interface Recipe {
  title: string | null;
  what: string;
  who: string | null;
  mustHave: string[];
  niceToHave: string[];
  never: string[];
  stack: string | null;
  doneMeans: string[];
  constraints: string[];
  /** House rules for the builder, sent with every story. Kept short on purpose. */
  notes: string | null;
}

export interface RecipeParse {
  recipe: Recipe | null;
  /** Reasons the recipe cannot be used. */
  problems: string[];
  /** Things that work but could be better. */
  warnings: string[];
  /** Headings that matched no known section (ignored). */
  unknown: string[];
}

type Section = Exclude<keyof Recipe, 'title'>;

const SECTIONS: [Section, RegExp][] = [
  ['what', /^(what to (build|make|cook)|what|goal|the idea|idea|overview|summary|description)$/],
  ['who', /^(who( is it| it is)? for|users?|audience|for whom)$/],
  ['mustHave', /^(must[- ]haves?|features|in scope|scope|requirements|core features|v1)$/],
  [
    'niceToHave',
    /^(nice[- ]to[- ]haves?|later|if time|if there is time|stretch( goals)?|deferred|maybe)$/,
  ],
  [
    'never',
    /^(do not build|don'?t build|never( build)?|out of scope|not in scope|non[- ]goals|avoid)$/,
  ],
  ['stack', /^((tech )?stack|tech(nology)?|tools|ingredients)$/],
  [
    'doneMeans',
    /^(done means|definition of done|acceptance( criteria)?|examples?|taste tests?|tests?|how to check)$/,
  ],
  ['constraints', /^(constraints|rules|limits|requirements that are not features)$/],
  ['notes', /^(notes( for the builder)?|house rules|conventions|style( guide)?|builder notes)$/],
];

export const RECIPE_LIMITS = {
  /** Whole file, in characters. */
  maxChars: 16_000,
  /** Builder notes travel with every story; long context files measurably hurt weak models. */
  maxNotesChars: 1_200,
  maxMustHave: 25,
} as const;

function sectionFor(heading: string): Section | null {
  const h = heading
    .toLowerCase()
    .replace(/[*_`:.!?]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [name, re] of SECTIONS) if (re.test(h)) return name;
  return null;
}

/** Bullet or numbered items; a paragraph with no bullets is one item. */
function items(body: string): string[] {
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(para.join(' ').trim());
    para = [];
  };
  for (const raw of body.split('\n')) {
    const line = raw.trimEnd();
    const m = /^\s*(?:[-*+]|\d+[.)])(?:\s+(?:\[[ xX]\]\s+)?(.*))?$/.exec(line);
    if (m) {
      flush();
      if (m[1]?.trim()) out.push(m[1].trim());
    } else if (line.trim() === '') flush();
    else if (/^\s{2,}\S/.test(line) && out.length && !para.length)
      out[out.length - 1] += ` ${line.trim()}`;
    else para.push(line.trim());
  }
  flush();
  return out.filter(Boolean);
}

export function parseRecipe(md: string): RecipeParse {
  const problems: string[] = [];
  const warnings: string[] = [];
  const unknown: string[] = [];
  if (md.length > RECIPE_LIMITS.maxChars) {
    problems.push(
      `the recipe is ${md.length} characters; keep it under ${RECIPE_LIMITS.maxChars}. Move detail into "Done means" examples, not prose.`,
    );
  }
  // Template guidance lives in HTML comments; drop them, and any fenced code stays as text.
  const text = md.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n');
  let title: string | null = null;
  const bodies = new Map<Section, string[]>();
  let current: Section | null = null;
  const preamble: string[] = [];
  for (const line of text.split('\n')) {
    const h1 = /^#\s+(.+?)\s*#*$/.exec(line);
    const h = /^#{2,4}\s+(.+?)\s*#*$/.exec(line);
    if (h1 && title === null) {
      title = h1[1]!.trim();
      continue;
    }
    if (h) {
      current = sectionFor(h[1]!);
      if (!current) unknown.push(h[1]!.trim());
      continue;
    }
    if (current) bodies.set(current, [...(bodies.get(current) ?? []), line]);
    else if (!unknown.length) preamble.push(line);
  }
  const body = (s: Section) => (bodies.get(s) ?? []).join('\n').trim();
  // Prose: single line breaks are soft (Markdown), blank lines separate paragraphs.
  const prose = (x: string) => x.replace(/([^\n])\n(?!\n)/g, '$1 ').replace(/ {2,}/g, ' ');
  let what = body('what');
  // A recipe with no "What to build" heading but prose under the title still says what to build.
  if (!what && preamble.join('\n').trim()) what = preamble.join('\n').trim();
  what = prose(what);
  if (!what) {
    problems.push('say what to build: add a "## What to build" section with a few sentences.');
  } else if (what.length < 20) {
    warnings.push(
      '"What to build" is very short; a few sentences about what it does and for whom plan much better.',
    );
  }
  const mustHave = items(body('mustHave'));
  if (mustHave.length > RECIPE_LIMITS.maxMustHave) {
    warnings.push(
      `${mustHave.length} must-haves is a lot for one build; the plan is capped at about ${RECIPE_LIMITS.maxMustHave} stories. Move some to "Nice to have".`,
    );
  }
  let notes = prose(body('notes')) || null;
  if (notes && notes.length > RECIPE_LIMITS.maxNotesChars) {
    warnings.push(
      `"Notes for the builder" is ${notes.length} characters; only the first ${RECIPE_LIMITS.maxNotesChars} are sent with each story. Short, concrete rules work best.`,
    );
    notes = notes.slice(0, RECIPE_LIMITS.maxNotesChars);
  }
  const doneMeans = items(body('doneMeans'));
  if (what && !doneMeans.length) {
    warnings.push(
      'no "Done means" examples; the planner will invent acceptance tests on its own. Two or three concrete examples help a lot.',
    );
  }
  if (problems.length) return { recipe: null, problems, warnings, unknown };
  return {
    recipe: {
      title,
      what,
      who: prose(body('who')) || null,
      mustHave,
      niceToHave: items(body('niceToHave')),
      never: items(body('never')),
      stack:
        body('stack')
          .replace(/\n+/g, ' ')
          .replace(/^[-*+]\s*/gm, '')
          .trim() || null,
      doneMeans,
      constraints: items(body('constraints')),
      notes,
    },
    problems,
    warnings,
    unknown,
  };
}

/** One paragraph used for classification and in commit messages. */
export function recipeRequest(r: Recipe): string {
  return [r.title, r.what, ...r.mustHave].filter(Boolean).join('. ');
}

/** All of the recipe's text, for the brand/refusal classifier. */
export function recipeText(r: Recipe): string {
  return [
    r.title,
    r.what,
    r.who,
    ...r.mustHave,
    ...r.niceToHave,
    ...r.doneMeans,
    ...r.constraints,
    r.notes,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The recipe's own scope wins over the generic template: what it lists as must-have is in scope,
 * nice-to-have is deferred, do-not-build is never built (plus the rules that always apply).
 * Questions the recipe already answers are dropped.
 */
export function recipeScope(r: Recipe, base: ScopeTable): ScopeTable {
  const always = base.neverBuilt.filter((x) => /payments|brand name/i.test(x));
  // The recipe is the user's considered answer; the plan asks nothing more. Rules that always
  // apply (Stripe test mode, no brands) are enforced by code regardless.
  const questions: string[] = [];
  return {
    inScope: r.mustHave.length ? r.mustHave : base.inScope,
    deferred: r.niceToHave.length
      ? [...r.niceToHave, ...(r.mustHave.length ? [] : base.deferred)]
      : r.mustHave.length
        ? ['Anything not listed under must-have']
        : base.deferred,
    neverBuilt: [...r.never, ...always],
    questions,
  };
}

/** The extra planner context a recipe gives beyond scope: audience, examples, constraints. */
export function recipePlannerNotes(r: Recipe): string {
  return [
    r.who ? `Who it is for: ${r.who}` : '',
    r.doneMeans.length
      ? `Done means (turn each example into at least one acceptance test, in the story it belongs to):\n- ${r.doneMeans.join('\n- ')}`
      : '',
    r.constraints.length ? `Constraints:\n- ${r.constraints.join('\n- ')}` : '',
    r.notes ? `House rules for the code:\n${r.notes}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export const RECIPE_FILE = 'RECIPE.md';

/** The starting template written by `simmer recipe`. Guidance is in comments, which are ignored. */
export function recipeTemplate(title = 'My project'): string {
  return `# ${title}

<!--
  This is your recipe: what ${BRAND.name} should build, written once.
  Only "What to build" is required. Delete any section you do not need.
  Headings are matched loosely ("Features" works for "Must have").
  Text inside these comment markers is ignored.
  Check how it reads with:  ${BRAND.bin} recipe --check
  Then plan from it with:   ${BRAND.bin} plan
-->

## What to build

<!-- A few sentences: what it does, and the one thing it must do well. -->

## Who it is for

<!-- One line. Helps the planner pick sensible defaults. -->

## Must have

<!-- One bullet per feature. Each one usually becomes a story or two. -->
-

## Nice to have

<!-- Built only if the must-haves pass first. -->
-

## Do not build

<!-- Things a planner might add that you do not want: accounts, an admin UI, a mobile app... -->
-

## Stack

<!-- Leave empty for the default (TypeScript, Node 22, vitest). Say "library only" or
     "CLI, no database" to keep it small. -->

## Done means

<!-- Concrete examples. Each becomes an acceptance test, so be specific:
     - POST /habits with {"name": "Read"} returns 201 and the new habit's id
     - \`wc --words file.txt\` prints the word count and exits 0
-->
-

## Constraints

<!-- Rules that are not features: no network in tests, MIT-compatible dependencies only,
     must run on Node 22. -->
-

## Notes for the builder

<!-- Short house rules sent with every story (the first ${RECIPE_LIMITS.maxNotesChars} characters).
     Keep it to a few lines: long notes make weak models worse, not better. -->
`;
}

/** Apply a text transform (the brand rewrite) to every free-text field of a recipe. */
export function mapRecipe(r: Recipe, f: (s: string) => string): Recipe {
  const m = (s: string | null) => (s === null ? null : f(s));
  return {
    title: m(r.title),
    what: f(r.what),
    who: m(r.who),
    mustHave: r.mustHave.map(f),
    niceToHave: r.niceToHave.map(f),
    never: r.never.map(f),
    stack: m(r.stack),
    doneMeans: r.doneMeans.map(f),
    constraints: r.constraints.map(f),
    notes: m(r.notes),
  };
}
