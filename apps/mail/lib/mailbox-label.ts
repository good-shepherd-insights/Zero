/**
 * Short labels that tell mailboxes apart: each one's domain, or the name before the @
 * where several share a domain, or the whole address where even that repeats.
 */
export const mailboxLabels = (emails: string[]): string[] => {
  const parts = emails.map((email) => {
    const at = email.lastIndexOf('@');
    return { email, local: email.slice(0, at), domain: email.slice(at + 1) };
  });
  return parts.map(({ email, local, domain }) => {
    const sameDomain = parts.filter((p) => p.domain === domain);
    if (sameDomain.length === 1) return domain;
    return sameDomain.filter((p) => p.local === local).length === 1 ? local : email;
  });
};
