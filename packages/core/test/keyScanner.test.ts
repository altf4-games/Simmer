import { describe, expect, it } from 'vitest';
import { redactKeys, scanForKeys } from '../src/guards/keyScanner.ts';

// Fake keys assembled at runtime so this file itself never contains a key-shaped literal
// (the repository scanner would flag it).
const fake = (prefix: string, n = 40) =>
  prefix + 'A1b2C3d4E5'.repeat(Math.ceil(n / 10)).slice(0, n);

describe('pattern detection', () => {
  it.each([
    ['groq', fake('gsk_')],
    ['anthropic', fake('sk-ant-api03-')],
    ['openrouter', fake('sk-or-v1-')],
    ['google', fake('AIza', 35)],
    ['github', fake('ghp_', 36)],
    ['stripe_live', fake('sk_live_', 24)],
    ['claude_oauth', fake('sk-ant-oat01-')],
  ])('%s', (kind, key) => {
    const f = scanForKeys(`config: ${key}\n`);
    expect(f).toHaveLength(1);
    expect(f[0]?.kind).toBe(kind);
    expect(f[0]?.preview).not.toContain(key.slice(6));
  });

  it('ignores prose and placeholders', () => {
    expect(scanForKeys('set GROQ_API_KEY to your gsk_ key; sk- prefixes are common')).toEqual([]);
    expect(scanForKeys('<REDACTED_KEY>')).toEqual([]);
  });

  it('detects truncated forms (prefix + 12)', () => {
    expect(scanForKeys(fake('gsk_', 12))).toHaveLength(1);
  });

  it('detects a private key block', () => {
    expect(scanForKeys('-----BEGIN OPENSSH ' + 'PRIVATE KEY-----\nabc')).toHaveLength(1);
  });
});

describe('known secret values', () => {
  const secret = 'Zq9' + 'x'.repeat(10) + 'TOPSECRETVALUE' + '42abcdef';
  it('exact', () => {
    expect(scanForKeys(`leak ${secret}`, { knownSecrets: [secret] }).length).toBeGreaterThan(0);
  });
  it('base64', () => {
    expect(scanForKeys(`leak ${btoa(secret)}`, { knownSecrets: [secret] }).length).toBeGreaterThan(
      0,
    );
  });
  it('hex', () => {
    const hex = Array.from(secret, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    expect(scanForKeys(`leak ${hex}`, { knownSecrets: [secret] }).length).toBeGreaterThan(0);
  });
  it('truncated excerpt', () => {
    expect(
      scanForKeys(`leak ...${secret.slice(5, 30)}...`, { knownSecrets: [secret] }).length,
    ).toBeGreaterThan(0);
  });
  it('ignores very short values', () => {
    expect(scanForKeys('abc', { knownSecrets: ['abc'] })).toEqual([]);
  });
});

describe('base64-wrapped provider keys', () => {
  it('finds a key hidden in base64', () => {
    const hidden = btoa(`token=${fake('gsk_')}`);
    const f = scanForKeys(`payload ${hidden}`);
    expect(f.some((x) => x.detector === 'base64_pattern' && x.kind === 'groq')).toBe(true);
  });
});

describe('allowlist and redaction', () => {
  it('allows an exact fixture string', () => {
    const k = fake('sk_test_', 24);
    expect(scanForKeys(k, { allow: [k] })).toEqual([]);
  });
  it('redacts', () => {
    const k = fake('gsk_');
    expect(redactKeys(`a ${k} b`)).toBe('a <REDACTED> b');
  });
});
