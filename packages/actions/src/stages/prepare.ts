import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  answerProblem,
  DEFAULT_GATE,
  gatePackage,
  type GatePolicy,
  parkRequest,
  specialCaseHits,
  validatePatch,
} from '@simmer/core';
import { artifactPath, GenerateOut, type PrepareOut } from '../artifacts.ts';
import { readJson, writeJson, writeText } from '../files.ts';
import { fetchPackageMeta } from '../npm.ts';
import { readRepoFile } from '../repoView.ts';
import { CACHE_DIRS } from '../sandbox.ts';

/**
 * Prepare stage: no secrets, network allowed. Validates the model's edits (path allowlist,
 * content guard), runs the dependency gate, applies the edits to this disposable checkout and
 * installs dependencies with --ignore-scripts. Generated code is never executed here.
 */
export interface PrepareInput {
  workDir: string;
  outDir: string;
  now: number;
  fetchImpl?: typeof fetch;
  gate?: GatePolicy;
  /** Skip `npm install` (tests and dry runs). */
  skipInstall?: boolean;
}

export async function runPrepare(input: PrepareInput): Promise<PrepareOut> {
  try {
    return await prepare(input);
  } catch (e) {
    // An answer nobody foresaw must cost one attempt, not the night.
    const o: PrepareOut = {
      verdict: 'malformed',
      problems: [`the answer could not be applied: ${(e as Error).message.split('\n')[0]}`],
      changed: [],
      deleted: [],
      dependencies: [],
      install: { ran: false, ok: false, log_excerpt: '' },
    };
    writeJson(artifactPath(input.outDir, 'prepare'), o);
    return o;
  }
}

