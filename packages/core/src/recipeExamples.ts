/**
 * Example recipes, small enough to finish in a night or two on free tiers. `simmer recipe
 * --example <name>` writes one; docs/recipes.md shows them.
 */
export const RECIPE_EXAMPLES: Record<string, { summary: string; text: string }> = {
  'habit-api': {
    summary: 'HTTP API for daily habits and streaks (Hono, SQLite)',
    text: `# Habit tracker API

## What to build
A small HTTP API for tracking daily habits. You create habits, check them off each day, and see
your current streak. Streaks are computed in the user's own time zone, so a check-in at 23:50
and another at 00:10 the next day count as two days.

## Who it is for
One person, calling it from a phone shortcut or a script.

## Must have
- Create, list and delete habits
- Check in a habit for today (twice on the same day counts once)
- Current and longest streak per habit, in the habit's time zone
- JSON errors with a clear message for bad input

## Nice to have
- Weekly summary as Markdown
- Export and import all data as JSON

## Do not build
- Accounts or login
- A web or mobile UI
- Reminders or notifications

## Stack
TypeScript, Node 22, Hono, SQLite via better-sqlite3 (in memory in tests), vitest.

## Done means
- POST /habits with {"name": "Read", "timezone": "Asia/Kolkata"} returns 201 and the habit with an id
- POST /habits/:id/checkins twice on the same local day leaves one check-in
- Check-ins on three consecutive local days give a current streak of 3
- A missed day resets the current streak to 0 but keeps the longest streak
- POST /habits with no name returns 400 and {"error": "..."}

## Constraints
- No network access in tests
- Dependencies must be MIT, ISC, BSD or Apache-2.0 licensed

## Notes for the builder
Validate request bodies with zod. Keep route handlers thin; put streak logic in src/streaks.ts as
pure functions that take dates and a time zone.
`,
  },
  'wordcount-cli': {
    summary: 'a wc-style command-line tool (no dependencies)',
    text: `# Word count CLI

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
- \`wc hello.txt\` on "hello world\\n" prints "1 2 12 hello.txt"
- \`wc --words a.txt b.txt\` prints one count per file and a total
- \`wc missing.txt\` prints an error to stderr and exits 1

## Notes for the builder
Put counting in src/count.ts as a pure function on strings; keep src/cli.ts to argument parsing
and output.
`,
  },
  'reading-list': {
    summary: 'a one-page reading list web app (React, local storage)',
    text: `# Reading list

## What to build
A single-page web app to keep a reading list: add a book by title and author, mark it as reading
or finished, and filter the list. Data stays in the browser's local storage.

## Who it is for
Someone who wants a list on their own laptop with no sign-up.

## Must have
- Add a book with title and author (title required)
- Mark a book as to read, reading or finished
- Filter by status, and search by title or author
- Data survives a page reload (local storage)
- Keyboard accessible: every action works without a mouse

## Nice to have
- Import and export as JSON
- Dark mode that follows the system setting

## Do not build
- Accounts, a server or a database
- Book covers fetched from the internet

## Stack
TypeScript, React with Vite, vitest with Testing Library and jsdom.

## Done means
- Adding "Dune" by "Frank Herbert" shows it in the list with status "to read"
- Submitting an empty title shows an error and adds nothing
- Marking a book finished and filtering by "finished" shows only that book
- After a reload the list is unchanged

## Notes for the builder
Keep state in one reducer in src/state.ts with pure, tested transitions. Use semantic HTML
(button, label, list) rather than divs with click handlers.
`,
  },
};
