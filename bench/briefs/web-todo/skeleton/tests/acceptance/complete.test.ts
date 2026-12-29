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
const box = (i: number) => root.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')[i]!;

test('ticking a task marks only that task as done, and unticking undoes it', () => {
  add('a');
  add('b');
  expect(box(0).checked).toBe(false);
  box(0).click();
  const done = () => [...root.querySelectorAll('li')].map((li) => li.classList.contains('done'));
  expect(done()).toEqual([true, false]);
  expect(box(0).checked).toBe(true);
  box(0).click();
  expect(done()).toEqual([false, false]);
});

test('the counter shows how many are left', () => {
  const left = () => root.querySelector('.count')!.textContent;
  expect(left()).toBe('0 tasks left');
  add('a');
  expect(left()).toBe('1 task left');
  add('b');
  expect(left()).toBe('2 tasks left');
  box(1).click();
  expect(left()).toBe('1 task left');
});
