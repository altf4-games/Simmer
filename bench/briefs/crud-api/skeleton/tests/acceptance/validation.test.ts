import { expect, test } from 'vitest';
import { createApi } from '../../src/api';

const send = (api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown) =>
  api(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

test('a missing, blank or non-string title is rejected', async () => {
  const api = createApi();
  for (const body of [{}, { title: '   ' }, { title: 5 }]) {
    const res = await send(api, 'POST', '/notes', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'title is required' });
  }
  expect(await (await send(api, 'GET', '/notes')).json()).toEqual([]);
});

test('body defaults to an empty string', async () => {
  const res = await send(createApi(), 'POST', '/notes', { title: 'a' });
  expect(await res.json()).toEqual({ id: 1, title: 'a', body: '' });
});

test('broken JSON is a 400, not a crash', async () => {
  const res = await createApi()(
    new Request('http://localhost/notes', { method: 'POST', body: '{oops' }),
  );
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'invalid JSON' });
});

test('PATCH refuses a blank title and keeps the note', async () => {
  const api = createApi();
  await send(api, 'POST', '/notes', { title: 'a' });
  expect((await send(api, 'PATCH', '/notes/1', { title: ' ' })).status).toBe(400);
  expect((await (await send(api, 'GET', '/notes/1')).json()).title).toBe('a');
});

test('unknown paths are 404 and wrong methods are 405', async () => {
  const api = createApi();
  expect((await send(api, 'GET', '/other')).status).toBe(404);
  expect((await send(api, 'PUT', '/notes')).status).toBe(405);
});
