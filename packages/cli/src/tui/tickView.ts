import { clock, duration, glyph, SIMMER_VERBS, spinnerFrame, type Status } from './components.ts';
import { LiveRegion } from './live.ts';
import type { Theme } from './term.ts';

/** What a publish summary says happened, as a status glyph. */
export function summaryStatus(summary: string): Status {
  if (/\bpassed\b/.test(summary)) return 'pass';
  if (/\bpark(?:ing|ed)\b|asked to park/.test(summary)) return 'park';
  if (/\bblocked\b|key scanner|kill switch/.test(summary)) return 'block';
  if (/tests failed|malformed|failed/.test(summary)) return 'fail';
  if (/sleeping|waiting|did not complete|HTTP 429/.test(summary)) return 'wait';
  if (/\bsplit\b/.test(summary)) return 'split';
  return 'info';
}

/**
 * The live view of `simmer run --local`: one spinner line while a tick runs (story, model, stage,
 * elapsed), replaced by one result line when it ends; a countdown while every model rests. Off a
 * terminal only the result lines are printed, so logs stay clean.
 */
export class TickView {
  private readonly live: LiveRegion;
  private timer: NodeJS.Timeout | null = null;
  private frame = 0;
  private line: () => string = () => '';

  private readonly t: Theme;
  private readonly tz: string;
  private readonly clockNow: () => number;

  constructor(
    t: Theme,
    tz: string,
    out: NodeJS.WriteStream = process.stdout,
    clockNow: () => number = Date.now,
  ) {
    this.t = t;
    this.tz = tz;
    this.clockNow = clockNow;
    this.live = new LiveRegion(out);
  }

  private start(line: () => string): void {
    this.stop();
    this.line = line;
    if (!this.live.interactive) return;
    const draw = () => this.live.render([this.line()]);
    draw();
    this.timer = setInterval(() => {
      this.frame++;
      draw();
    }, 100);
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.live.clear();
  }

  /** A tick has picked a story; `stage` updates the trailing text as it moves through the stages. */
  attempt(
    story: string,
    title: string,
    model: string,
    rung: string,
    tick: number,
  ): (stage: string) => void {
    const t = this.t;
    const began = this.clockNow();
    let stage = 'asking the model';
    const verb = SIMMER_VERBS[tick % SIMMER_VERBS.length]!;
    this.start(() => {
      const doing = stage === 'asking the model' ? `asking ${short(model)}` : stage;
      return `  ${spinnerFrame(t, this.frame)} ${t.brand(`${verb}…`)} ${t.bold(story)} ${doing} ${t.muted(`(${duration(this.clockNow() - began)})`)} ${t.muted(`· ${title} · ${rung.replace(/_/g, ' ')}`)}`;
    });
    return (s: string) => {
      stage = s;
    };
  }

  /** One finished tick, as a line that stays in the scrollback. */
  result(summary: string, startedAt: number, model?: string): void {
    this.stop();
    const t = this.t;
    const st = summaryStatus(summary);
    const took = this.clockNow() - startedAt;
    const tail = [
      model && !summary.includes(model) ? short(model) : '',
      took >= 1000 ? duration(took) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    this.live.log(
      `  ${glyph(t, st)} ${t.muted(clock(startedAt, this.tz))}  ${summary}${tail ? t.muted(`  ${tail}`) : ''}`,
    );
  }

  /** Count down to `until`, then resolve. */
  async wait(until: number, reason: string, sleep: (ms: number) => Promise<void>): Promise<void> {
    const t = this.t;
    const from = this.clockNow();
    this.start(
      () =>
        `  ${glyph(t, 'wait')} ${t.wait('waiting for quota')} ${t.muted(`· back in ${duration(Math.max(0, until - this.clockNow()))} (${clock(until, this.tz)}) · ${reason} · Ctrl-C is safe`)}`,
    );
    await sleep(Math.max(0, until - from));
    this.stop();
    this.live.log(
      `  ${glyph(t, 'wait')} ${t.muted(clock(from, this.tz))}  ${t.muted(`waited ${duration(until - from)}: ${reason}`)}`,
    );
  }

  close(): void {
    this.stop();
    this.live.done();
  }
}

const short = (model: string) => model.split('/').pop() ?? model;
