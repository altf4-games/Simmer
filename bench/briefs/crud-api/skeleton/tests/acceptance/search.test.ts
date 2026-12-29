import { expect, test } from 'vitest';
import { createApi } from '../../src/api';

const send = (api: ReturnType<typeof createApi>, method: string, path: string, body?: unknown) =>
  api(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

async function filled() {
  const api = createApi();
  for (const title of ['Buy milk', 'Call Asha', 'Milk the cow', 'Pay rent'])
    await send(api, 'POST', '/notes', {
      title,
      body: title === 'Pay rent' ? 'after milk run' : '',
    });
  return api;
}
const titles = async (res: Response) =>
  ((await res.json()) as { title: string }[]).map((n) => n.title);

test('q searches title and body, ignoring case', async () => {
  const api = await filled();
  expect(await titles(await send(api, 'GET', '/notes?q=MILK'))).toEqual([
    'Buy milk',
    'Milk the cow',
    'Pay rent',
  ]);
  expect(await titles(await send(api, 'GET', '/notes?q=zebra'))).toEqual([]);
});

test('limit and offset page through the matches; x-total-count has them all', async () => {
  const api = await filled();
  const res = await send(api, 'GET', '/notes?q=milk&limit=1&offset=1');
  expect(res.headers.get('x-total-count')).toBe('3');
  expect(await titles(res)).toEqual(['Milk the cow']);
});

test('a limit or offset that is not a whole number of 0 or more is a 400', async () => {
  const api = await filled();
  for (const q of ['limit=-1', 'limit=abc', 'offset=1.5'])
    expect((await send(api, 'GET', `/notes?${q}`)).status).toBe(400);
});
