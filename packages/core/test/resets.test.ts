import { describe, expect, it } from 'vitest';
import { Config } from '../src/config.ts';
import { nightWindow, resetsTonight } from '../src/estimator/resets.ts';
import { parseRegistry } from '../src/registry/load.ts';
import { SHIPPED_REGISTRY } from '../src/registry/shipped.ts';

const reg = parseRegistry(SHIPPED_REGISTRY);
const cfg = Config.parse({
  schedule: { timezone: 'Asia/Kolkata', night_starts: '22:00', stop_before: '07:00' },
});
const ist = (s: string) => Date.parse(`${s}+05:30`);

describe('resets inside the night', () => {
  it('finds the night window before, during and after it', () => {
    const tonight = { start: ist('2026-12-13T22:00:00'), end: ist('2026-12-14T07:00:00') };
    expect(nightWindow(cfg, ist('2026-12-13T18:00:00'))).toEqual(tonight);
    expect(nightWindow(cfg, ist('2026-12-14T03:00:00'))).toEqual(tonight);
    expect(nightWindow(cfg, ist('2026-12-14T08:00:00')).start).toBe(ist('2026-12-14T22:00:00'));
  });

  it("OpenRouter's UTC-day reset lands at 05:30 IST, inside the night; Groq is rolling", () => {
    const r = resetsTonight(reg, ['groq', 'openrouter'], cfg, ist('2026-12-13T20:00:00'));
    expect(r).toEqual([{ provider: 'OpenRouter (free models)', at: ist('2026-12-14T05:30:00') }]);
  });

  it('leaves out providers without a key, and nights that end before the reset', () => {
    expect(resetsTonight(reg, ['groq'], cfg, ist('2026-12-13T20:00:00'))).toEqual([]);
    const early = Config.parse({
      schedule: { timezone: 'Asia/Kolkata', night_starts: '22:00', stop_before: '05:00' },
    });
    expect(resetsTonight(reg, ['openrouter'], early, ist('2026-12-13T20:00:00'))).toEqual([]);
  });
});
