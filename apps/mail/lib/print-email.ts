import { PRINT_BODY_CSS, PRINT_CSS } from '@/lib/print-css';
import { escapeHtml, formatAddress } from '@/lib/reply';
import { formatFileSize } from '@/lib/utils';
import { m } from '@/paraglide/messages';
import type { Sender } from '@/types';

export interface PrintMessage {
  subject: string;
  sender: Sender;
  to: Sender[];
  cc: Sender[];
  bcc: Sender[];
  /** Already formatted for the reader. */
  date: string;
  /** The names of the person's own labels on this message. */
  labels: string[];
  /** Must already be sanitized (the reading pane's processed body run through cleanHtml). */
  bodyHtml: string;
  attachments: { filename: string; size: number }[];
}

const row = (label: string, value: string) =>
  value
    ? `<div class="meta-row"><span class="meta-label">${escapeHtml(label)}:</span><span class="meta-value">${value}</span></div>`
    : '';

const addresses = (people: Sender[]) => people.map(formatAddress).filter(Boolean).join(', ');

const messageHtml = (msg: PrintMessage, first: boolean) => {
  const subject = escapeHtml(msg.subject || m['common.mailDisplay.noSubject']());
  const labels = msg.labels.length
    ? `<div class="labels-section">${msg.labels.map((l) => `<span class="label-badge">${escapeHtml(l)}</span>`).join('')}</div>`
    : '';
  const attachments = msg.attachments.length
    ? `<div class="attachments-section"><h2 class="attachments-title">${escapeHtml(m['common.mailDisplay.attachmentsCount']({ count: msg.attachments.length }))}</h2>${msg.attachments
        .map(
          (a) =>
            `<div class="attachment-item"><span class="attachment-name">${escapeHtml(a.filename)}</span>${a.size ? ` - <span class="attachment-size">${escapeHtml(formatFileSize(a.size))}</span>` : ''}</div>`,
        )
        .join('')}</div>`
    : '';
  return `<div class="email-container"><div class="email-header">${first ? `<h1 class="email-title">${subject}</h1>` : ''}${labels}<div class="email-meta">${[
    row(m['common.mailDisplay.from'](), formatAddress(msg.sender)),
    row(m['common.mailDisplay.to'](), addresses(msg.to)),
    row(m['common.mailDisplay.cc']().toUpperCase(), addresses(msg.cc)),
    row(m['common.mailDisplay.bcc']().toUpperCase(), addresses(msg.bcc)),
    row(m['common.mailDisplay.date'](), escapeHtml(msg.date)),
  ].join(
    '',
  )}</div></div><div class="separator"></div><div class="email-body"><div class="email-content"><template shadowrootmode="open"><style>${PRINT_BODY_CSS}</style>${
    msg.bodyHtml || `<p><em>${escapeHtml(m['common.mailDisplay.printNoContent']())}</em></p>`
  }</template></div></div>${attachments}</div>`;
};

/**
 * The page that is printed for one email or a whole thread. Every value from an email is escaped
 * except bodyHtml, which the caller sanitizes. Each body gets its own shadow root, declared in the
 * markup so it needs no script, so a body's CSS can't reach the headers or another message. The
 * policy lets nothing load but inline styles and embedded images, plus remote images when any
 * message may show them; the server already took them out of the messages that may not.
 */
export function buildPrintDocument(title: string, messages: PrintMessage[], loadImages: boolean) {
  const imgSrc = loadImages ? 'data: cid: https: http:' : 'data: cid:';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${imgSrc}"><title>${escapeHtml(title)}</title><style>${PRINT_CSS}</style></head><body>${messages
    .map((msg, i) => messageHtml(msg, i === 0))
    .join('<div class="separator"></div>')}</body></html>`;
}

/**
 * Prints a document from a hidden frame. The sandbox has no allow-scripts, so nothing in it can
 * run; allow-same-origin lets this page call print() on it, and allow-modals lets print() open.
 */
export function printDocument(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0;left:-9999px;top:-9999px';
    frame.onload = () => {
      try {
        frame.contentWindow!.focus();
        frame.contentWindow!.print();
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        // print() blocks until the dialog closes in most browsers; give the rest a moment.
        setTimeout(() => frame.remove(), 1000);
      }
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}
