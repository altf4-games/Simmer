import { useState } from 'react';
import cli from '../../packages/cli/package.json';
import { type Hour, type Kind, NIGHT } from './night.ts';
import { FREE_ROWS } from './registry.ts';
import { Terminal } from './Terminal.tsx';

const REPO = 'https://github.com/altf4-games/Simmer';
const DOCS = `${REPO}/blob/main/docs`;
const NPM = 'https://www.npmjs.com/package/simmer-cli';
const VERSION = cli.version;

const RECIPE = `# Word count CLI

## What to build
A command-line tool like wc: counts lines, words and characters in files
or standard input, and prints a total when given more than one file.

## Do not build
- A database, an HTTP API or a UI
- Any runtime dependency

## Done means
- \`wc hello.txt\` on "hello world\\n" prints "1 2 12 hello.txt"
- \`wc missing.txt\` prints an error to stderr and exits 1

## Notes for the builder
Put counting in src/count.ts as a pure function on strings.`;

const LABEL: Record<Kind, string> = {
  pass: 'passed',
  fail: 'failed',
  block: 'blocked',
  park: 'parked',
  wait: 'waiting',
  quiet: '',
  info: '',
  report: 'report',
};

/** Hours between the 01:38 stop and the 05:31 restart carry the waiting rule. */
const WAITING = new Set(['02', '03', '04']);

function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="mark">
      <rect width="32" height="16" rx="0" fill="#c9875a" />
      <rect y="16" width="32" height="8" fill="#2a2a44" />
      <rect y="24" width="32" height="8" fill="#b7c3d6" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

function Copy({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy">
      <span className="copy-prompt" aria-hidden="true">
        $
      </span>
      <code>{label ?? text}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1600);
          });
        }}
        aria-label={`Copy ${text}`}
      >
        {done ? 'copied' : 'copy'}
      </button>
    </div>
  );
}

function Nav() {
  const [open, setOpen] = useState(false);
  const links = [
    ['#how', 'How it works'],
    ['#start', 'Get started'],
    ['#limits', 'Limits'],
    ['#safety', 'Safety'],
    ['#faq', 'FAQ'],
    [`${DOCS}/getting-started.md`, 'Docs'],
  ] as const;
  return (
    <nav className="nav" aria-label="Main">
      <div className="nav-in">
        <a className="brand" href="#top">
          <Mark />
          <span>simmer</span>
          <span className="ver">v{VERSION}</span>
        </a>
        <ul className={open ? 'nav-links nav-links--open' : 'nav-links'}>
          {links.map(([href, text]) => (
            <li key={href}>
              <a href={href} onClick={() => setOpen(false)}>
                {text}
              </a>
            </li>
          ))}
        </ul>
        <div className="nav-end">
          <a className="btn btn--ghost" href={REPO}>
            <GitHubIcon />
            <span>GitHub</span>
          </a>
          <button
            type="button"
            className="menu"
            aria-expanded={open}
            aria-label="Menu"
            onClick={() => setOpen(!open)}
          >
            <span />
            <span />
          </button>
        </div>
      </div>
    </nav>
  );
}

