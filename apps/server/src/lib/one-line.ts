/** Another system's text as one line of at most `max` characters, without control characters. */
export const oneLine = (text = '', max: number) =>
  [...text.replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, max).join('');
