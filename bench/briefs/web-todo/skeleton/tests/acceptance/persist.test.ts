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

const remount = () => {
  root.innerHTML = '';
  mount(root);
};

test('tasks and their state survive a reload', () => {
  add('a');
  add('b');
  box(1).click();
  remount();
  expect(shown()).toEqual(['a', 'b']);
  expect(box(0).checked).toBe(false);
  expect(box(1).checked).toBe(true);
});

test('removed tasks stay removed', () => {
  add('a');
  root.querySelector<HTMLButtonElement>('li button.remove')!.click();
  remount();
  expect(shown()).toEqual([]);
});

test('broken saved data starts an empty list instead of crashing', () => {
  add('a');
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{oops');
  remount();
  expect(shown()).toEqual([]);
  add('b');
  expect(shown()).toEqual(['b']);
});
