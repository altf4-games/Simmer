/**
 * Live capture of rate-limit headers, model lists and error bodies, sanitized into
 * fixtures/headers/<provider>/. Manual tool: never run in CI (free quota is scarce).
 *
 *   node bench/capture-headers.ts [groq] [gemini] [openrouter]
 *
 * Reads keys from the environment or ./.env. Never prints a key. Makes at most a handful of
 * tiny requests per provider (max_tokens 8).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;

function loadDotEnv(): void {
  const p = join(ROOT, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/.exec(line);
    if (m && m[1] && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
loadDotEnv();

const KEEP_HEADER =
  /^(x-ratelimit-|anthropic-ratelimit-|retry-after$|content-type$|x-should-retry$)/i;
const SECRETS = ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY']
  .map((k) => process.env[k])
  .filter((v): v is string => !!v);

function scrub(text: string): string {
  let out = text;
  for (const s of SECRETS) out = out.split(s).join('<REDACTED_KEY>');
  return out
    .replace(/\b(org|proj|user|req|chatcmpl|gen)[-_][A-Za-z0-9-]{6,}\b/g, '$1_<ID>')
    .replace(/"id"\s*:\s*"[^"]+"/g, '"id":"<ID>"')
    .replace(/"label"\s*:\s*"[^"]*"/g, '"label":"<REDACTED_LABEL>"')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<UUID>');
}

interface Capture {
  provider: string;
  name: string;
  captured_at: string;
  request: { method: string; url: string; note: string };
  status: number;
  headers: Record<string, string>;
  body_excerpt: string;
}

async function capture(
  provider: string,
  name: string,
  url: string,
  init: RequestInit & { note: string },
): Promise<Capture> {
  const res = await fetch(url, init);
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (KEEP_HEADER.test(k)) headers[k.toLowerCase()] = v;
  });
  const body = await res.text();
  if (name.endsWith('models') && res.ok) {
    try {
      const j = JSON.parse(body) as {
        data?: Record<string, unknown>[];
        models?: Record<string, unknown>[];
      };
      const list = (j.data ?? j.models ?? []).map((m) => {
        const pick: Record<string, unknown> = {};
        for (const k of [
          'id',
          'name',
          'context_window',
          'context_length',
          'inputTokenLimit',
          'outputTokenLimit',
          'active',
          'supportedGenerationMethods',
          'max_completion_tokens',
          'pricing',
        ]) {
          if (k in m) pick[k] = m[k];
        }
        return pick;
      });
      const dir = join(ROOT, 'fixtures/headers', provider);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${name}-summary.json`),
        JSON.stringify({ captured_at: new Date().toISOString(), models: list }, null, 2) + '\n',
      );
    } catch {
      /* not JSON */
    }
  }
  const c: Capture = {
    provider,
    name,
    captured_at: new Date().toISOString(),
    request: {
      method: init.method ?? 'GET',
      url: url.replace(/key=[^&]+/, 'key=<REDACTED_KEY>'),
      note: init.note,
    },
    status: res.status,
    headers,
    body_excerpt: scrub(body.slice(0, 1500)),
  };
  const dir = join(ROOT, 'fixtures/headers', provider);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), scrub(JSON.stringify(c, null, 2)) + '\n');
  console.log(
    `${provider}/${name}: HTTP ${res.status}, ${Object.keys(headers).length} rate headers`,
  );
  return c;
}

function bearer(env: string): Record<string, string> {
  const key = process.env[env];
  if (!key) throw new Error(`${env} not set`);
  return { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
}

const tiny = (model: string, content = 'Reply with the single word: ok') =>
  JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content }] });

async function groq(): Promise<void> {
  const base = 'https://api.groq.com/openai/v1';
  await capture('groq', 'models', `${base}/models`, {
    headers: bearer('GROQ_API_KEY'),
    note: 'model list',
  });
  await capture('groq', 'chat-ok', `${base}/chat/completions`, {
    method: 'POST',
    headers: bearer('GROQ_API_KEY'),
    body: tiny('openai/gpt-oss-20b'),
    note: 'tiny completion, gpt-oss-20b',
  });
  // ~10K tokens of filler: larger than the documented 8K TPM, so it should be refused outright.
  const big = 'lorem ipsum dolor sit amet '.repeat(2000);
  await capture('groq', 'chat-too-large', `${base}/chat/completions`, {
    method: 'POST',
    headers: bearer('GROQ_API_KEY'),
    body: tiny('openai/gpt-oss-20b', big),
    note: 'request larger than TPM (expect 413 or 429 with a size message)',
  });
  await capture('groq', 'chat-model-not-found', `${base}/chat/completions`, {
    method: 'POST',
    headers: bearer('GROQ_API_KEY'),
    body: tiny('simmer-nonexistent-model'),
    note: 'unknown model id (expect 404)',
  });
}

async function gemini(): Promise<void> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY not set');
  const native = 'https://generativelanguage.googleapis.com/v1beta';
  await capture('gemini', 'models', `${native}/models?pageSize=200&key=${key}`, {
    note: 'native model list',
  });
  const compat = `${native}/openai`;
  await capture('gemini', 'openai-compat-models', `${compat}/models`, {
    headers: bearer('GEMINI_API_KEY'),
    note: 'OpenAI-compatible model list',
  });
}

async function geminiChat(model: string): Promise<void> {
  const compat = 'https://generativelanguage.googleapis.com/v1beta/openai';
  await capture('gemini', 'chat-ok', `${compat}/chat/completions`, {
    method: 'POST',
    headers: bearer('GEMINI_API_KEY'),
    body: tiny(model),
    note: `tiny completion via OpenAI-compatible endpoint, ${model}`,
  });
  await capture('gemini', 'chat-model-not-found', `${compat}/chat/completions`, {
    method: 'POST',
    headers: bearer('GEMINI_API_KEY'),
    body: tiny('simmer-nonexistent-model'),
    note: 'unknown model id',
  });
}

async function openrouter(model?: string): Promise<void> {
  const base = 'https://openrouter.ai/api/v1';
  await capture('openrouter', 'key', `${base}/key`, {
    headers: bearer('OPENROUTER_API_KEY'),
    note: 'usage endpoint',
  });
  if (model) {
    await capture('openrouter', 'chat-ok', `${base}/chat/completions`, {
      method: 'POST',
      headers: bearer('OPENROUTER_API_KEY'),
      body: tiny(model),
      note: `tiny completion, ${model}`,
    });
  }
}

const which = process.argv.slice(2);
const want = (p: string) => which.length === 0 || which.includes(p);
if (want('groq')) await groq().catch((e: Error) => console.error('groq failed:', e.message));
if (want('gemini')) await gemini().catch((e: Error) => console.error('gemini failed:', e.message));
const gModel = process.env.SIMMER_CAPTURE_GEMINI_MODEL;
if (gModel && want('gemini-chat'))
  await geminiChat(gModel).catch((e: Error) => console.error('gemini chat failed:', e.message));
if (want('openrouter'))
  await openrouter(process.env.SIMMER_CAPTURE_OPENROUTER_MODEL).catch((e: Error) =>
    console.error('openrouter failed:', e.message),
  );
