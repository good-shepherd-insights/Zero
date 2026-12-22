import { m } from '@/paraglide/messages';
import { formatDate } from './utils';
import type { Note } from '@/types';
import React from 'react';

export const NOTE_COLORS = [
  {
    value: 'default',
    label: m['common.notes.colors.default'](),
    class: 'border-transparent',
    bgClass: '',
    style: {},
  },
  {
    value: 'red',
    label: m['common.notes.colors.red'](),
    class: 'border-l-destructive',
    bgClass: 'hover:bg-destructive-subtle dark:hover:bg-destructive-subtle/20',
    style: { borderLeftColor: 'var(--destructive)' },
  },
  {
    value: 'orange',
    label: m['common.notes.colors.orange'](),
    class: 'border-l-attention',
    bgClass: 'hover:bg-attention-subtle dark:hover:bg-attention-subtle/20',
    style: { borderLeftColor: 'var(--attention)' },
  },
  {
    value: 'yellow',
    label: m['common.notes.colors.yellow'](),
    class: 'border-l-warning',
    bgClass: 'hover:bg-warning-subtle dark:hover:bg-warning-subtle/20',
    style: { borderLeftColor: 'var(--warning)' },
  },
  {
    value: 'green',
    label: m['common.notes.colors.green'](),
    class: 'border-l-success',
    bgClass: 'hover:bg-success-subtle dark:hover:bg-success-subtle/20',
    style: { borderLeftColor: 'var(--success)' },
  },
  {
    value: 'blue',
    label: m['common.notes.colors.blue'](),
    class: 'border-l-info',
    bgClass: 'hover:bg-info-subtle dark:hover:bg-info-subtle/20',
    style: { borderLeftColor: 'var(--info)' },
  },
  {
    value: 'purple',
    label: m['common.notes.colors.purple'](),
    class: 'border-l-ai',
    bgClass: 'hover:bg-ai-subtle dark:hover:bg-ai-subtle/20',
    style: { borderLeftColor: 'var(--ai)' },
  },
  {
    value: 'pink',
    label: m['common.notes.colors.pink'](),
    class: 'border-l-pink',
    bgClass: 'hover:bg-pink-subtle dark:hover:bg-pink-subtle/20',
    style: { borderLeftColor: 'var(--pink)' },
  },
];

export const NOTE_COLOR_TRANSLATION_KEYS: Record<string, string> = {
  default: 'common.notes.colors.default',
  red: 'common.notes.colors.red',
  orange: 'common.notes.colors.orange',
  yellow: 'common.notes.colors.yellow',
  green: 'common.notes.colors.green',
  blue: 'common.notes.colors.blue',
  purple: 'common.notes.colors.purple',
  pink: 'common.notes.colors.pink',
};

export function getNoteColorClass(color: string): string {
  const colorInfo = NOTE_COLORS.find((c) => c.value === color);
  return colorInfo?.class || 'border-transparent';
}

export function getNoteColorStyle(color: string): React.CSSProperties {
  const colorInfo = NOTE_COLORS.find((c) => c.value === color);
  return colorInfo?.style || {};
}

export function borderToBackgroundColorClass(borderClass: string): string {
  return borderClass.replace('border-l-', 'bg-');
}

export function formatRelativeTime(dateInput: string | Date): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) {
    return m['common.notes.ago.justNow']();
  } else if (diffInSeconds < 3600) {
    const minutes = Math.floor(diffInSeconds / 60);
    return m['common.notes.ago.minutes']({ count: minutes });
  } else if (diffInSeconds < 86400) {
    const hours = Math.floor(diffInSeconds / 3600);
    return m['common.notes.ago.hours']({ count: hours });
  } else if (diffInSeconds < 604800) {
    const days = Math.floor(diffInSeconds / 86400);
    return m['common.notes.ago.days']({ count: days });
  } else {
    return formatDate(date);
  }
}

export function sortNotes(notes: Note[]): Note[] {
  const pinnedNotes = notes.filter((note) => note.isPinned);
  const unpinnedNotes = notes.filter((note) => !note.isPinned);

  const sortedPinnedNotes = sortNotesByOrder(pinnedNotes);
  const sortedUnpinnedNotes = sortNotesByOrder(unpinnedNotes);

  return [...sortedPinnedNotes, ...sortedUnpinnedNotes];
}

export function sortNotesByOrder(notes: Note[]): Note[] {
  return [...notes].sort((a, b) => {
    if (typeof a.order === 'number' && typeof b.order === 'number') {
      return a.order - b.order;
    }
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
}

export function assignOrdersAfterPinnedReorder(notes: Note[]): Note[] {
  return notes.map((note, index) => ({
    ...note,
    order: index,
  }));
}

export function assignOrdersAfterUnpinnedReorder(notes: Note[], pinnedNotesCount: number): Note[] {
  return notes.map((note, index) => ({
    ...note,
    order: pinnedNotesCount + index,
  }));
}

export function updateNotesWithNewOrders(
  notes: Note[],
  updatedOrders: { id: string; order: number; isPinned?: boolean }[],
): Note[] {
  const updatedNotes = notes.map((note) => {
    const update = updatedOrders.find((update) => update.id === note.id);

    if (!update) {
      return note;
    }

    return {
      id: note.id,
      userId: note.userId,
      threadId: note.threadId,
      content: note.content,
      color: note.color,
      isPinned: update.isPinned !== undefined ? update.isPinned : note.isPinned,
      order: update.order,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    };
  });

  return sortNotes(updatedNotes);
}
