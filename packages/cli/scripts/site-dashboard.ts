// Dev tool: renders the real dashboard for a demo repo into site/src/dashboard.json, so the
// landing page shows exactly what `simmer status` prints. Usage: pnpm --filter simmer-cli site-dashboard
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SHIPPED_REGISTRY } from '@simmer/core';
import { loadWorkspace } from '@simmer/actions';
import { currentEstimate } from '../src/commands/control.ts';
import { buildDemo } from '../src/demo.ts';
import { renderDashboard } from '../src/tui/dashboard.ts';
import { makeTheme, stripAnsi } from '../src/tui/term.ts';
import { VERSION } from '../src/version.ts';

const ESC = String.fromCharCode(27);
const SGR = new RegExp(`(${ESC}\\[[0-9;]*m)`);
const SGR_ONE = new RegExp(`^${ESC}\\[([0-9;]*)m$`);

// 01:12 IST: mid-night, so the strip, the waits and the estimate all have something to show.
const NOW = Date.parse('2026-12-13T19:42:00Z');
const dir = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-site-')), 'repo'), NOW);
const ws = loadWorkspace(dir, join(dir, 'simmer-build/state'), SHIPPED_REGISTRY);
const keys = ['groq', 'gemini'];
// Shown mid-tick: S05 is being retried on the model that still has quota.
ws.state.next_wake = null;
const estimate = (() => {
  try {
    return currentEstimate(ws, NOW, keys);
  } catch {
    return null;
  }
})();
const lines = renderDashboard(
  makeTheme(3),
  {
    repo: 'you/habit-tracker',
    version: VERSION,
    config: ws.config,
    state: ws.state,
    stories: ws.stories?.stories ?? [],
    ledger: ws.ledger,
    registry: ws.registry,
    estimate,
    keys,
    now: NOW,
  },
  78,
);

/** One run of text with its SGR state. Colour is a hex string or null (terminal default). */
interface Seg {
  t: string;
  c?: string;
  b?: 1;
  d?: 1;
}
function segments(line: string): Seg[] {
  const out: Seg[] = [];
  let c: string | undefined;
  let b = false;
  let d = false;
  for (const part of line.split(SGR)) {
    const m = SGR_ONE.exec(part);
    if (!m) {
      if (part)
        out.push({
          t: part,
          ...(c ? { c } : {}),
          ...(b ? { b: 1 as const } : {}),
          ...(d ? { d: 1 as const } : {}),
        });
      continue;
    }
    const codes = (m[1] || '0').split(';').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const k = codes[i];
      if (k === 0) [c, b, d] = [undefined, false, false];
      else if (k === 1) b = true;
      else if (k === 2) d = true;
      else if (k === 22) [b, d] = [false, false];
      else if (k === 39) c = undefined;
      else if (k === 38 && codes[i + 1] === 2) {
        c = `#${codes
          .slice(i + 2, i + 5)
          .map((x) => x.toString(16).padStart(2, '0'))
          .join('')}`;
        i += 4;
      }
    }
  }
  return out;
}

const target = resolve(import.meta.dirname, '../../../site/src/dashboard.json');
writeFileSync(target, `${JSON.stringify(lines.map(segments))}\n`);
console.log(`wrote ${lines.length} lines to ${target}`);
console.log(stripAnsi(lines.join('\n')));
