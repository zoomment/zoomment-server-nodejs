/** Canonical form of an email address: trimmed and lowercased, so one address is one account */
export const cleanEmail = (string: string) => {
  return String(string).trim().toLowerCase();
};
