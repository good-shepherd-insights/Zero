// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { useAutosave } from './use-autosave';
import { act, createElement } from 'react';

let root: Root, auto: ReturnType<typeof useAutosave>;
let text: string, saves: string[], during: (() => void) | undefined;

const type = (more: string) => {
  text += more;
  auto.setHasUnsavedChanges(true);
};
const save = () => {
  if (!auto.hasUnsavedChangesRef.current) return;
  auto.setHasUnsavedChanges(false);
  saves.push(text);
  during?.();
};
const Composer = ({ paused }: { paused: boolean }) => {
  auto = useAutosave(save, false, paused);
  return null;
};
const render = (paused = false) => act(() => root.render(createElement(Composer, { paused })));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  [text, saves, during] = ['', [], undefined];
  root = createRoot(document.createElement('div'));
  render();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('saves what is typed in the same moment as a save', () => {
  during = () => {
    during = undefined;
    type('b');
  };
  act(() => type('a'));
  wait(3000);
  expect(saves).toEqual(['a']);
  expect(auto.hasUnsavedChangesRef.current).toBe(true);
  wait(3000);
  expect(saves).toEqual(['a', 'ab']);
  act(() => type('c'));
  wait(3000);
  expect(saves).toEqual(['a', 'ab', 'abc']);
});

it('is quiet while nothing is unsaved, while paused and once gone', () => {
  wait(9000);
  act(() => type('a'));
  render(true);
  wait(9000);
  expect(saves).toEqual([]);
  render();
  wait(9000);
  expect(saves).toEqual(['a']);
  act(() => type('b'));
  act(() => root.render(null));
  wait(9000);
  expect(saves).toEqual(['a']);
});
