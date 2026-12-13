/**
 * Scans every tracked (and staged) text file for key-shaped strings. Exit 1 on any hit.
 * Also scans extra paths given as arguments (logs, artifacts). Run in CI and before pushing.
 *
 *   node scripts/scan-keys.ts [extra files...]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { scanForKeys } from '../packages/core/src/guards/keyScanner.ts';

const tracked = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  {
    encoding: 'utf8',
  },
)
  .split('\0')
  .filter(Boolean);
const files = [...tracked, ...process.argv.slice(2)];

const knownSecrets = Object.entries(process.env)
  .filter(([k, v]) => /(_API_KEY|_TOKEN|_SECRET)$/.test(k) && !!v && v.length >= 16)
  .map(([, v]) => v as string);

const allow = (
  JSON.parse(readFileSync('scripts/keyscan-allow.json', 'utf8')) as { allow: string[] }
).allow;

let hits = 0;
for (const f of files) {
  let st;
  try {
    st = statSync(f);
  } catch {
    continue;
  }
  if (!st.isFile() || st.size > 5_000_000) continue;
  const buf = readFileSync(f);
  if (buf.includes(0)) continue; // binary
  const text = buf.toString('utf8');
  for (const finding of scanForKeys(text, { knownSecrets, allow })) {
    const line = text.slice(0, finding.index).split('\n').length;
    console.error(`${f}:${line}: ${finding.kind} (${finding.detector}) ${finding.preview}`);
    hits++;
  }
}
if (hits > 0) {
  console.error(
    `\nkey scan failed: ${hits} key-shaped string(s). Remove them; if a key leaked, rotate it now.`,
  );
  process.exit(1);
}
console.log(`key scan clean: ${files.length} files`);
