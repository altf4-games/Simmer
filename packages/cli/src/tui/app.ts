/**
 * `simmer` in a terminal: one app to stay in, like Claude Code. It takes the whole window (the
 * alternate screen) and keeps its own history, scrolled with the mouse wheel or PgUp/PgDn, so
 * scrolling never leaves the app. At the bottom sit a live activity line, the input box, and
 * either the slash-command menu or a status line. Every command, and the build itself, runs as a child process of the same CLI, so the
 * screen stays responsive while tests run and the app can never drift from the commands.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { BRAND } from '@simmer/core';
import { model } from '../commands/dash.ts';
import { openWorkspace, providerKeys } from '../commands/control.ts';
import { buildAlive, parseEvent, runFiles, type RunEvent } from '../commands/run.ts';
import { repoRoot } from '../repo.ts';
import { stage } from '../commands/welcome.ts';
import { VERSION } from '../version.ts';
import { clock, duration, glyph, SIMMER_VERBS, spinnerFrame } from './components.ts';
import { renderDashboard, type DashboardModel } from './dashboard.ts';
import { edit, EMPTY, History, type Key, type LineState } from './input.ts';
import { diffFrame, ENTER, layout, LEAVE, parseMouse } from './screen.ts';
import { matchSlash, parseSlash, SLASH, type Slash } from './slash.ts';
import { padEnd, stripAnsi, termWidth, theme, truncate, width, type Theme } from './term.ts';
import { summaryStatus } from './tickView.ts';

type Activity =
  | { kind: 'starting' }
  | {
      kind: 'attempt';
      story: string;
      title: string;
      model: string;
      rung: string;
      stage: string;
      began: number;
      tick: number;
    }
  | { kind: 'wait'; until: number; reason: string };

/**
 * A build running in the background: its own process group, writing to a log file the app tails.
 * Leaving the app leaves it running; opening the app again picks it up from the same files.
 */
interface Build {
  pid: number;
  files: ReturnType<typeof runFiles>;
  pos: number;
  rest: string;
  stopping: boolean;
  ours: ChildProcess | null;
}

interface Job {
  label: string;
  child: ChildProcess;
  began: number;
  question: boolean;
  /** The last line the job printed, and the default its open question offers, if any. */
  last?: string;
  suggestion?: string | null;
}

const short = (m: string) => m.split('/').pop() ?? m;

export class App {
  private readonly t: Theme = theme();
  private readonly out = process.stdout;
  /** Everything printed so far; the app scrolls it itself (the terminal's scrollback is not used). */
  private transcript: string[] = [];
  private scroll = 0;
  private prevFrame: string[] = [];
  private pasting = false;
  private readonly keys = new PassThrough();
  private readonly restore = () => {
    if (this.out.isTTY) this.out.write(LEAVE);
  };
  private readonly history = new History();
  private line: LineState = EMPTY;
  private menuAt = 0;
  private frame = 0;
  private job: Job | null = null;
  private build: Build | null = null;
  private buildTimer: NodeJS.Timeout | null = null;
  private activity: Activity | null = null;
  private stopAfterStep = false;
  private quitArmedAt = 0;
  private flash = '';
  private footer = '';
  private tz = 'UTC';
  private dash: DashboardModel | null = null;
  private timer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private resolveDone: (() => void) | null = null;
  private readonly cwd: string;

  constructor(cwd = process.cwd()) {
    this.cwd = cwd;
  }

  async run(): Promise<void> {
    this.out.write(ENTER);
    // Leave the alternate screen however the process ends, so the terminal is never left broken.
    process.once('exit', this.restore);
    for (const sig of ['SIGTERM', 'SIGHUP'] as const)
      process.once(sig, () => {
        this.restore();
        process.exit(129);
      });
    this.refresh();
    this.print(this.header());
    if (this.dash && this.dash.stories.length)
      this.print(renderDashboard(this.t, { ...this.dash, interactive: false }, this.w()).slice(4));
    this.reattach();
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    // Mouse reports are taken out first (the wheel scrolls); everything else goes to readline's
    // key decoder.
    emitKeypressEvents(this.keys);
    this.keys.on('keypress', this.onKey);
    stdin.on('data', this.onData);
    this.out.on('resize', this.onResize);
    this.timer = setInterval(() => {
      this.frame++;
      this.draw();
    }, 100);
    this.refreshTimer = setInterval(() => this.refresh(), 10_000);
    this.draw();
    await new Promise<void>((r) => (this.resolveDone = r));
  }

