/** Which paths robots.txt lets anyone ("*") read, by RFC 9309: the longest rule wins, allow wins a tie. */
export const robotsRules = (robots: string) => {
  const rules: { allow: boolean; path: RegExp; length: number }[] = [];
  let [ours, inAgents] = [false, false];
  for (const line of robots.split('\n')) {
    const [, key, value] = /^\s*([\w-]+)\s*:\s*([^#\s]*)/.exec(line) ?? [];
    if (key === undefined || value === undefined) continue;
    if (/^user-agent$/i.test(key)) {
      ours = value === '*' || (inAgents && ours);
      inAgents = true;
      continue;
    }
    inAgents = false;
    if (!ours || value === '' || !/^(dis)?allow$/i.test(key)) continue;
    const pattern = value
      .replace(/[.+?^{}()|[\]\\$]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\\\$$/, '$');
    rules.push({ allow: /^a/i.test(key), path: new RegExp(`^${pattern}`), length: value.length });
  }
  return (url: string) => {
    const { pathname, search } = new URL(url);
    const [rule] = rules
      .filter(({ path }) => path.test(pathname + search))
      .sort((a, b) => b.length - a.length || Number(b.allow) - Number(a.allow));
    return rule?.allow ?? true;
  };
};
