import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Load KEY=value lines from `<root>/.env` into process.env without overriding values that are
 * already set. Only for local runs. Values are never printed.
 */
export function loadDotEnv(root: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const path = join(root, '.env');
  if (!existsSync(path) || !statSync(path).isFile()) return [];
  const loaded: string[] = [];
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, name, rawValue] = m;
    let value = rawValue!;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[name!] === undefined || env[name!] === '') {
      env[name!] = value;
      loaded.push(name!);
    }
  }
  return loaded;
}