  // ---- layout ------------------------------------------------------------------------------

  /** Usable width: one column short of the terminal, so a full-width line never wraps. */
  private w(): number {
    return Math.min(termWidth(this.out), (this.out.columns || 80) - 1);
  }

  private header(): string[] {
    const t = this.t;
    const w = Math.min(this.w(), 100);
    const v = t.unicode ? '│' : '|';
    const [tl, tr, bl, br, h] = t.unicode ? ['╭', '╮', '╰', '╯', '─'] : ['+', '+', '+', '+', '-'];
    const home = homedir();
    const where = this.cwd.startsWith(home) ? `~${this.cwd.slice(home.length)}` : this.cwd;
    const s = stage(this.cwd);
    const next = {
      no_repo: 'This folder is not a git repo: run `git init` first, then come back.',
      no_init: 'Type /init to add Simmer to this repo.',
      no_plan: 'Describe what to build, for example: a CLI that turns CSV into JSON',
      ready: 'Type /run to build, /status for the dashboard, / for every command.',
    }[s];
    const inner = w - 4;
    const row = (s2: string) => `${t.muted(v)} ${padEnd(truncate(s2, inner), inner)} ${t.muted(v)}`;
    const title = ` ${t.brand(t.unicode ? '✻' : '*')} ${t.bold(BRAND.name)} `;
    const aside = ` v${VERSION} `;
    const fill = Math.max(0, w - 2 - width(title) - aside.length - 1);
    return [
      '',
      `${t.muted(tl + h)}${title}${t.muted(h.repeat(fill))}${t.muted(aside)}${t.muted(tr)}`,
      row(t.ink(BRAND.pitch.split('. ')[0]! + '.')),
      row(t.muted(where)),
      row(''),
      row(next),
      `${t.muted(bl + h.repeat(w - 2) + br)}`,
    ];
  }

  private activityLines(): string[] {
    const t = this.t;
    const out: string[] = [];
    const now = Date.now();
    const a = this.activity;
    const stopping = this.stopAfterStep ? t.fail(' · stopping after this step') : '';
    if (this.build && a?.kind === 'starting')
      out.push(`  ${spinnerFrame(t, this.frame)} ${t.brand('Starting the build…')}${stopping}`);
    else if (a?.kind === 'attempt') {
      const verb = SIMMER_VERBS[a.tick % SIMMER_VERBS.length]!;
      const doing = a.stage === 'asking the model' ? `asking ${short(a.model)}` : a.stage;
      out.push(
        `  ${spinnerFrame(t, this.frame)} ${t.brand(`${verb}…`)} ${t.bold(a.story)} ${doing} ${t.muted(`(${duration(now - a.began)})`)} ${t.muted(`· ${a.title}`)}${stopping}`,
      );
    } else if (a?.kind === 'wait')
      out.push(
        `  ${glyph(t, 'wait')} ${t.wait('Waiting for quota')} ${t.muted(`· back in ${duration(Math.max(0, a.until - now))} (${clock(a.until, this.tz)}) · ${a.reason} · Esc stops`)}`,
      );
    if (this.job && !this.job.question)
      out.push(
        `  ${spinnerFrame(t, this.frame + 3)} ${t.info(this.job.label)} ${t.muted(`(${duration(now - this.job.began)}) · Ctrl-C cancels`)}`,
      );
    return out;
  }

