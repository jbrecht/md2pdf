// A value in an error message: quoted and cut short, with < > & and everything outside printable ASCII
// escaped too, for a host that shows the message as HTML or writes it to a log or a terminal.
export function describe(value) {
  if (value === null) return 'null';
  if (typeof value !== 'string') return `${/^[aeiou]/.test(typeof value) ? 'an' : 'a'} ${typeof value}`;
  const text = JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
  return text.replace(/[^\x20-\x7e…]|[<>&]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
