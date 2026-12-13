# Recipes

A one-line request ("a habit tracker") leaves the planner to guess everything else, and weak
models guess big: a library grows accounts, an API and a UI. A recipe is the brief you would give a
contractor. You write it once, in `RECIPE.md` at the root of your repo, and `simmer plan` reads it
when you give no request.

```sh
simmer recipe                         # write a template
simmer recipe --example               # list the examples
simmer recipe --example habit-api     # start from one
simmer recipe --check                 # see how the planner will read it
simmer plan                           # plan from RECIPE.md
```

## Sections

Only **What to build** is required. Headings are matched loosely, so "Features" works for
"Must have", and "Out of scope" for "Do not build". Anything in `<!-- comments -->` is ignored.

| Section               | What it does                                                                   |
| --------------------- | ------------------------------------------------------------------------------ |
| What to build         | A few sentences: what it does and the one thing it must do well.               |
| Who it is for         | One line. Helps the planner pick sensible defaults.                            |
| Must have             | One bullet per feature. This replaces the generic scope: only these are built. |
| Nice to have          | Deferred; built only after the must-haves pass.                                |
| Do not build          | Things a planner might add that you do not want.                               |
| Stack                 | Replaces the default stack. "CLI only, no dependencies" keeps a project small. |
| Done means            | Concrete examples. Each becomes at least one acceptance test, so be specific.  |
| Constraints           | Rules that are not features: no network in tests, licences, Node version.      |
| Notes for the builder | Short house rules sent with every story (first 1,200 characters).              |

A recipe answers the scoping questions, so `plan` asks none. The rules that always apply still
apply: no brand names or copied assets (brand names anywhere in the recipe are rewritten),
Stripe in test mode only, and refusal of harmful requests.

## Writing a good one

- **Done means is the most useful section.** The tests are written from it, then frozen, and the
  builder works until they pass. "Two check-ins on the same local day count once" is a test;
  "check-ins work well" is not.
- **Say what not to build.** It is the cheapest way to keep a plan small.
- **Keep the builder notes short.** They travel with every story, and long context files make
  weak models worse, not better (see `docs/decisions.md`). Two or three concrete rules, such as
  where pure logic lives, beat a style guide.
- **Size it for the night.** A recipe with more than about 25 must-haves will not finish in one
  build; move some to Nice to have.

## Example

This is `simmer recipe --example wordcount-cli`:

```markdown
# Word count CLI

## What to build

A command-line tool like wc: counts lines, words and characters in files or standard input, and
prints a total when given more than one file.

## Must have

- Count lines, words and characters for each file
- Read standard input when no file is given
- Flags --lines, --words and --chars to print only those counts
- A total row for more than one file
- Exit code 1 and a message on stderr for a missing file, while still counting the others

## Do not build

- A database, an HTTP API or a UI
- Any runtime dependency

## Stack

TypeScript, Node 22, no runtime dependencies, vitest. CLI only.

## Done means

- `wc hello.txt` on "hello world\n" prints "1 2 12 hello.txt"
- `wc --words a.txt b.txt` prints one count per file and a total
- `wc missing.txt` prints an error to stderr and exits 1

## Notes for the builder

Put counting in src/count.ts as a pure function on strings; keep src/cli.ts to argument parsing
and output.
```

The other examples are `habit-api` (an HTTP API with time-zone-aware streaks) and
`reading-list` (a one-page React app with local storage).