  private inputLines(): string[] {
    const t = this.t;
    const w = this.w();
    const inner = w - 4;
    const [tl, tr, bl, br, h, v] = t.unicode
      ? ['╭', '╮', '╰', '╯', '─', '│']
      : ['+', '+', '+', '+', '-', '|'];
    const edge = this.job?.question ? t.info : this.line.value.startsWith('/') ? t.brand : t.muted;
    const prompt = this.job?.question ? `${t.info('?')} ` : `${t.brand(t.unicode ? '›' : '>')} `;
    const room = inner - 2;
    const chars = Array.from(this.line.value);
    let body: string;
    if (!chars.length) {
      const ph = this.job?.question
        ? 'type your answer, Enter to skip'
        : stage(this.cwd) === 'no_plan'
          ? 'describe what to build, or / for commands'
          : 'type / for commands';
      body = `\x1b[7m \x1b[27m${t.muted(truncate(ph, room - 1))}`;
    } else {
      const from = Math.max(0, this.line.cursor - (room - 1));
      const vis = chars.slice(from, from + room);
      const c = this.line.cursor - from;
      const at = vis[c] ?? ' ';
      body = `${vis.slice(0, c).join('')}\x1b[7m${at}\x1b[27m${vis.slice(c + 1).join('')}`;
    }
    return [
      edge(tl + h.repeat(w - 2) + tr),
      `${edge(v)} ${prompt}${padEnd(body, room)} ${edge(v)}`,
      edge(bl + h.repeat(w - 2) + br),
    ];
  }

  private menu(): Slash[] {
    if (this.job?.question) return [];
    const v = this.line.value;
    if (!v.startsWith('/') || v.includes(' ')) return [];
    return matchSlash(v);
  }

  private belowLines(): string[] {
    const t = this.t;
    const items = this.menu();
    if (items.length) {
      const at = Math.min(this.menuAt, items.length - 1);
      const start = Math.max(0, Math.min(at - 3, items.length - 8));
      return items.slice(start, start + 8).map((s, i) => {
        const sel = start + i === at;
        const name = padEnd(`/${s.name}${s.args ? ` ${s.args}` : ''}`, 16);
        return `  ${sel ? t.brand(`${name}`) : t.ink(name)} ${t.muted(s.about)}`;
      });
    }
    const hints = this.quitArmedAt
      ? t.fail(
          this.build
            ? 'Ctrl-C again to leave (the build keeps going)'
            : 'press Ctrl-C again to quit',
        )
      : t.muted(
          this.build
            ? 'Esc stops the build · Ctrl-C leaves it running'
            : '/ for commands · Ctrl-C quits',
        );
    const left = this.scroll
      ? t.info(
          `↑ scrolled up ${this.scroll} line${this.scroll === 1 ? '' : 's'} · PgDn or Esc to return`,
        )
      : this.flash || this.footer;
    const w = this.w();
    const gap = Math.max(1, w - 2 - width(left) - width(hints));
    return [`  ${truncate(left, w - width(hints) - 4)}${' '.repeat(gap)}${hints}`];
  }

  private draw(): void {
    if (this.quitArmedAt && Date.now() - this.quitArmedAt > 2000) this.quitArmedAt = 0;
    const rows = this.out.rows || 24;
    const bottom = ['', ...this.activityLines(), ...this.inputLines(), ...this.belowLines()];
    const l = layout(this.transcript, bottom, rows, this.scroll);
    this.scroll = l.scroll;
    const w = this.w();
    const frame = l.frame.map((x) => truncate(x, w));
    this.out.write(diffFrame(this.prevFrame, frame, rows));
    this.prevFrame = frame;
  }

  /** Add lines to the transcript. While scrolled up, the view stays where it is. */
  private print(lines: string[]): void {
    if (!lines.length) return;
    const w = this.w();
    const add = lines.map((l) => truncate(l.replace(/\r/g, ''), w));
    this.transcript.push(...add);
    if (this.scroll > 0) this.scroll += add.length;
    if (this.transcript.length > 5000) this.transcript.splice(0, this.transcript.length - 5000);
    this.draw();
  }

  private scrollBy(n: number): void {
    this.scroll = Math.max(0, this.scroll + n);
    this.draw();
  }

  private readonly onData = (d: Buffer) => {
    const { rest, wheel } = parseMouse(d.toString('utf8'));
    if (wheel) this.scrollBy(-wheel * 3);
    if (rest) this.keys.write(rest);
  };

  private readonly onResize = () => {
    this.prevFrame = [];
    this.out.write('\x1b[2J');
    this.draw();
  };

  // ---- state -------------------------------------------------------------------------------

