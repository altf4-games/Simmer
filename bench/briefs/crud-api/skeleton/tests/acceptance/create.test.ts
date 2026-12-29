import { expect, test } from 'vitest';
import { createApi } from '../../src/api';

const send = (api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown) =>
  api(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

test('creates a note and returns it with an id', async () => {
  const res = await send(createApi(), 'POST', '/notes', { title: 'Milk', body: '2 litres' });
  expect(res.status).toBe(201);
  expect(res.headers.get('content-type')).toContain('application/json');
  expect(await res.json()).toEqual({ id: 1, title: 'Milk', body: '2 litres' });
});

test('ids count up within one api, and each api starts empty', async () => {
  const api = createApi();
  await send(api, 'POST', '/notes', { title: 'a', body: '' });
  const second = await send(api, 'POST', '/notes', { title: 'b', body: '' });
  expect((await second.json()).id).toBe(2);
  const other = await send(createApi(), 'POST', '/notes', { title: 'c', body: '' });
  expect((await other.json()).id).toBe(1);
});
