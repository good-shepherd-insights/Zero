import { leaveOut, onConfirm } from './recipients';
import { describe, expect, it } from 'vitest';

describe('Enter or Tab in To', () => {
  const none = { waiting: false, suggested: false, chosen: false };
  it('waits for the suggestions of a name typed quickly, with or without earlier ones', () => {
    expect(onConfirm({ ...none, typed: 'pri', waiting: true })).toBe('wait');
    expect(onConfirm({ typed: 'pri', waiting: true, suggested: true, chosen: true })).toBe('wait');
  });
  it('picks the suggestion once it is there', () => {
    expect(onConfirm({ ...none, typed: 'pri', suggested: true })).toBe('pick');
  });
  it('refuses a name nobody has, or whose lookup failed, so Tab is never held', () => {
    expect(onConfirm({ ...none, typed: 'pri' })).toBe('refuse');
  });
  it('takes a full address at once, unless the arrows chose someone', () => {
    const typed = 'ann@else.test';
    expect(onConfirm({ ...none, typed, waiting: true })).toBe('add');
    expect(onConfirm({ ...none, typed, suggested: true })).toBe('add');
    expect(onConfirm({ typed, waiting: false, suggested: true, chosen: true })).toBe('pick');
  });
});

it('opens an email again without those who have it', () => {
  const email = {
    to: ['Ann@x.test', 'Bo <bo@x.test>'],
    cc: ['Cy <CY@x.test>', 'di@x.test'],
    subject: 'Hi',
  };
  expect(leaveOut(email, ['ann@x.test', 'cy@x.test'])).toEqual({
    to: ['Bo <bo@x.test>'],
    cc: ['di@x.test'],
    subject: 'Hi',
  });
  expect(leaveOut(email, [])).toEqual(email);
});