function Hero() {
  return (
    <header className="hero" id="top">
      <div className="hero-in">
        <div className="hero-text">
          <p className="eyebrow">
            <span className="dot" /> Open source · MIT · runs on free LLM tiers
          </p>
          <h1>
            Give it a task tonight. <em>Wake up to green tests.</em>
          </h1>
          <p className="lede">
            Simmer builds small projects in your own repo, one tested story at a time. When every
            free model is out of quota it waits for the reset instead of failing, and in the morning
            it tells you honestly what is not finished.
          </p>
          <Copy text="npx simmer-cli" />
          <div className="ctas">
            <a className="btn btn--solid" href="#start">
              Get started
            </a>
            <a className="btn btn--ghost" href="#how">
              How it works
            </a>
          </div>
          <p className="fine">
            Node 22 and a free <a href="https://console.groq.com">Groq key</a> are all you need. No
            card, no account with us.
          </p>
        </div>
        <figure className="window">
          <div className="window-bar" aria-hidden="true">
            <i />
            <i />
            <i />
            <span>~/csv2json — simmer</span>
          </div>
          <img
            src="/shots/app-build.png"
            alt="The Simmer app building a CSV to JSON tool: three of six stories passed, with one-minute waits for Groq's per-minute token limit in between"
            width="1836"
            height="1472"
          />
        </figure>
      </div>
      <ul className="facts">
        <li>
          <b>Free by default</b>
          <span>Never spends money unless you set a policy and a hard cap.</span>
        </li>
        <li>
          <b>Your repo, your keys</b>
          <span>Runs on your laptop or your own GitHub Actions. No server of ours.</span>
        </li>
        <li>
          <b>Tests first, then frozen</b>
          <span>The model can never edit the tests it is judged by.</span>
        </li>
        <li>
          <b>An honest ETA</b>
          <span>A range with a confidence label, corrected after every attempt.</span>
        </li>
      </ul>
    </header>
  );
}

const STEPS = [
  {
    n: '01',
    t: 'Scope it',
    d: 'Say what you want in one line, or in a short RECIPE.md. A model cuts it to a first version that can be built and tested, and asks at most three questions.',
  },
  {
    n: '02',
    t: 'Freeze the tests',
    d: 'Every story gets its acceptance tests written first. Then they are frozen: nothing that writes code can touch them.',
  },
  {
    n: '03',
    t: 'Build story by story',
    d: 'Each attempt is a fresh call with the story, a map of the repo and the last failure. Tests run with no network and no secrets.',
  },
  {
    n: '04',
    t: 'Wait out the limits',
    d: 'A ledger tracks every rate limit and daily quota. When all are used up, Simmer sleeps until the earliest reset and carries on.',
  },
  {
    n: '05',
    t: 'Read the morning report',
    d: 'Passing stories are commits on simmer/work and a draft PR. What did not pass is parked with a reason, never dropped.',
  },
];

function How() {
  return (
    <section className="how" id="how">
      <div className="wrap">
        <p className="kicker">How it works</p>
        <h2>A slow loop that does not give up at the first 429.</h2>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="step-n">{s.n}</span>
              <h3>{s.t}</h3>
              <p>{s.d}</p>
            </li>
          ))}
        </ol>
        <div className="shots">
          <figure>
            <img
              src="/shots/app-plan.png"
              alt="Planning a CSV to JSON tool: three questions answered with their defaults, warnings about test files the planner had to fix, then five stories with sizes and dependencies"
              loading="lazy"
              width="1836"
              height="1472"
            />
            <figcaption>
              Planning: questions about this project, then stories with frozen tests.
            </figcaption>
          </figure>
          <figure>
            <img
              src="/shots/app-commands.png"
              alt="The slash-command menu: run, stop, plan, start, status, story, log and eta"
              loading="lazy"
              width="1836"
              height="1472"
            />
            <figcaption>
              Type <code>/</code> for every command. Leave with Ctrl-C; the build keeps going.
            </figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}

