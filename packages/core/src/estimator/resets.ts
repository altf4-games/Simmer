import type { Config } from '../config.ts';
import type { Registry } from '../registry/schema.ts';
import { localParts, nextMidnight, zonedTimeToInstant } from '../time.ts';

export interface NightReset {
  provider: string;
  at: number;
}

/** The next (or current) night window [start, end) from config.schedule, in absolute time. */
export function nightWindow(config: Config, now: number): { start: number; end: number } {
  const tz = config.schedule.timezone;
  const [sh, sm] = config.schedule.night_starts.split(':').map(Number) as [number, number];
  const [eh, em] = config.schedule.stop_before.split(':').map(Number) as [number, number];
  const span = ((eh * 60 + em - (sh * 60 + sm) + 24 * 60) % (24 * 60) || 24 * 60) * 60_000;
  const p = localParts(now, tz);
  for (const d of [-1, 0]) {
    const start = zonedTimeToInstant(tz, p.year, p.month, p.day + d, sh, sm);
    if (now >= start && now < start + span) return { start, end: start + span };
  }
  let start = zonedTimeToInstant(tz, p.year, p.month, p.day, sh, sm);
  if (start <= now) start = zonedTimeToInstant(tz, p.year, p.month, p.day + 1, sh, sm);
  return { start, end: start + span };
}

/**
 * Daily quota resets that fall inside the night, for providers with a key. A night that crosses a
 * fixed daily reset gets two days of that provider's quota; one that ends just before it gets one.
 * Rolling and per-minute windows are left out: they have no moment to plan around.
 */
export function resetsTonight(
  registry: Registry,
  keys: string[],
  config: Config,
  now: number,
): NightReset[] {
  const { start, end } = nightWindow(config, now);
  const out: NightReset[] = [];
  for (const p of registry) {
    if (!p.routable || p.kind !== 'free_api' || !keys.includes(p.id)) continue;
    const rules = new Set<string>();
    for (const r of Object.values(p.reset)) if (r) rules.add(r);
    for (const m of p.models)
      if (m.routable) for (const r of Object.values(m.reset)) if (r) rules.add(r);
    let first: number | null = null;
    for (const r of rules) {
      const m = /^fixed_daily:(.+)$/.exec(r);
      if (!m) continue;
      const at = nextMidnight(start, m[1]!);
      if (at < end && (first === null || at < first)) first = at;
    }
    if (first !== null) out.push({ provider: p.name, at: first });
  }
  return out.sort((a, b) => a.at - b.at);
}