  private refresh(): void {
    const t = this.t;
    try {
      const { root, ws } = openWorkspace(this.cwd);
      this.tz = ws.config.schedule.timezone;
      this.dash = model(root, ws, Date.now(), providerKeys(root, ws).keys);
      const st = this.dash.stories;
      if (!st.length) {
        this.footer = t.muted('no plan yet');
        return;
      }
      const passed = st.filter((s) => s.status === 'passed').length;
      const parked = st.filter((s) => s.status === 'parked').length;
      const e = this.dash.estimate;
      const eta =
        e && e.storiesLeft > 0
          ? `${e.nightsP50 === e.nightsP80 ? e.nightsP50 : `${e.nightsP50}-${e.nightsP80}`} night${e.nightsP80 === 1 ? '' : 's'} left (${e.confidence})`
          : passed === st.length
            ? 'all done'
            : '';
      const approved = !/awaiting approval/.test(ws.state.kill_switch.reason ?? '');
      this.footer = [
        approved ? '' : t.fail('not approved yet: /start'),
        `${t.pass(`${passed}/${st.length}`)} ${t.muted('passed')}`,
        parked ? t.park(`${parked} parked`) : '',
        eta ? t.muted(eta) : '',
      ]
        .filter(Boolean)
        .join(t.muted(' · '));
    } catch {
      this.dash = null;
      this.footer = t.muted(
        {
          no_repo: 'not a git repo',
          no_init: 'Simmer is not set up here: /init',
          no_plan: 'no plan yet',
          ready: '',
        }[stage(this.cwd)],
      );
    }
  }

  // ---- input -------------------------------------------------------------------------------

  private readonly onKey = (str: string | undefined, key: Key = {}) => {
    const items = this.menu();
    if (key.name === 'paste-start') return void (this.pasting = true);
    if (key.name === 'paste-end') return void (this.pasting = false);
    // A pasted newline is a space: a paste never submits by itself.
    if (this.pasting && (key.name === 'return' || key.name === 'enter')) key = { name: 'space' };
    if (this.pasting && key.name === 'space') str = ' ';
    const page = Math.max(1, (this.out.rows || 24) - 8);
    if (key.name === 'pageup') return this.scrollBy(page);
    if (key.name === 'pagedown') return this.scrollBy(-page);
    if (key.shift && key.name === 'up') return this.scrollBy(1);
    if (key.shift && key.name === 'down') return this.scrollBy(-1);
    if (key.ctrl && key.name === 'c') return this.ctrlC();
    if (key.ctrl && key.name === 'd' && !this.line.value) return void this.quit();
    if (key.ctrl && key.name === 'l') return this.clearScreen();
    if (key.name === 'escape') {
      if (items.length) this.line = EMPTY;
      else if (this.scroll) this.scroll = 0;
      else if (this.build) this.stopBuild(false);
      return this.draw();
    }
    if (items.length && (key.name === 'up' || key.name === 'down')) {
      const n = items.length;
      this.menuAt = (Math.min(this.menuAt, n - 1) + (key.name === 'up' ? n - 1 : 1)) % n;
      return this.draw();
    }
    if (key.name === 'tab') {
      const pick = items[Math.min(this.menuAt, items.length - 1)];
      if (pick) this.setLine(`/${pick.name}${pick.args ? ' ' : ''}`);
      return this.draw();
    }
    if (key.name === 'up' || key.name === 'down') {
      const v = key.name === 'up' ? this.history.up(this.line.value) : this.history.down();
      if (v !== null) this.setLine(v);
      return this.draw();
    }
    if (key.name === 'return' || key.name === 'enter') {
      let text = this.line.value.trim();
      const pick = items[Math.min(this.menuAt, items.length - 1)];
      // Enter on a half-typed command runs the highlighted one, like a picker.
      if (pick && !parseSlash(text)) text = `/${pick.name}`;
      this.line = EMPTY;
      this.menuAt = 0;
      this.submit(text);
      return this.draw();
    }
    const next = edit(this.line, str, key);
    if (next) {
      this.line = next;
      this.menuAt = 0;
      this.flash = '';
    }
    this.draw();
  };

  private setLine(v: string): void {
    this.line = { value: v, cursor: Array.from(v).length };
  }

  private ctrlC(): void {
    if (this.line.value) {
      this.line = EMPTY;
    } else if (this.job) {
      this.job.child.kill('SIGINT');
      this.print([`  ${this.t.muted('cancelled')}`]);
    } else if (this.quitArmedAt) {
      return void this.quit();
    } else this.quitArmedAt = Date.now();
    this.draw();
  }

