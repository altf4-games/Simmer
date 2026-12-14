import { Command, Option } from 'commander';
import {
  BRAND,
  parseRegistry,
  RECIPE_FILE,
  registryWarnings,
  SHIPPED_REGISTRY,
} from '@simmer/core';
import { runAction } from './commands/action.ts';
import { runEta, runReport, runResume, runStart, runStop } from './commands/control.ts';
import { runLog, runRetry, runSkip, runStatus, runStory, runWatch } from './commands/dash.ts';
import { completionScript, runWelcome } from './commands/welcome.ts';
import { runDoctor } from './commands/doctor.ts';
import { runInit } from './commands/init.ts';
import { runPlanCommand } from './commands/plan.ts';
import { RECIPE_HELP, runRecipe } from './commands/recipe.ts';
import { runLocal } from './commands/run.ts';
import { App, canRunApp } from './tui/app.ts';
import { c, CliError, hint } from './ui.ts';
import { VERSION } from './version.ts';

export function buildProgram(): Command {
  const program = new Command()
    .name(BRAND.bin)
    .version(VERSION)
    .description(
      `${BRAND.pitch}\n\nRuns in your own GitHub repo, with your own keys. Free tiers by default.`,
    )
    .showHelpAfterError()
    .action(async () => {
      if (canRunApp()) await new App().run();
      else runWelcome();
    });

  program
    .command('init')
    .description('add the tick workflow and a config file to this repo')
    .addOption(
      new Option('--visibility <v>', 'repo visibility, if gh cannot tell').choices([
        'public',
        'private',
      ]),
    )
    .option('--timezone <tz>', 'IANA time zone for the night schedule')
    .option('--force', 'rewrite files that already exist')
    .action((o: { visibility?: 'public' | 'private'; timezone?: string; force?: boolean }) =>
      runInit(o),
    );

  program
    .command('doctor')
    .description('check config, workflow pins, repo settings and secrets')
    .action(() => {
      const r = runDoctor({});
      if (r.failures) process.exitCode = 1;
    });

  program
    .command('plan')
    .argument('[request...]', `what to build, in plain words (omit to read ${RECIPE_FILE})`)
    .description(
      `scope the request or ${RECIPE_FILE}, write a spec, stories and frozen acceptance tests`,
    )
    .option('-a, --answer <text...>', 'answers to the scoping questions (skips the prompt)')
    .option('-y, --yes', 'no questions; replace an existing plan')
    .option('--recipe <file>', `plan from this recipe file instead of ${RECIPE_FILE}`)
    .option('--max-stories <n>', 'story limit', (v) => Number.parseInt(v, 10))
    .option('--dry-run', 'show the plan without writing it')
    .action(
      (
        words: string[],
        o: {
          answer?: string[];
          yes?: boolean;
          maxStories?: number;
          dryRun?: boolean;
          recipe?: string;
        },
      ) => runPlanCommand(words.join(' '), o),
    );

  program
    .command('recipe')
    .description(`write or check ${RECIPE_FILE}, the project brief that plan reads`)
    .option('--check', 'show how the planner will read it')
    .option('--example [name]', 'start from an example (no name lists them)')
    .option('--force', 'overwrite an existing file')
    .option('--file <path>', `another file instead of ${RECIPE_FILE}`)
    .addHelpText('after', `\n${RECIPE_HELP}`)
    .action((o: { check?: boolean; example?: string | true; force?: boolean; file?: string }) =>
      runRecipe({ ...o, example: o.example === true ? '' : o.example }),
    );

  program
    .command('eta')
    .description('estimate how many nights (and dollars) are left')
    .action(() => runEta({}));
  program
    .command('start')
    .description('approve the plan and start the first tick')
    .option('--no-dispatch', 'do not start a tick now')
    .action((o: { dispatch: boolean }) => runStart({ noDispatch: !o.dispatch }));
  program
    .command('status')
    .description('progress, quota, estimate and anything that needs you')
    .option('--json', 'machine-readable output')
    .action((o: { json?: boolean }) => runStatus({ json: o.json }));
  program
    .command('watch')
    .description('live dashboard (q to quit)')
    .option(
      '--refresh <seconds>',
      'how often to fetch state from GitHub',
      (v) => Number.parseInt(v, 10),
      60,
    )
    .action((o: { refresh: number }) => runWatch({ refreshSeconds: o.refresh }));
  program
    .command('log')
    .description('what happened, in order: attempts, passes, waits, notes')
    .option('-n, --limit <n>', 'last n events', (v) => Number.parseInt(v, 10), 200)
    .option('--json', 'machine-readable output')
    .action((o: { limit: number; json?: boolean }) => runLog(o));
  program
    .command('story')
    .argument('<id>', 'story id, e.g. S07 or 7')
    .description('one story: tests, attempts, last failure')
    .action((id: string) => runStory({ id }));
  program
    .command('retry')
    .argument('<id>', 'story id')
    .description('put a parked story back in the queue (the ladder starts again)')
    .action((id: string) => runRetry({ id }));
  program
    .command('skip')
    .argument('<id>', 'story id')
    .option('-r, --reason <text>')
    .description('park a story by hand; independent stories continue')
    .action((id: string, o: { reason?: string }) => runSkip({ id, reason: o.reason }));
  program
    .command('completion')
    .argument('<shell>', 'bash | zsh | fish')
    .description('print a shell completion script')
    .action((shell: string) => {
      process.stdout.write(completionScript(shell, program));
    });
  program
    .command('report')
    .description('print the morning report')
    .action(() => runReport({}));
  program
    .command('stop')
    .description('kill switch: halt at the next tick')
    .option('-r, --reason <text>')
    .action((o: { reason?: string }) => runStop(o));
  program
    .command('resume')
    .description('clear the kill switch and continue')
    .action(() => runResume({}));

  program
    .command('run')
    .description('run ticks on this machine instead of GitHub Actions')
    .requiredOption('--local', 'confirm: run here, with keys from the shell or .env')
    .option('--max-ticks <n>', 'stop after n ticks', (v) => Number.parseInt(v, 10))
    .option('--no-wait', 'exit instead of sleeping until a quota reset')
    .addOption(new Option('--events', 'stream JSON events (used by the app)').hideHelp())
    .action((o: { maxTicks?: number; wait: boolean; events?: boolean }) =>
      runLocal({ maxTicks: o.maxTicks, noWait: !o.wait, events: o.events }),
    );

  const registry = program.command('registry').description('the built-in provider registry');
  registry
    .command('list')
    .description('providers, their kind and when their limits were last verified')
    .action(() => {
      const reg = parseRegistry(SHIPPED_REGISTRY);
      for (const p of reg) {
        const routable = p.routable ? '' : c.dim(' (not routed)');
        console.log(
          `${p.id.padEnd(12)} ${p.kind.padEnd(19)} verified ${p.verified.date} (${p.verified.confidence})${routable}`,
        );
        for (const m of p.models) console.log(c.dim(`    ${m.id}`));
      }
      for (const w of registryWarnings(reg, { now: Date.now() }))
        console.log(c.yellow(`warn  ${w.message}`));
    });
  registry
    .command('show')
    .description(
      'print the built-in registry YAML (copy entries into simmer/providers.yml to override)',
    )
    .action(() => {
      process.stdout.write(SHIPPED_REGISTRY);
    });

  program
    .command('action', { hidden: true })
    .argument('<stage>', 'plan | generate | prepare | test | publish | scan')
    .argument('[dir]', 'directory to scan (scan only)')
    .description('workflow entry points (used by simmer-tick.yml)')
    .option('--config <dir>')
    .option('--state <dir>')
    .option('--work <dir>')
    .option('--out <dir>', 'artifact directory', 'out')
    .option('--run <id>')
    .option('--repo <owner/name>')
    .option('--default-branch <name>')
    .action(
      async (
        stage: string,
        dir: string | undefined,
        o: {
          config?: string;
          state?: string;
          work?: string;
          out: string;
          run?: string;
          repo?: string;
          defaultBranch?: string;
        },
      ) => {
        process.exitCode = await runAction(stage, stage === 'scan' && dir ? { ...o, out: dir } : o);
      },
    );

  return program;
}

export async function main(argv = process.argv): Promise<void> {
  try {
    await buildProgram().parseAsync(argv);
  } catch (e) {
    if (e instanceof CliError) {
      console.error(`${c.red('error')} ${e.message}`);
      if (e.hint) hint(e.hint);
      process.exitCode = e.exitCode;
      return;
    }
    const err = e as Error;
    console.error(`${c.red('error')} ${err.message}`);
    if (process.env[`${BRAND.envPrefix}DEBUG`]) console.error(err.stack);
    process.exitCode = 1;
  }
}
