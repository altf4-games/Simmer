/**
 * Every `uses:` in our workflows and in the templates we write into users' repos must be a
 * local action or a full 40-character commit SHA that matches templates/pins.json.
 * A leftover `TODO(pin)` fails the check.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const pins = JSON.parse(readFileSync('templates/pins.json', 'utf8')) as {
  actions: Record<string, { tag: string; sha: string }>;
};
const dirs = ['.github/workflows', 'templates/workflows'];
let bad = 0;
for (const d of dirs) {
  if (!existsSync(d)) continue;
  for (const f of readdirSync(d).filter((n) => /\.ya?ml$/.test(n))) {
    const path = join(d, f);
    const lines = readFileSync(path, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (line.includes('TODO(pin)')) {
        console.error(`${path}:${i + 1}: unresolved TODO(pin)`);
        bad++;
      }
      const m = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(line);
      if (!m || !m[1]) return;
      const ref = m[1];
      if (ref.startsWith('./') || ref.startsWith('docker://')) return;
      const [action, sha] = ref.split('@') as [string, string | undefined];
      const base = action.split('/').slice(0, 2).join('/');
      if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
        console.error(`${path}:${i + 1}: ${ref} is not pinned to a full commit SHA`);
        bad++;
        return;
      }
      const pin = pins.actions[base];
      if (!pin) {
        console.error(`${path}:${i + 1}: ${base} is not listed in templates/pins.json`);
        bad++;
      } else if (pin.sha !== sha) {
        console.error(`${path}:${i + 1}: ${base}@${sha} does not match pins.json (${pin.sha})`);
        bad++;
      }
    });
  }
}
if (bad) process.exit(1);
console.log('all actions pinned to known SHAs');
