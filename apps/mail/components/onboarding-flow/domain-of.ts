/** "baysidecomfort.co", "https://www.Bayside.co/about" -> the bare host, or null. */
export const domainOf = (website: string) => {
  try {
    const url = new URL(
      /^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`,
    );
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
};
