/** Whether `myRole` may remove `person`: admins remove members, the owner anyone but themselves. */
export const canRemove = (
  myRole: string,
  person: { role: string; email: string },
  myEmail: string | undefined,
) =>
  (myRole === 'owner' ? person.role !== 'owner' : myRole === 'admin' && person.role === 'member') &&
  person.email.toLowerCase() !== myEmail?.toLowerCase();

/** What to call someone in a sentence: their first name, else the whole of what we have. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** An address split into what the invite form takes. */
export const splitAddress = (address: string) => {
  const at = address.lastIndexOf('@');
  return { localPart: address.slice(0, at), domain: address.slice(at + 1) };
};
