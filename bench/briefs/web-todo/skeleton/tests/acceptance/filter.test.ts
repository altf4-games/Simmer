// @vitest-environment jsdom
import { beforeEach, expect, test } from 'vitest';
import { mount } from '../../src/todo';

let root: HTMLElement;
beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app')!;
  mount(root);
});

const add = (text: string) => {
  root.querySelector<HTMLInputElement>('input[name="new"]')!.value = text;
  root
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
};
const shown = () => [...root.querySelectorAll('li .text')].map((e) => e.textContent);
const box = (i: number) => root.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')[i]!;
const filter = (name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('nav button')].find((b) => b.textContent === name)!;

test('All, Active and Done choose which tasks show', () => {
  add('a');
  add('b');
  box(0).click();
  filter('Active').click();
  expect(shown()).toEqual(['b']);
  filter('Done').click();
  expect(shown()).toEqual(['a']);
  filter('All').click();
  expect(shown()).toEqual(['a', 'b']);
});

test('only the chosen filter is marked as pressed', () => {
  const pressed = () =>
    [...root.querySelectorAll('nav button')].map((b) => b.getAttribute('aria-pressed'));
  expect(pressed()).toEqual(['true', 'false', 'false']);
  filter('Done').click();
  expect(pressed()).toEqual(['false', 'false', 'true']);
});

test('ticking a task under Active hides it at once', () => {
  add('a');
  add('b');
  filter('Active').click();
  box(0).click();
  expect(shown()).toEqual(['b']);
});
