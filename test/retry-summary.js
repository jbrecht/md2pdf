// What the suite prints at the end when a Chrome launch had to run again (#164): the tests it happened in.
export const retrySummary = (names) => {
  if (!names.length) return '';
  const tests = [...new Set(names)];
  return (
    `\nA Chrome launch aborted during this run, unable to load Chrome's framework. ${tests.length === 1 ? 'This test' : 'These tests'} ran a launch a second time because of it:\n` +
    tests.map((name) => `  ${name}\n`).join('') +
    'One that still failed is likely Chrome, not the change: run it again alone.\n'
  );
};
