import { BRAND } from '@simmer/core';

/**
 * Minimal GitHub REST calls used by the publish job, with the job's GITHUB_TOKEN. The token can
 * write contents, pull requests and actions; branch restrictions are enforced in git.ts.
 */
export interface GitHubCtx {
  token: string;
  repo: string; // owner/name
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

async function api(
  ctx: GitHubCtx,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const f = ctx.fetchImpl ?? fetch;
  const r = await f(`${ctx.apiUrl ?? 'https://api.github.com'}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${ctx.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': `${BRAND.bin}-publish`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: r.status, json };
}

/** Find the open PR from the work branch, or open one. Returns its URL, or null on failure. */
export async function ensurePullRequest(
  ctx: GitHubCtx,
  base: string,
  title: string,
  body: string,
): Promise<string | null> {
  const [owner] = ctx.repo.split('/');
  const list = await api(
    ctx,
    'GET',
    `/repos/${ctx.repo}/pulls?state=open&head=${owner}:${encodeURIComponent(BRAND.workBranch)}`,
  );
  if (list.status === 200 && Array.isArray(list.json) && list.json.length > 0) {
    const pr = list.json[0] as { number: number; html_url: string };
    await api(ctx, 'PATCH', `/repos/${ctx.repo}/pulls/${pr.number}`, { body });
    return pr.html_url;
  }
  const created = await api(ctx, 'POST', `/repos/${ctx.repo}/pulls`, {
    title,
    head: BRAND.workBranch,
    base,
    body,
    draft: true,
  });
  if (created.status === 201) return (created.json as { html_url: string }).html_url;
  return null;
}

/** Start the next tick now. workflow_dispatch via GITHUB_TOKEN does start a new run. */
export async function dispatchTick(
  ctx: GitHubCtx,
  ref: string,
  workflow = `${BRAND.workflowPrefix}tick.yml`,
): Promise<boolean> {
  const r = await api(ctx, 'POST', `/repos/${ctx.repo}/actions/workflows/${workflow}/dispatches`, {
    ref,
  });
  return r.status === 204;
}