  private echo(text: string): void {
    const t = this.t;
    this.print(['', `${t.muted(t.unicode ? '›' : '>')} ${t.bold(text)}`]);
  }

  private submit(text: string): void {
    const t = this.t;
    if (this.job?.question) {
      this.job.child.stdin?.write(`${text}\n`);
      this.job.question = false;
      const shown = text
        ? text
        : this.job.suggestion
          ? `${this.job.suggestion} ${t.muted('(the default)')}`
          : t.muted('(no answer)');
      this.print([`  ${t.info('›')} ${shown}`]);
      return;
    }
    if (!text) return;
    this.history.push(text);
    this.echo(text);
    if (!text.startsWith('/')) return this.freeText(text);
    const p = parseSlash(text);
    if (!p) {
      this.print([`  ${t.fail('unknown command')} ${text}. ${t.muted('Type / to see them all.')}`]);
      return;
    }
    const { cmd, rest } = p;
    switch (cmd.name) {
      case 'help':
        return this.help();
      case 'clear':
        return this.clearScreen();
      case 'quit':
        return void this.quit();
      case 'run':
        return this.startBuild();
      case 'stop':
        if (this.build) this.stopBuild(false);
        else this.print([`  ${t.muted('nothing is running')}`]);
        return;
      default:
        break;
    }
    if (cmd.writes && this.build) {
      this.print([`  ${t.fail('the build is running.')} Stop it first (Esc), then /${cmd.name}.`]);
      return;
    }
    const argv = cmd.argv?.(rest);
    if (typeof argv === 'string') return this.print([`  ${t.muted(argv)}`]);
    if (argv) this.command(`/${cmd.name}`, argv);
  }

  private freeText(text: string): void {
    const t = this.t;
    const s = stage(this.cwd);
    if (s === 'no_repo')
      return this.print([`  ${t.fail('not a git repo.')} Run \`git init\` here first.`]);
    if (s === 'no_init')
      return this.print([`  Simmer is not set up here yet. Type ${t.info('/init')} first.`]);
    if (s === 'no_plan') return this.command('/plan', ['plan', text]);
    this.print([
      `  There is already a plan. To replace it: ${t.info(`/plan ${text}`)}`,
      `  ${t.muted('To build the current one: /run')}`,
    ]);
  }

  private help(): void {
    const t = this.t;
    const rows = SLASH.map(
      (s) =>
        `  ${t.ink(padEnd(`/${s.name}${s.args ? ` ${s.args}` : ''}`, 16))} ${t.muted(s.about)}`,
    );
    this.print([
      ...rows,
      '',
      `  ${t.muted('Type a plain sentence to plan it. Tab completes a command, ↑ ↓ move through history,')}`,
      `  ${t.muted('Esc stops the build after its current step. Ctrl-C twice leaves the app; a build keeps running.')}`,
      `  ${t.muted('Scroll with the mouse wheel or PgUp/PgDn; Esc jumps back down. To select text, hold Shift.')}`,
    ]);
  }

  private clearScreen(): void {
    this.transcript = [];
    this.scroll = 0;
    this.print(this.header());
  }

  // ---- child processes ---------------------------------------------------------------------

