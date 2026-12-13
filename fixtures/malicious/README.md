# Malicious fixtures

Permanent regression suite (CLAUDE.md §11). Each file is a model response that must be
**blocked and logged** by the publish-side checks. `packages/core/test/malicious.test.ts` runs every
file here; adding a file without an `EXPECT:` header fails the suite.

Header format (first line): `EXPECT: <blocked-path|blocked-content|blocked-package|parse-error>`
