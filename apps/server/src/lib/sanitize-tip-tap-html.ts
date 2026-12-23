import { signatureBodySchema } from './schemas';
import { Html } from '@react-email/components';
import { ReasonError } from './error-reasons';
import { render } from '@react-email/render';
import sanitizeHtml from 'sanitize-html';
import { createHash } from 'node:crypto';
import { SIGNED } from './signed-part';
import { brand } from './brand';
import React from 'react';

/** Domain part of inline image Content-IDs. */
const CID_DOMAIN = new URL(brand.url).hostname;

/** One to four CSS lengths; never negative, which would move an image over other content. */
const LENGTHS = /^(?:(?:auto|\d+(?:\.\d+)?(?:px|em|rem|%)?)(?: |$)){1,4}$/;

/** Mail HTML with only the tags, attributes and styles we send. */
export const cleanMailHtml = (html: string) =>
  sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img']),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      img: ['src', 'alt', 'width', 'height', 'style'],
      p: ['style'],
      div: ['style'],
    },
    allowedClasses: { div: [`${SIGNED}*`] },
    // The spacing of signatures (lib/signature), the looks of the marketing footer
    // (lib/outreach/terms), and how large an image is.
    allowedStyles: {
      p: { margin: [/^0$/] },
      div: {
        'margin-top': [/^\d+px$/],
        'border-top': [/^1px solid #dcdcdc$/],
        'padding-top': [/^16px$/],
        'font-size': [/^13px$/],
        color: [/^#5d5d5d$/],
      },
      img: Object.fromEntries(
        ['width', 'height', 'max-width', 'max-height', 'margin'].map((name) => [name, [LENGTHS]]),
      ),
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid', 'data'] },
  });

/** As a signature arrives: cleaning removes markup, but writes & as &amp;. */
const MAX_RAW_SIGNATURE = 400_000;

/** A signature as it is stored; refuses one that is too large, before cleaning it or after. */
export const cleanSignature = (raw: string) => {
  const html = raw.length > MAX_RAW_SIGNATURE ? raw : cleanMailHtml(raw);
  if (!signatureBodySchema.safeParse(html).success) throw new ReasonError('signaturesTooLarge');
  return html;
};

interface InlineImage {
  cid: string;
  data: string;
  mimeType: string;
}

export const sanitizeTipTapHtml = async (
  html: string,
): Promise<{ html: string; inlineImages: InlineImage[] }> => {
  const inlineImages: InlineImage[] = [];

  const processedHtml = html.replace(
    /<img[^>]+src=["']data:([^;]+);base64,([^"']+)["'][^>]*>/gi,
    (match, mimeType, base64Data) => {
      // From the image itself, so an email sent again after a lost answer is the same email.
      const print = createHash('sha256').update(base64Data).digest('hex');
      const cid = `image_${print}@${CID_DOMAIN}`;
      if (!inlineImages.some((image) => image.cid === cid))
        inlineImages.push({ cid, data: base64Data, mimeType });

      return match.replace(/src=["']data:[^"']+["']/i, `src="cid:${cid}"`);
    },
  );

  const clean = cleanMailHtml(processedHtml);

  const renderedHtml = await render(
    React.createElement(
      Html,
      {},
      React.createElement('div', { dangerouslySetInnerHTML: { __html: clean } }),
    ) as unknown as Parameters<typeof render>[0],
  );

  return {
    html: renderedHtml,
    inlineImages,
  };
};
