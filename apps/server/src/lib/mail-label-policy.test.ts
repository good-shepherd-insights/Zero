import {
  IN_FOLDER_SQL,
  isDurableLabelMutation,
  normalizeDurableLabelMutation,
  splitLabelMutation,
  updatesLabelIndex,
} from './mail-label-policy';
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

describe('durable label routing', () => {
  it('splits snooze and unsnooze while retaining provider custom IDs and unknown names', () => {
    expect(splitLabelMutation(['SNOOZED', 'Label_123'], ['INBOX'])).toEqual({
      providerAdd: ['Label_123'],
      providerRemove: ['INBOX'],
      syntheticAdd: ['SNOOZED'],
      syntheticRemove: [],
    });
    const unsnooze = splitLabelMutation(['INBOX'], ['SNOOZED']);
    expect(isDurableLabelMutation(unsnooze.providerAdd, unsnooze.providerRemove)).toBe(true);
    expect(unsnooze.syntheticRemove).toEqual(['SNOOZED']);
    const unknown = splitLabelMutation(['Work', 'SNOOZED'], ['Label_123']);
    expect(unknown.providerAdd).toEqual(['Work']);
    expect(isDurableLabelMutation(unknown.providerAdd, unknown.providerRemove)).toBe(false);
  });
  it('ends a snooze when the mail is binned or reported, and only then', () => {
    expect(splitLabelMutation(['TRASH'], ['INBOX']).syntheticRemove).toEqual(['SNOOZED']);
    expect(splitLabelMutation(['SPAM'], ['SNOOZED']).syntheticRemove).toEqual(['SNOOZED']);
    expect(splitLabelMutation(['Label_1'], ['INBOX']).syntheticRemove).toEqual([]);
  });
  it('records Gmail implicit inbox removal without mutating caller arrays', () => {
    for (const label of ['TRASH', 'SPAM']) {
      const add = [label, 'INBOX'];
      const remove = ['Label_123'];
      expect(normalizeDurableLabelMutation(add, remove)).toEqual({
        addLabels: [label],
        removeLabels: ['Label_123', 'INBOX'],
      });
      expect(add).toEqual([label, 'INBOX']);
      expect(remove).toEqual(['Label_123']);
    }
  });
  it('routes reversible system moves and custom-label combinations together', () => {
    expect(isDurableLabelMutation(['TRASH'], ['INBOX', 'SPAM'])).toBe(true);
    expect(isDurableLabelMutation(['SPAM'], ['TRASH', 'INBOX'])).toBe(true);
    expect(isDurableLabelMutation(['INBOX'], ['TRASH', 'SPAM'])).toBe(true);
    expect(isDurableLabelMutation(['IMPORTANT', 'Label_123'], ['Label_456'])).toBe(true);
  });

  it('keeps synthetic names, immutable labels and mixed operations out of the provider-ID outbox', () => {
    for (const label of ['SNOOZED', 'DRAFT', 'SENT', 'Work', 'Label_', 'Label_123/Work']) {
      expect(isDurableLabelMutation([label], ['INBOX'])).toBe(false);
      expect(isDurableLabelMutation(['Label_123'], [label])).toBe(false);
    }
    expect(isDurableLabelMutation([], [])).toBe(false);
  });
});

describe('label changes that reach the label index', () => {
  it('sends any change on a tag driver through the index, and only durable ids elsewhere', () => {
    // A hosted or IMAP tag: before this, it reached only the driver's store, never the thread.
    expect(updatesLabelIndex(['K_WmVyb19QcmFjdGljZQ'], [], true)).toBe(true);
    expect(updatesLabelIndex([], ['F_QXJjaGl2ZQ'], true)).toBe(true);
    expect(updatesLabelIndex(['ARCHIVE'], [], true)).toBe(true);
    // Gmail and Outlook: their durable ids go to the provider; names and ARCHIVE stay app-only.
    expect(updatesLabelIndex(['Label_1'], [], false)).toBe(true);
    expect(updatesLabelIndex(['Work'], ['ARCHIVE'], false)).toBe(false);
    expect(updatesLabelIndex([], [], true)).toBe(false);
  });
});

describe('IN_FOLDER_SQL', () => {
  it('keeps snoozed mail out of Archive only, never out of Inbox, Sent or Bin', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE threads (id TEXT, latest_label_ids TEXT)');
    const add = db.prepare('INSERT INTO threads VALUES (?, ?)');
    add.run('archived', '["ARCHIVE"]');
    add.run('snoozed', '["ARCHIVE","SNOOZED"]');
    add.run('replied', '["ARCHIVE","INBOX","SNOOZED"]');
    add.run('sent', '["SENT","SNOOZED"]');
    add.run('binned', '["TRASH","SNOOZED"]');
    const ids = (label: string) =>
      db
        .prepare(`SELECT id FROM threads WHERE ${IN_FOLDER_SQL} ORDER BY id`)
        .all(label)
        .map((row) => row.id);
    expect(ids('ARCHIVE')).toEqual(['archived']);
    expect(ids('SNOOZED')).toEqual(['binned', 'replied', 'sent', 'snoozed']);
    expect(ids('INBOX')).toEqual(['replied']);
    expect(ids('SENT')).toEqual(['sent']);
    expect(ids('TRASH')).toEqual(['binned']);
  });
});
