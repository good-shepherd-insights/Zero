/** The HTML with each `cid:` address replaced by the picture that has exactly that content id. */
export function withInlinePictures(html: string, pictures: { contentId: string; url: string }[]) {
  const known = pictures.map(({ contentId, url }) => ({ id: contentId.replace(/[<>]/g, ''), url }));
  const ids = known.map(({ id }) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // Up to where the address ends, so `p12` is not found in `p126`.
  return html.replace(
    new RegExp(`cid:(${ids.join('|')})(?=["'\\s<>)&]|$)`, 'g'),
    (whole, id) => known.find((picture) => picture.id === id)?.url ?? whole,
  );
}
