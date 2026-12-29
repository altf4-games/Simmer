import { expect, test } from 'vitest';
import { createApi } from '../../src/api';

const send = (api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown) =>
  api(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

test('lists notes in the order they were created', async () => {
  const api = createApi();
  expect(await (await send(api, 'GET', '/notes')).json()).toEqual([]);
  await send(api, 'POST', '/notes', { title: 'a', body: 'x' });
  await send(api, 'POST', '/notes', { title: 'b', body: 'y' });
  const res = await send(api, 'GET', '/notes');
  expect(res.status).toBe(200);
  expect((await res.json()).map((n: { title: string }) => n.title)).toEqual(['a', 'b']);
});

test('returns one note by id, or 404', async () => {
  const api = createApi();
  await send(api, 'POST', '/notes', { title: 'a', body: 'x' });
  expect(await (await send(api, 'GET', '/notes/1')).json()).toEqual({
    id: 1,
    title: 'a',
    body: 'x',
  });
  const missing = await send(api, 'GET', '/notes/99');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: 'not found' });
});
