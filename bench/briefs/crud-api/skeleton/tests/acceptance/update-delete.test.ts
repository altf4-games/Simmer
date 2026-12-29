import { expect, test } from 'vitest';
import { createApi } from '../../src/api';

const send = (api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown) =>
  api(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

test('PATCH changes only the fields sent', async () => {
  const api = createApi();
  await send(api, 'POST', '/notes', { title: 'a', body: 'x' });
  const res = await send(api, 'PATCH', '/notes/1', { title: 'new' });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ id: 1, title: 'new', body: 'x' });
  expect(await (await send(api, 'GET', '/notes/1')).json()).toMatchObject({ title: 'new' });
});

test('PATCH cannot change the id', async () => {
  const api = createApi();
  await send(api, 'POST', '/notes', { title: 'a', body: 'x' });
  expect((await (await send(api, 'PATCH', '/notes/1', { id: 7 })).json()).id).toBe(1);
});

test('DELETE removes the note and its id is never reused', async () => {
  const api = createApi();
  await send(api, 'POST', '/notes', { title: 'a', body: 'x' });
  const res = await send(api, 'DELETE', '/notes/1');
  expect(res.status).toBe(204);
  expect((await send(api, 'GET', '/notes/1')).status).toBe(404);
  const next = await send(api, 'POST', '/notes', { title: 'b', body: '' });
  expect((await next.json()).id).toBe(2);
});

test('unknown ids are 404', async () => {
  const api = createApi();
  expect((await send(api, 'PATCH', '/notes/5', { title: 'x' })).status).toBe(404);
  expect((await send(api, 'DELETE', '/notes/5')).status).toBe(404);
});