  private spawnCli(args: string[]): ChildProcess {
    const entry = process.argv[1] ?? '';
    return spawn(process.execPath, [...process.execArgv, entry, ...args], {
      cwd: this.cwd,
      env: {
        ...process.env,
        FORCE_COLOR: String(this.t.level),
        COLUMNS: String(this.w()),
        [`${BRAND.envPrefix}ASK`]: '1',
        [`${BRAND.envPrefix}APP`]: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  /** Read a child's output line by line; a trailing prompt with no newline is a question. */
  private pipe(
    child: ChildProcess,
    onLine: (l: string) => void,
    onPrompt?: (p: string) => void,
  ): void {
    let buf = '';
    let pending: NodeJS.Timeout | null = null;
    const take = (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const l of parts) onLine(l.replace(/\r$/, ''));
      if (pending) clearTimeout(pending);
      if (buf && onPrompt)
        pending = setTimeout(() => {
          if (/>\s*$/.test(stripAnsi(buf))) {
            onPrompt(buf);
            buf = '';
          }
        }, 120);
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.on('close', () => {
      if (buf) onLine(buf);
    });
  }

  private command(label: string, args: string[]): void {
    const t = this.t;
    if (this.job) {
      this.print([
        `  ${t.fail(`${this.job.label} is still running.`)} Wait for it, or Ctrl-C to cancel it.`,
      ]);
      return;
    }
    const child = this.spawnCli(args);
    const job: Job = { label: `Running ${label}…`, child, began: Date.now(), question: false };
    this.job = job;
    this.pipe(
      child,
      (l) => {
        job.last = l;
        this.print([l]);
      },
      () => {
        job.question = true;
        job.suggestion = /\[([^\]]+)\]\s*$/.exec(stripAnsi(job.last ?? ''))?.[1] ?? null;
        this.draw();
      },
    );
    child.on('close', () => {
      this.job = null;
      this.refresh();
      this.draw();
    });
  }

  private startBuild(): void {
    const t = this.t;
    if (this.build) return this.print([`  ${t.muted('the build is already running')}`]);
    if (this.job)
      return this.print([
        `  ${t.fail(`${this.job.label.replace(/^Running |…$/g, '')} is still running.`)} Try /run again when it ends.`,
      ]);
    const s = stage(this.cwd);
    if (s !== 'ready')
      return this.print([
        `  ${t.fail('nothing to build yet.')} ${s === 'no_init' ? 'Type /init first.' : 'Describe what to build first.'}`,
      ]);
    let files: ReturnType<typeof runFiles>;
    try {
      files = runFiles(repoRoot(this.cwd));
    } catch {
      return this.print([`  ${t.fail('not a git repo.')}`]);
    }
    writeFileSync(files.log, '');
    rmSync(files.stop, { force: true });
    const fd = openSync(files.log, 'a');
    const entry = process.argv[1] ?? '';
    const child = spawn(
      process.execPath,
      [...process.execArgv, entry, 'run', '--local', '--events'],
      {
        cwd: this.cwd,
        env: {
          ...process.env,
          FORCE_COLOR: String(this.t.level),
          COLUMNS: String(this.w()),
          [`${BRAND.envPrefix}APP`]: '1',
        },
        stdio: ['ignore', fd, fd],
        // Its own process group: it outlives the app, and a stop reaches its test processes too.
        detached: true,
      },
    );
    closeSync(fd);
    child.unref();
    if (!child.pid) return this.print([`  ${glyph(t, 'fail')} could not start the build`]);
    writeFileSync(files.pid, String(child.pid));
    this.attach({ pid: child.pid, files, pos: 0, rest: '', stopping: false, ours: child });
  }

  /** A build left running by an earlier session: show what it did, then follow it. */
  private reattach(): void {
    let files: ReturnType<typeof runFiles>;
    try {
      files = runFiles(repoRoot(this.cwd));
    } catch {
      return;
    }
    if (!existsSync(files.pid)) return;
    const pid = Number(readFileSync(files.pid, 'utf8').trim());
    if (!pid || !buildAlive(pid)) {
      rmSync(files.pid, { force: true });
      return;
    }
    const size = existsSync(files.log) ? statSync(files.log).size : 0;
    this.print([
      '',
      `  ${this.t.info('A build is running in the background.')} ${this.t.muted('Here is what it has done so far:')}`,
    ]);
    this.attach({
      pid,
      files,
      pos: Math.max(0, size - 256 * 1024),
      rest: '',
      stopping: existsSync(files.stop),
      ours: null,
    });
  }

  private attach(b: Build): void {
    this.build = b;
    this.activity = { kind: 'starting' };
    this.stopAfterStep = b.stopping;
    this.pollBuild();
    this.buildTimer = setInterval(() => this.pollBuild(), 250);
  }

  /** Read what the build wrote since last time; notice when it has ended. */
  private pollBuild(): void {
    const b = this.build;
    if (!b) return;
    const alive = buildAlive(b.pid);
    try {
      const size = statSync(b.files.log).size;
      if (size > b.pos) {
        const fd = openSync(b.files.log, 'r');
        const buf = Buffer.alloc(size - b.pos);
        readSync(fd, buf, 0, buf.length, b.pos);
        closeSync(fd);
        b.pos = size;
        const parts = (b.rest + buf.toString('utf8')).split('\n');
        b.rest = parts.pop() ?? '';
        for (const l of parts) this.onBuildLine(l.replace(/\r$/, ''));
      }
    } catch {
      // The log was removed: nothing more to read.
    }
    if (alive) return;
    if (b.rest) this.onBuildLine(b.rest);
    if (this.buildTimer) clearInterval(this.buildTimer);
    this.buildTimer = null;
    rmSync(b.files.pid, { force: true });
    rmSync(b.files.stop, { force: true });
    this.build = null;
    this.activity = null;
    this.stopAfterStep = false;
    this.print([`  ${glyph(this.t, 'block')} the build has ended`]);
    this.refresh();
    this.draw();
  }

  private stopBuild(now: boolean): void {
    const b = this.build;
    if (!b) return;
    // Waiting for quota or starting: nothing to lose, stop at once.
    if (now || this.activity?.kind !== 'attempt') {
      this.killBuild();
      return;
    }
    // Otherwise ask it to stop between steps. The request is a file, so it holds even if the app
    // is closed before the step ends.
    writeFileSync(b.files.stop, String(Date.now()));
    this.stopAfterStep = true;
    this.flash = this.t.fail('stopping after this step');
  }

  private killBuild(): void {
    const b = this.build;
    if (!b) return;
    try {
      process.kill(-b.pid, 'SIGINT');
    } catch {
      try {
        process.kill(b.pid, 'SIGINT');
      } catch {
        // Already gone.
      }
    }
  }

  private onBuildLine(l: string): void {
    const e = parseEvent(l);
    if (!e) {
      if (l.trim()) this.print([l]);
      return;
    }
    this.onEvent(e);
  }

  private onEvent(e: RunEvent): void {
    const t = this.t;
    switch (e.ev) {
      case 'attempt':
        this.activity = {
          kind: 'attempt',
          story: e.story,
          title: e.title,
          model: e.model,
          rung: e.rung,
          stage: 'asking the model',
          began: e.at,
          tick: e.tick,
        };
        break;
      case 'stage':
        if (this.activity?.kind === 'attempt') this.activity.stage = e.stage;
        break;
      case 'result': {
        const st = summaryStatus(e.summary);
        const took = e.at - e.startedAt;
        const tail = [
          e.model && !e.summary.includes(e.model) ? short(e.model) : '',
          took >= 1000 ? duration(took) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        this.activity = { kind: 'starting' };
        this.print([
          `  ${glyph(t, st)} ${t.muted(clock(e.startedAt, this.tz))}  ${e.summary}${tail ? t.muted(`  ${tail}`) : ''}`,
        ]);
        this.refresh();
        break;
      }
      case 'wait':
        this.activity = { kind: 'wait', until: e.until, reason: e.reason };
        if (this.stopAfterStep) this.killBuild();
        break;
      case 'waited':
        this.activity = { kind: 'starting' };
        this.print([
          `  ${glyph(t, 'wait')} ${t.muted(clock(e.from, this.tz))}  ${t.muted(`waited ${duration(e.until - e.from)}: ${e.reason}`)}`,
        ]);
        break;
    }
    this.draw();
  }

  private async quit(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    process.stdin.off('data', this.onData);
    this.keys.off('keypress', this.onKey);
    this.out.off('resize', this.onResize);
    this.restore();
    process.off('exit', this.restore);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    if (this.buildTimer) clearInterval(this.buildTimer);
    const job = this.job?.child;
    if (job) {
      job.kill('SIGINT');
      await new Promise<void>((r) => (job.exitCode !== null ? r() : job.once('close', () => r())));
    }
    const t = this.t;
    this.out.write(
      this.build
        ? `  ${t.info('The build keeps running in the background.')} ${t.muted(`Run \`${BRAND.bin}\` here again to watch it or stop it.`)}\n`
        : `${t.muted(`  Nothing is left running. Pick up again with \`${BRAND.bin}\`.`)}\n`,
    );
    this.resolveDone?.();
  }
}

/** Open the app when both ends are a terminal; callers fall back to plain output otherwise. */
export function canRunApp(): boolean {
  return (
    process.stdout.isTTY === true &&
    process.stdin.isTTY === true &&
    !process.env[`${BRAND.envPrefix}APP`] &&
    process.env.TERM !== 'dumb'
  );
}