function Band({ h }: { h: Hour }) {
  const empty = h.events.length === 0;
  return (
    <section
      className={`band${empty ? ' band--empty' : ''}${WAITING.has(h.hour) ? ' band--waiting' : ''}`}
      style={{ '--ground': h.ground, '--ink': h.ink, '--dim': h.dim } as React.CSSProperties}
      aria-label={`${h.hour}:00`}
    >
      <div className="hour" aria-hidden="true">
        {h.hour}
        <span>:00</span>
      </div>
      <div className="events">
        {WAITING.has(h.hour) && empty && <p className="waiting-note">waiting for 05:30 IST</p>}
        <ol>
          {h.events.map((e) => (
            <li key={e.at + e.text} className={`ev ev--${e.kind}`}>
              <time>{e.at}</time>
              <div>
                <p className="ev-title">
                  {LABEL[e.kind] && <span className="tag">{LABEL[e.kind]}</span>}
                  {e.text}
                </p>
                {e.detail && <p className="ev-detail">{e.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Night() {
  return (
    <div id="night">
      <div className="night-intro" style={{ '--ground': NIGHT[0]!.ground } as React.CSSProperties}>
        <div className="wrap">
          <p className="kicker">One night, hour by hour</p>
          <h2>22:00 to 07:00, on two free keys.</h2>
          <p>
            Simulated from the published free-tier limits, for a private repo with Groq and
            OpenRouter keys. It is not a recorded run; the real ones are further down.
          </p>
        </div>
      </div>
      {NIGHT.map((h) => (
        <Band key={h.hour} h={h} />
      ))}
    </div>
  );
}

const FAQ: [string, React.ReactNode][] = [
  [
    'Is it really free?',
    <>
      The default policy is <code>free_only</code>: Simmer never calls a paid API unless you change
      it and set a hard cap. On your laptop nothing else costs money. On GitHub, Actions minutes are
      free for public repos; private repos use your monthly allowance.
    </>,
  ],
  [
    'Which keys do I need?',
    <>
      One free Groq key is enough to start. An OpenRouter key adds free models with their own daily
      allowance. Keys come from your shell or a <code>.env</code> file in the repo (keep it out of
      git), or from repo secrets on GitHub. Make a key just for Simmer, so a leak stays small.
    </>,
  ],
  [
    'What can it build well?',
    <>
      Small, new projects with clear tests: command-line tools, small APIs, small web apps, simple
      games. It is for side projects, portfolios and hackathon scaffolds, not production systems,
      and not for doing someone else&rsquo;s assignment.
    </>,
  ],
  [
    'What happens when a story cannot be done?',
    <>
      It goes up a ladder: retry with the failing output, a stronger model, a split into smaller
      stories, and finally <em>parked</em> with the reason. Stories that do not depend on it carry
      on. If two different models fail the same test the same way, the story is parked as &ldquo;the
      test may be wrong&rdquo;, because sometimes it is.
    </>,
  ],
  [
    'Can I close the terminal while it builds?',
    <>
      Yes. Leave the app with Ctrl-C twice and the build keeps running in the background. Run{' '}
      <code>simmer</code> in the same folder to see what it did and follow it live;{' '}
      <code>simmer stop</code> stops it after the current step.
    </>,
  ],
  [
    'Will it touch my main branch or my secrets?',
    <>
      No. Code lands on <code>simmer/work</code> and a draft pull request. Patches are text, checked
      against a path allowlist: workflows, dotfiles and the frozen tests are out of reach. The job
      that holds a key never runs generated code, and the tests run with no network and no secrets.
    </>,
  ],
  [
    'Does my code go to providers that train on it?',
    <>
      It can: by default Simmer uses every free tier you have a key for, and some (OpenRouter
      routes, Gemini&apos;s free tier) may train on inputs. Set <code>private_code: true</code> and
      it only routes to providers whose terms say they do not train on your code.
    </>,
  ],
  [
    'Does it work with Claude?',
    <>
      An Anthropic API key with a spend cap works like any other provider and is the recommended
      way. Claude Code on your own subscription can run locally; Simmer starts the{' '}
      <code>claude</code> you installed and never reads its login. See{' '}
      <a href={`${DOCS}/claude.md`}>docs/claude.md</a> before turning it on.
    </>,
  ],
];

function Morning() {
  return (
    <section className="day">
      <div className="day-head wrap">
        <div className="hour hour--day" aria-hidden="true">
          07<span>:00</span>
        </div>
        <div>
          <p className="kicker">Morning</p>
          <h2>What the terminal says when you wake up</h2>
          <p>
            Type <code>simmer</code> with nothing after it. Green ticks are stories whose frozen
            tests pass and are committed. The diamond is a story it gave up on, with the reason. The
            quota bars come from the rate-limit headers the providers sent back.
          </p>
        </div>
      </div>
      <div className="wrap">
        <Terminal />
      </div>

      <div className="wrap" id="start">
        <p className="kicker">Get started</p>
        <h2>Two ways to run it</h2>
        <div className="paths">
          <article>
            <h3>On your machine</h3>
            <p>The quickest way to see it work. Any git repo, even an empty one.</p>
            <pre className="cmd">
              <code>{`mkdir my-idea && cd my-idea && git init
echo "GROQ_API_KEY=gsk_..." > .env
echo ".env" > .gitignore
npx simmer-cli`}</code>
            </pre>
            <p>Then, inside the app:</p>
            <ol className="mini">
              <li>
                <code>/init</code> sets the repo up.
              </li>
              <li>Type what you want built, in plain words, and answer up to three questions.</li>
              <li>
                <code>/start</code> approves the plan, <code>/run</code> builds it.
              </li>
            </ol>
          </article>
          <article>
            <h3>Overnight on GitHub Actions</h3>
            <p>
              The same build in your own repo, waking itself when quota comes back. Ends in a draft
              PR.
            </p>
            <pre className="cmd">
              <code>{`npx simmer-cli init
gh secret set GROQ_API_KEY
gh secret set OPENROUTER_API_KEY
npx simmer-cli doctor
npx simmer-cli plan "a notes app with sharing links"
npx simmer-cli start`}</code>
            </pre>
            <p>
              <code>doctor</code> checks pins, permissions and secrets. <code>start</code> prints
              the estimate as a range with a confidence label, then you go to sleep.
            </p>
          </article>
        </div>
      </div>

      <div className="wrap split">
        <div>
          <p className="kicker">Recipes</p>
          <h2>Say what you mean in RECIPE.md</h2>
          <p>
            One line is enough to start. A recipe is better: what to build, what done looks like,
            what never to build and the stack. The &ldquo;done means&rdquo; lines become the frozen
            tests, and the notes go out with every story.
          </p>
          <p>
            Write it yourself and keep it short. Context files written by a model tend to make
            agents worse, not better. <code>simmer recipe --example wordcount-cli</code> writes this
            one.
          </p>
        </div>
        <pre className="file">
          <code>{RECIPE}</code>
        </pre>
      </div>

      <div className="wrap" id="limits">
        <p className="kicker">Limits</p>
        <h2>The free tiers it plans around</h2>
        <p>
          Read at build time from the same{' '}
          <a href={`${REPO}/blob/main/registry/providers.yml`}>registry file</a> the tool uses.
          These are starting guesses with a date on them; Simmer corrects them from the headers and
          429s it sees.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Provider</th>
                <th scope="col">Free allowance</th>
                <th scope="col">Resets</th>
                <th scope="col">Trains on your code</th>
                <th scope="col">Checked</th>
              </tr>
            </thead>
            <tbody>
              {FREE_ROWS.map((r) => (
                <tr key={r.name} className={r.routed ? '' : 'off'}>
                  <th scope="row">
                    {r.name}
                    {!r.routed && <span className="off-note">not used</span>}
                  </th>
                  <td>{r.daily}</td>
                  <td>{r.resetIst}</td>
                  <td>{r.trains}</td>
                  <td>{r.verified}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="wrap">
        <p className="kicker">Real runs</p>
        <h2>What the first real nights showed</h2>
        <div className="prose-cols">
          <p>
            On 13 December 2026 Simmer ran on a laptop with only a free Groq key and built the
            recipe above. In 35 minutes it made 51 model calls, about 229,000 tokens between three
            models, and paid nothing. It waited out the 8,000-tokens-a-minute limit about once a
            minute, then hit its own cap of 80 ticks a night and stopped. Three of seven stories
            passed.
          </p>
          <p>
            The failures were the useful part. A frozen test expected only the file name for a full
            path; another expected 27 characters for a 26-character string. No model can change a
            frozen test, so Simmer now spots the pattern and parks such stories as &ldquo;the test
            may be wrong&rdquo; instead of burning quota on them. Every fix from those nights has a
            test.
          </p>
        </div>
      </div>

      <div className="wrap" id="safety">
        <p className="kicker">Safety</p>
        <h2>Built so a bad model answer cannot hurt you</h2>
        <ul className="cards">
          <li>
            <h3>Three-job split</h3>
            <p>
              The job with a key never runs generated code. The job that runs tests has no secrets
              and no network. Only the publish job can write, and only to Simmer&rsquo;s branches.
            </p>
          </li>
          <li>
            <h3>Patches are data</h3>
            <p>
              Every path is checked against an allowlist. Workflows, dotfiles, lockfiles and the
              frozen tests are out of reach. Hallucinated packages park the story.
            </p>
          </li>
          <li>
            <h3>Key scanner</h3>
            <p>
              Logs, artifacts and patches are scanned for anything that looks like a key, including
              base64 and cut-off forms. A hit stops the run.
            </p>
          </li>
          <li>
            <h3>Money caps in code</h3>
            <p>
              If you allow paid models, the worst-case cost of each call is checked against every
              budget before it is made. A model saying &ldquo;keep going&rdquo; changes nothing.
            </p>
          </li>
        </ul>
        <p className="more">
          More in the <a href={`${DOCS}/threat-model.md`}>threat model</a>.
        </p>
      </div>

      <div className="wrap" id="faq">
        <p className="kicker">FAQ</p>
        <h2>Questions people ask first</h2>
        <div className="faq">
          {FAQ.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </div>

      <div className="wrap cta-end">
        <h2>Put something on low heat tonight.</h2>
        <Copy text="npx simmer-cli" />
        <p>
          <a href={REPO}>Star it on GitHub</a> · <a href={NPM}>npm</a> ·{' '}
          <a href={`${REPO}/issues`}>Report an issue</a>
        </p>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot-grid">
        <div className="foot-brand">
          <a className="brand" href="#top">
            <Mark />
            <span>simmer</span>
          </a>
          <p>
            Overnight builds on free LLM tiers that wait out every rate limit. Open source, MIT
            licence.
          </p>
        </div>
        <div>
          <h4>Product</h4>
          <ul>
            <li>
              <a href="#how">How it works</a>
            </li>
            <li>
              <a href="#start">Get started</a>
            </li>
            <li>
              <a href="#limits">Free-tier limits</a>
            </li>
            <li>
              <a href="#faq">FAQ</a>
            </li>
          </ul>
        </div>
        <div>
          <h4>Docs</h4>
          <ul>
            <li>
              <a href={`${DOCS}/getting-started.md`}>Getting started</a>
            </li>
            <li>
              <a href={`${DOCS}/configuration.md`}>Configuration</a>
            </li>
            <li>
              <a href={`${DOCS}/recipes.md`}>Recipes</a>
            </li>
            <li>
              <a href={`${DOCS}/claude.md`}>Using Claude</a>
            </li>
            <li>
              <a href={`${DOCS}/threat-model.md`}>Threat model</a>
            </li>
          </ul>
        </div>
        <div>
          <h4>Project</h4>
          <ul>
            <li>
              <a href={REPO}>GitHub</a>
            </li>
            <li>
              <a href={NPM}>npm: simmer-cli</a>
            </li>
            <li>
              <a href={`${REPO}/issues`}>Issues</a>
            </li>
            <li>
              <a href={`${REPO}/blob/main/LICENSE`}>MIT licence</a>
            </li>
          </ul>
        </div>
      </div>
      <div className="wrap foot-base">
        <span>v{VERSION}</span>
        <span>Not affiliated with any LLM provider. Your keys stay in your repo.</span>
      </div>
    </footer>
  );
}

export function App() {
  return (
    <>
      <a className="skip" href="#how">
        Skip to content
      </a>
      <Nav />
      <main>
        <Hero />
        <How />
        <Night />
        <Morning />
      </main>
      <Footer />
    </>
  );
}
