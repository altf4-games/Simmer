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

test('starts with a labelled input and an empty list', () => {
  const input = root.querySelector<HTMLInputElement>('input[name="new"]')!;
  expect(input.getAttribute('aria-label')).toBe('New task');
  expect(root.querySelector('ul')).not.toBeNull();
  expect(shown()).toEqual([]);
});

test('submitting adds the trimmed task and clears the input', () => {
  add('  Buy milk ');
  add('Call Asha');
  expect(shown()).toEqual(['Buy milk', 'Call Asha']);
  expect(root.querySelector<HTMLInputElement>('input[name="new"]')!.value).toBe('');
});

test('blank tasks are ignored', () => {
  add('   ');
  expect(shown()).toEqual([]);
});

test('task text is shown as text, never as HTML', () => {
  add('<b>bold</b>');
  expect(shown()).toEqual(['<b>bold</b>']);
  expect(root.querySelector('li b')).toBeNull();
});
