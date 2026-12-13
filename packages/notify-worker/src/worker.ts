import { type D1Like, D1Store } from './store.ts';
import { handle } from './relay.ts';

export interface Env {
  DB: D1Like;
  ASSETS: { fetch(req: Request): Promise<Response> };
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT: string;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await handle(req, {
        vapid: { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
        subject: env.VAPID_SUBJECT,
        store: new D1Store(env.DB),
      });
    } catch {
      // Never echo internals: errors could include a subscription endpoint.
      return new Response(JSON.stringify({ error: 'internal error' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
  },
};
