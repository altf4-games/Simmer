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

const removeButtons = () => [...root.querySelectorAll<HTMLButtonElement>('li button.remove')];

test('each task has a remove button named after it', () => {
  add('a');
  add('b');
  expect(removeButtons().map((b) => b.getAttribute('aria-label'))).toEqual([
    'Remove a',
    'Remove b',
  ]);
  removeButtons()[0]!.click();
  expect(shown()).toEqual(['b']);
  expect(root.querySelector('.count')!.textContent).toBe('1 task left');
});

test('removing one of two equal tasks keeps the other', () => {
  add('same');
  add('same');
  box(1).click();
  removeButtons()[0]!.click();
  expect(shown()).toEqual(['same']);
  expect(box(0).checked).toBe(true);
});
