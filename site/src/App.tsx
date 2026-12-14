import { type Hour, type Kind, NIGHT } from './night.ts';
import { FREE_ROWS } from './registry.ts';
import { Terminal } from './Terminal.tsx';

const REPO = 'https://github.com/altf4-games/Simmer';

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

function Band({ h, first }: { h: Hour; first: boolean }) {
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
        {first && (
          <header className="pitch">
            <h1>
              Stop babysitting rate limits. Give it a task tonight; wake up to green tests and an
              honest account of what is not finished.
            </h1>
            <p className="lede">
              Simmer builds small projects in your own GitHub repo on free LLM tiers. When every
              free model is out of quota it writes down the next reset, exits, and picks up again
              when the quota comes back.
            </p>
            <pre className="cmd">
              <code>npx simmer-cli init</code>
            </pre>
            <p className="aside">
              The night below is simulated from the published free-tier limits, for a private repo
              with Groq and OpenRouter keys. It is not a recorded run.
            </p>
          </header>
        )}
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

export function App() {
  return (
    <main>
      {NIGHT.map((h, i) => (
        <Band key={h.hour} h={h} first={i === 0} />
      ))}

      <section className="day">
        <div className="hour hour--day" aria-hidden="true">
          07<span>:00</span>
        </div>
        <div className="col">
          <h2>What the terminal says when you wake up</h2>
          <p>
            Type <code>simmer</code> with nothing after it. Green ticks are stories whose frozen
            tests pass and are committed. The diamond is a story the tool gave up on, with the
            reason. The quota bars come from the rate-limit headers the providers sent back, not
            from the documentation.
          </p>
          <Terminal />

          <h2>Set it up once</h2>
          <p>
            You need a GitHub repo you own and one API key per provider, made just for Simmer so a
            leak stays small. Free keys from Groq and OpenRouter need no card.
          </p>
          <pre className="cmd cmd--day">
            <code>
              {`npx simmer-cli init
gh secret set GROQ_API_KEY
gh secret set OPENROUTER_API_KEY
npx simmer-cli doctor
npx simmer-cli plan "a notes app with sharing links"
npx simmer-cli start`}
            </code>
          </pre>
          <p>
            <code>plan</code> cuts the request down to what can be built and tested, writes the
            acceptance tests first, and shows you the scope before anything runs. Ask for a clone of
            a named product and it plans an original one instead. <code>start</code> prints the
            estimate as a range with a confidence label. Then you go to sleep.
          </p>

          <h2>Say what you mean in RECIPE.md</h2>
          <p>
            One line is enough to start. A recipe is better: a short file in your repo with what to
            build, what done looks like, what never to build and the stack. The planner turns the
            &ldquo;done means&rdquo; lines into the frozen tests, and the notes go out with every
            story. <code>simmer recipe --example wordcount-cli</code> writes this one:
          </p>
          <pre className="file">
            <code>{RECIPE}</code>
          </pre>
          <p>
            Write it yourself, and keep it short. A study of agent context files found that files
            written by a model made agents worse at the task.
          </p>

          <h2>The limits it plans around</h2>
          <p>
            Read from the same{' '}
            <a href={`${REPO}/blob/main/registry/providers.yml`}>registry file</a> the tool uses.
            These are starting guesses with a date on them; Simmer corrects them from the headers
            and 429s it sees.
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

          <h2>The first real night</h2>
          <p>
            The night at the top of this page is simulated. This one happened. On 13 December 2026
            Simmer ran on a laptop with only a free Groq key and built the recipe above. In 35
            minutes it ran 81 ticks and made 51 model calls, about 229,000 tokens between three
            models, and paid nothing. It waited out the 8,000-tokens-a-minute limit about once a
            minute, then hit its own cap of 80 ticks a night and stopped.
          </p>
          <p>
            Three of the seven stories passed: the project skeleton, the counting logic and reading
            from standard input. The other four did not. One model answered that the story was too
            big for one edit and asked to park it. For the single-file story, the models printed the
            file path as it was given, the way <code>wc</code> does, and the frozen test expected
            only the file name. The test was wrong, and no model can change a frozen test, so that
            one needs a person. The run also showed where Simmer itself fell short, from a missing
            cache folder to answers in a patch format it could not read yet. All of that was fixed
            the same night.
          </p>

          <p>
            Simmer now looks for that pattern. On the next try the planner wrote a test that
            expected 27 characters for <code>'hello world\nthis is a test'</code>, which has 26. Two
            models both returned 26. After three attempts the story was parked with the failing line
            and the words &ldquo;the test may be wrong&rdquo;, instead of being split into smaller
            stories that would have failed the same way.
          </p>

          <h2>What it will not do</h2>
          <p>
            It will not spend money unless you set a policy that allows it and a hard cap; the cap
            is checked in code before every paid call, not left to the model. It will not touch your
            default branch: everything lands on <code>simmer/work</code> and a draft pull request.
            The job that holds a key never runs generated code, and the job that runs the tests has
            no secrets and no network.
          </p>
          <p>
            It will not stretch quota with extra accounts, and it does not run anything on a server
            of ours. It is not for production apps or for other people&rsquo;s assignments. The
            morning report says which parts were written with AI help.
          </p>

          <h2>If you already pay for Claude</h2>
          <p>
            An Anthropic API key with a spend cap works the same way as the free tiers, with the
            rate-limit headers read on every call. Claude Code on your own subscription can run on
            your own machine with <code>simmer run --local</code>; Simmer only starts the{' '}
            <code>claude</code> you installed and never reads its login. Whether heavy unattended
            use fits the plan&rsquo;s &ldquo;ordinary, individual usage&rdquo; is not settled, so
            the docs say so plainly.
          </p>
        </div>
      </section>

      <footer className="foot">
        <a href={REPO}>Source on GitHub</a>
        <span>MIT licence</span>
        <a href={`${REPO}/blob/main/docs/threat-model.md`}>Threat model</a>
      </footer>
    </main>
  );
}
