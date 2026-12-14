import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_IMAGE } from '../src/stages/test.ts';

describe('the test image', () => {
  it('is glibc, like the runner that installs dependencies (musl breaks rollup)', () => {
    expect(TEST_IMAGE).not.toMatch(/alpine/);
  });

  it('is the image the workflow pulls before the network-less run', () => {
    const wf = readFileSync(
      join(__dirname, '../../../templates/workflows/simmer-tick.yml'),
      'utf8',
    );
    expect(wf).toContain(`docker pull ${TEST_IMAGE}`);
  });
});
