import { Config } from '../src/config.ts';
import type { Story } from '../src/stories.ts';

export function story(id: string, over: Partial<Story> = {}): Story {
  return {
    id,
    title: `Story ${id}`,
    description: '',
    depends_on: [],
    acceptance: [`tests/acceptance/${id}.test.ts`],
    size_class: 'S',
    status: 'pending',
    attempts: [],
    parent: null,
    park_reason: null,
    retry_from: 0,
    touches: [],
    ...over,
  };
}

/** Tests were written with private code on; they set it explicitly now that the default is off. */
export function config(over: Record<string, unknown> = {}): Config {
  return Config.parse({ privacy: { private_code: true }, ...over });
}

export function failed(
  model: string,
  rung: Story['attempts'][number]['rung'],
  tokens = 1000,
): Story['attempts'][number] {
  return {
    run: 'r1',
    model,
    rung,
    tokens_in: tokens,
    tokens_out: 100,
    usd: 0,
    result: 'fail',
    tests_failed: ['x'],
    failure_excerpt: 'boom',
    error_kind: null,
    commit: null,
  };
}