async function prepare(input: PrepareInput): Promise<PrepareOut> {
  const gen = readJson(artifactPath(input.outDir, 'generate'), GenerateOut, () => {
    throw new Error('generate.json missing');
  });
  const done = (o: PrepareOut): PrepareOut => {
    writeJson(artifactPath(input.outDir, 'prepare'), o);
    return o;
  };
  const empty = {
    changed: [],
    deleted: [],
    dependencies: [],
    install: { ran: false, ok: false, log_excerpt: '' },
  };
  if (!gen.refused && gen.status >= 200 && gen.status < 300 && !gen.text?.trim()) {
    const why = answerProblem(gen.text, gen.usage?.output ?? null, gen.max_output ?? null);
    return done({ verdict: 'malformed', problems: [why ?? 'the answer was empty'], ...empty });
  }
  if (gen.refused || gen.status < 200 || gen.status >= 300 || !gen.text) {
    return done({
      verdict: 'skipped',
      problems: [gen.refused ?? gen.error ?? `model call returned HTTP ${gen.status}`],
      ...empty,
    });
  }

  const park = parkRequest(gen.text);
  if (park) return done({ verdict: 'park', problems: [park], ...empty });

  const read = readRepoFile(input.workDir);
  const v = validatePatch(gen.text, read);
  if (v.verdict !== 'ok') {
    const shape =
      v.verdict === 'malformed' ? answerProblem(gen.text, gen.usage?.output ?? null, null) : null;
    return done({
      verdict: v.verdict,
      problems: shape ? [shape, ...v.problems] : v.problems,
      ...empty,
    });
  }

  // Code that matches a test's exact inputs passes the gate without doing the work.
  const hits = specialCaseHits(v.changes, read, acceptanceSources(input.workDir));
  if (hits.length) {
    return done({
      verdict: 'malformed',
      problems: [
        ...hits.slice(0, 5).map((h) => `${h.path}: ${h.why}: ${h.line}`),
        'Implement the general behaviour the story describes, or answer PARK: <why> if it cannot be done.',
      ],
      ...empty,
    });
  }

  const deps: PrepareOut['dependencies'] = [];
  for (const d of v.addedDependencies) {
    const meta = await fetchPackageMeta(d.name, input.fetchImpl);
    const g = gatePackage(d, meta, input.now, input.gate ?? DEFAULT_GATE);
    deps.push({ name: d.name, range: d.range, ok: g.ok, reason: g.ok ? null : g.reason });
  }
  const badDeps = deps.filter((d) => !d.ok);
  if (badDeps.length) {
    return done({
      verdict: 'blocked',
      problems: badDeps.map((d) => `dependency ${d.name}@${d.range}: ${d.reason}`),
      ...empty,
      dependencies: deps,
    });
  }

  const clash = [...v.changes].flatMap(([p, c]) => (c === null ? [] : pathClash(input.workDir, p)));
  if (clash.length) return done({ verdict: 'malformed', problems: clash, ...empty });

  const changed: string[] = [];
  const deleted: string[] = [];
  for (const [path, content] of v.changes) {
    const abs = join(input.workDir, path);
    if (content === null) {
      if (existsSync(abs)) rmSync(abs);
      deleted.push(path);
    } else {
      writeText(abs, content);
      changed.push(path);
    }
  }

  let install = { ran: false, ok: true, log_excerpt: '' };
  if (!input.skipInstall && existsSync(join(input.workDir, 'package.json'))) {
    const hasLock = existsSync(join(input.workDir, 'package-lock.json'));
    const npm = (command: string) =>
      spawnSync('npm', [command, '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: input.workDir,
        encoding: 'utf8',
        timeout: 10 * 60_000,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '/tmp',
          npm_config_ignore_scripts: 'true',
        },
      });
    // `npm ci` refuses a lockfile that lags behind package.json, and it always lags once a story
    // has added a (gated) package: the model may not edit lockfiles. `npm install` then keeps the
    // locked versions and resolves only what is missing.
    let command = hasLock && !changed.includes('package.json') ? 'ci' : 'install';
    let r = npm(command);
    if (command === 'ci' && r.status !== 0) r = npm((command = 'install'));
    install = {
      ran: true,
      ok: r.status === 0,
      log_excerpt: `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-2000),
    };
    if (r.status !== 0) {
      return done({
        verdict: 'malformed',
        problems: [`npm ${command} failed (exit ${r.status})`],
        changed,
        deleted,
        dependencies: deps,
        install,
      });
    }
  }
  // The frozen tests run with vitest. Without it the run fails with a module-not-found trace that
  // tells the model nothing (seen live: gpt-oss wrote a package.json with no devDependencies).
  if (!input.skipInstall && !existsSync(join(input.workDir, 'node_modules/vitest/vitest.mjs'))) {
    return done({
      verdict: 'malformed',
      problems: [
        existsSync(join(input.workDir, 'package.json'))
          ? 'vitest is not installed: package.json must list "vitest" in devDependencies, because the acceptance tests run with it'
          : 'there is no package.json: create one that lists "vitest" in devDependencies, because the acceptance tests run with it',
      ],
      changed,
      deleted,
      dependencies: deps,
      install,
    });
  }
  // Tests run with node_modules read-only; give tools their cache folders, mounted writable.
  if (existsSync(join(input.workDir, 'node_modules')))
    for (const d of CACHE_DIRS) mkdirSync(join(input.workDir, d), { recursive: true });
  return done({ verdict: 'ok', problems: [], changed, deleted, dependencies: deps, install });
}

/** A file cannot be written where a folder is, nor inside something that is a file. */
function pathClash(workDir: string, path: string): string[] {
  const segs = path.split('/');
  for (let i = 1; i <= segs.length; i++) {
    const p = segs.slice(0, i).join('/');
    const st = lstatSync(join(workDir, p), { throwIfNoEntry: false });
    if (!st) return [];
    if (st.isSymbolicLink())
      return [`${path}: ${p} is a link, which patches may not write through`];
    if (i < segs.length && !st.isDirectory()) return [`${path}: ${p} is a file, not a folder`];
    if (i === segs.length && st.isDirectory()) return [`${path} is a folder, not a file`];
  }
  return [];
}

/** Every frozen acceptance test in the checkout, for the special-casing check. */
function acceptanceSources(workDir: string): string[] {
  const dir = join(workDir, 'tests', 'acceptance');
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 4) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && /\.[cm]?[jt]sx?$/.test(e.name) && statSync(p).size < 200_000)
        out.push(readFileSync(p, 'utf8'));
    }
  };
  walk(dir, 0);
  return out;
}
