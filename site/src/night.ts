/**
 * One night, 22:00 to 07:00 IST, in a private repo with Groq and OpenRouter keys and the default
 * free_only policy. SIMULATED from the registry's published limits: not a recorded run. The page
 * says so above the timeline. Replace with a real run's log once one exists.
 */

export type Kind = 'pass' | 'fail' | 'block' | 'park' | 'wait' | 'quiet' | 'info' | 'report';

export interface NightEvent {
  at: string; // HH:MM IST
  kind: Kind;
  text: string;
  detail?: string;
}

export interface Hour {
  hour: string; // "22", "23", "00" ...
  /** Sky over a lit Indian city in December at this hour. Flat per band, hard edge between. */
  ground: string;
  ink: string;
  dim: string;
  events: NightEvent[];
}

export const NIGHT: Hour[] = [
  {
    hour: '22',
    ground: '#3b2b22',
    ink: '#f3e6d6',
    dim: '#b69c86',
    events: [
      {
        at: '22:04',
        kind: 'info',
        text: 'simmer start',
        detail:
          '14 stories planned. Estimate: 2 nights, 3 at worst. Low confidence: nothing measured yet.',
      },
      {
        at: '22:06',
        kind: 'pass',
        text: 'S01 project skeleton',
        detail: 'groq/openai/gpt-oss-20b, first try. Checkpoint commit on simmer/work.',
      },
      { at: '22:19', kind: 'pass', text: 'S02 notes table and migrations', detail: 'first try' },
      {
        at: '22:41',
        kind: 'fail',
        text: 'S03 create a note',
        detail: '2 of 5 acceptance tests failed. The failing output goes into the next prompt.',
      },
      { at: '22:47', kind: 'pass', text: 'S03 create a note', detail: 'passed on the retry' },
    ],
  },
  {
    hour: '23',
    ground: '#2a2128',
    ink: '#efe2e4',
    dim: '#a9939a',
    events: [
      { at: '23:08', kind: 'pass', text: 'S04 list and search notes' },
      { at: '23:31', kind: 'pass', text: 'S05 sign up and log in' },
      {
        at: '23:52',
        kind: 'block',
        text: 'S06 tried to write .github/workflows/ci.yml',
        detail:
          'Refused before anything ran. Generated code never touches workflows, dotfiles or the tests.',
      },
    ],
  },
  {
    hour: '00',
    ground: '#1b1a26',
    ink: '#e6e3f2',
    dim: '#9893b0',
    events: [
      {
        at: '00:10',
        kind: 'pass',
        text: 'S06 sessions',
        detail: 'moved up to openai/gpt-oss-120b, the stronger free model',
      },
      { at: '00:44', kind: 'pass', text: 'S07 edit and delete notes' },
    ],
  },
  {
    hour: '01',
    ground: '#14141e',
    ink: '#dcdbe8',
    dim: '#8a89a3',
    events: [
      {
        at: '01:12',
        kind: 'park',
        text: 'S08 parked',
        detail:
          'The model imported express-validate-plus. It does not exist on npm, so it is never installed. S09 does not depend on S08 and goes next.',
      },
      {
        at: '01:38',
        kind: 'wait',
        text: 'Every usable free model is out of quota',
        detail:
          'Groq: 2,00,000 tokens a day per model, all used. OpenRouter: 50 free requests a day, 50 used. Gemini is skipped because this repo is private and its free tier may train on inputs. Next reset: OpenRouter at 05:30 IST (midnight UTC). The workflow writes that down and exits.',
      },
    ],
  },
  {
    hour: '02',
    ground: '#0f1018',
    ink: '#d4d4e2',
    dim: '#7c7c95',
    events: [],
  },
  {
    hour: '03',
    ground: '#0c0d15',
    ink: '#d0d0de',
    dim: '#75758e',
    events: [
      {
        at: '03:07',
        kind: 'quiet',
        text: 'A scheduled run wakes, reads next_wake, exits in 9 seconds',
        detail: 'No sleeping inside a job, so the waiting costs no runner minutes.',
      },
    ],
  },
  {
    hour: '04',
    ground: '#0e1019',
    ink: '#d2d3e1',
    dim: '#7a7b94',
    events: [],
  },
  {
    hour: '05',
    ground: '#151a2b',
    ink: '#dde2f2',
    dim: '#8890ad',
    events: [
      {
        at: '05:31',
        kind: 'info',
        text: 'OpenRouter quota is back',
        detail:
          'The chain picks up where it stopped. State lives in git, not in a long-running job.',
      },
      {
        at: '05:40',
        kind: 'pass',
        text: 'S09 tags',
        detail: 'openrouter/google/gemma-4-31b-it:free',
      },
      {
        at: '05:58',
        kind: 'fail',
        text: 'S10 share a note by link',
        detail: 'failed on retry, failed on the stronger model',
      },
    ],
  },
  {
    hour: '06',
    ground: '#2a3550',
    ink: '#eef1f8',
    dim: '#a4afc8',
    events: [
      {
        at: '06:09',
        kind: 'info',
        text: 'S10 split into S10a and S10b',
        detail: 'Two smaller stories, the same frozen tests between them.',
      },
      { at: '06:27', kind: 'pass', text: 'S10a share links' },
      {
        at: '06:52',
        kind: 'quiet',
        text: 'Last tick of the night',
        detail: 'stop_before is 07:00, so nothing starts that could run into your morning.',
      },
    ],
  },
  {
    hour: '07',
    ground: '#b7c3d6',
    ink: '#141b29',
    dim: '#4a5770',
    events: [
      {
        at: '07:00',
        kind: 'report',
        text: '10 of 15 stories pass. Draft pull request opened. One push notification.',
        detail:
          'Not finished: S10b, S11, S12, S13. Parked: S08, which needs a package that does not exist. New estimate: 1 more night, 2 at worst, medium confidence after 21 attempts.',
      },
    ],
  },
];
