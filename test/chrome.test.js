import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, CLI, FIXTURES, retried, retrySummary, run, runAsync, workspace, probeInChrome } from './helpers.js';

// A stand-in Chrome whose first `failures` launches die as `failure` says, by default as a Chrome that
// can't load its framework does. Later launches print: a PDF where --print-to-pdf names one, and a probe's output.
const LOST_FRAMEWORK = `echo 'dyld[1]: Library not loaded: /private/var/folders/x/T/code_sign_clone/Google Chrome Framework.framework/Versions/158.0.8127.38/Google Chrome Framework' >&2\nkill -ABRT $$`;
function standInChrome(failures, failure = LOST_FRAMEWORK) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const count = join(dir, 'launches');
  const chrome = join(dir, 'chrome');
  writeFileSync(
    chrome,
    `#!/bin/sh
n=$(cat '${count}' 2>/dev/null || echo 0)
echo $((n + 1)) > '${count}'
if [ "$n" -lt ${failures} ]; then
${failure}
fi
for a; do case "$a" in --print-to-pdf=*) printf '%%PDF-1.4\\n' > "\${a#--print-to-pdf=}" ;; esac; done
echo '<pre id="probe-out">"printed"</pre>'
`,
    { mode: 0o755 },
  );
  return { chrome, launches: () => Number(readFileSync(count, 'utf8')) };
}
// Runs `body` with CHROME_PATH naming a stand-in, and forgets the retries it caused. `body` gets a
// function that lists them, apart from any real one earlier in the run.
async function withChrome(chrome, body) {
  const real = process.env.CHROME_PATH;
  const before = retried.length;
  process.env.CHROME_PATH = chrome;
  try {
    return await body(() => retried.slice(before));
  } finally {
    if (real === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = real;
    retried.length = before;
  }
}

test("a launch that aborts unable to load Chrome's framework runs once more, and the suite names its test (#164)", async (t) => {
  const dir = workspace();
  assert.equal(retrySummary([]), '');

  let fake = standInChrome(1);
  await withChrome(fake.chrome, async (faked) => {
    const r = run(join(dir, 'sample.md'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fake.launches(), 2);
    assert.deepEqual(faked(), [t.name]);

    fake = standInChrome(1);
    process.env.CHROME_PATH = fake.chrome;
    const async = await runAsync(join(dir, 'sample.md'));
    assert.equal(async.status, 0, async.stderr);
    assert.equal(fake.launches(), 2);

    fake = standInChrome(1);
    process.env.CHROME_PATH = fake.chrome;
    writeFileSync(join(dir, 'page.html'), '<body></body>');
    assert.equal(probeInChrome(join(dir, 'page.html'), dir), 'printed');
    assert.equal(fake.launches(), 2);

    assert.deepEqual(faked(), [t.name, t.name, t.name]);
    assert.equal(
      retrySummary(faked()),
      "\nA Chrome launch aborted during this run, unable to load Chrome's framework. This test ran a launch a second time because of it:\n" +
        `  ${t.name}\n` +
        'One that still failed is likely Chrome, not the change: run it again alone.\n',
    );
  });
});

test('a launch that aborts that way twice fails its test, after two tries (#164)', async () => {
  const dir = workspace();
  const fake = standInChrome(99);
  await withChrome(fake.chrome, (faked) => {
    const r = run(join(dir, 'sample.md'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Chrome quit before printing \(stopped by SIGABRT\)/);
    assert.equal(fake.launches(), 2);
    assert.equal(faked().length, 1);
  });
});

test('a Chrome that quits for another reason is not run again (#164)', async () => {
  const dir = workspace();
  const dyld = LOST_FRAMEWORK.split('\n')[0];
  for (const [what, failure] of [
    ['aborts without the dyld error', "echo 'Check failed' >&2\nkill -ABRT $$"],
    ['exits with the dyld error', `${dyld}\nexit 3`],
    ['is killed with the dyld error', `${dyld}\nkill -KILL $$`],
    ['exits and says nothing', 'exit 1'],
  ]) {
    const fake = standInChrome(99, failure);
    await withChrome(fake.chrome, async (faked) => {
      for (const r of [run(join(dir, 'sample.md')), await runAsync(join(dir, 'sample.md'))]) {
        assert.equal(r.status, 1, what);
        assert.match(r.stderr, /Chrome quit before printing/, what);
      }
      assert.equal(fake.launches(), 2, what);
      assert.deepEqual(faked(), [], what);
    });
  }
});

test('a test file hands npm test the tests whose launch ran again, and run alone names them itself (#164)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const file = (env) =>
      spawnSync(process.execPath, ['--input-type=module', '-e', `import { retried } from ${JSON.stringify(pathToFileURL(join(ROOT, 'test', 'helpers.js')).href)}; retried.push('one', 'two');`], { encoding: 'utf8', env });
    const { MD2PDF_TEST_RETRIED, ...alone } = process.env;
    const list = join(dir, 'retried');
    const handed = file({ ...alone, MD2PDF_TEST_RETRIED: list });
    assert.equal(handed.status, 0, handed.stderr);
    assert.equal(readFileSync(list, 'utf8'), 'one\ntwo\n');
    assert.ok(!handed.stdout.includes(retrySummary(['one', 'two'])), 'named twice');
    const own = file(alone);
    assert.equal(own.status, 0, own.stderr);
    assert.ok(own.stdout.includes(retrySummary(['one', 'two'])), own.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Chrome that fails to start leaves nothing in the temp folder', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  try {
    const r = spawnSync(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp, CHROME_PATH: '/nonexistent/chrome' },
    });
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome couldn't start: there's no file at CHROME_PATH (ENOENT). ` +
        'Check that it names a Chrome-based browser.\n' +
        '  Chrome: /nonexistent/chrome\n',
    );
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a Chrome that fails says so plainly, names the Chrome it ran and keeps its output below', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const bin = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const convert = (chrome) =>
    spawnSync(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp, CHROME_PATH: chrome },
    });
  try {
    // Quits early, as a Chrome that is updating itself can.
    const quits = join(bin, 'quits');
    writeFileSync(quits, `#!/bin/sh\necho 'first line from Chrome' >&2\necho 'second line' >&2\nexit 3\n`, { mode: 0o755 });
    let r = convert(quits);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome quit before printing (exit 3). It may be updating; try again in a moment.\n` +
        '  If it keeps failing, set CHROME_PATH to a different Chrome-based browser.\n' +
        `  Chrome: ${quits}\n` +
        "  Chrome's output:\n    first line from Chrome\n    second line\n",
    );
    assert.equal(existsSync(join(tmp, 'out.pdf')), false);

    // Stopped by a signal.
    const killed = join(bin, 'killed');
    writeFileSync(killed, '#!/bin/sh\nkill -KILL $$\n', { mode: 0o755 });
    r = convert(killed);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome quit before printing \(stopped by SIGKILL\)\. It may be updating; try again in a moment\.\n/);

    // Exits cleanly without printing, and says nothing.
    const silent = join(bin, 'silent');
    writeFileSync(silent, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    r = convert(silent);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome quit without printing\. It may be updating; try again in a moment\.\n {2}If it keeps failing, set CHROME_PATH/);
    assert.doesNotMatch(r.stderr, /Chrome's output/);

    // Can't be spawned: it's there, but not executable.
    const stuck = join(bin, 'stuck');
    writeFileSync(stuck, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    r = convert(stuck);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(
      r.stderr,
      `md2pdf: ${join(FIXTURES, 'sample.md')}: Chrome couldn't start: the file at CHROME_PATH can't be run (EACCES). ` +
        `Check that it names a Chrome-based browser.\n  Chrome: ${stuck}\n`,
    );

    // Names a folder, as when CHROME_PATH is the app rather than the program inside it.
    const app = join(bin, 'Google Chrome.app');
    mkdirSync(app);
    r = convert(app);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome couldn't start: CHROME_PATH names a folder \(EACCES\)\. For an app, give the program inside it, such as \/Applications\/Google Chrome\.app\/Contents\/MacOS\/Google Chrome\.\n {2}Chrome: /);

    // Under a file, which spawn() throws for rather than reporting as an 'error' event.
    r = convert(join(stuck, 'chrome'));
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome couldn't start: there's no file at CHROME_PATH \(ENOTDIR\)\. Check that it names a Chrome-based browser\.\n {2}Chrome: /);

    // In a folder md2pdf can't read, so it can't tell whether CHROME_PATH is a folder.
    const locked = join(bin, 'locked');
    mkdirSync(locked, { mode: 0o000 });
    try {
      r = convert(join(locked, 'chrome'));
    } finally {
      chmodSync(locked, 0o755);
    }
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /: Chrome couldn't start: the file at CHROME_PATH can't be run \(EACCES\)\. Check that it names/);
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Control + C while Chrome prints stops it and leaves nothing in the temp folder', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  const bin = mkdtempSync(join(tmpdir(), 'md2pdf-test-'));
  // A stand-in Chrome that says it has started, then prints forever. Like headless Chrome after a
  // SIGINT, it ignores SIGINT and SIGTERM.
  const started = join(bin, 'started');
  const chrome = join(bin, 'chrome');
  writeFileSync(
    chrome,
    `#!/bin/sh\ntrap '' INT TERM HUP\necho $$ > '${started}.part' && mv '${started}.part' '${started}'\nexec sleep 60\n`,
    { mode: 0o755 },
  );

  // In its own process group, so the interrupt can reach md2pdf and Chrome together as a terminal's does.
  const cli = spawn(process.execPath, [CLI, '-o', join(tmp, 'out.pdf'), join(FIXTURES, 'sample.md')], {
    env: { ...process.env, TMPDIR: tmp, CHROME_PATH: chrome },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  });
  let stderr = '';
  cli.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((done) => cli.on('exit', (code, signal) => done({ code, signal })));
  try {
    for (let i = 0; i < 400 && !existsSync(started); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(started), `the stand-in Chrome started\n${stderr}`);
    const chromePid = Number(readFileSync(started, 'utf8'));
    assert.ok(readdirSync(tmp).some((f) => f.startsWith('md2pdf-chrome-')), 'the profile exists while Chrome runs');

    process.kill(-cli.pid, 'SIGINT');
    const exit = await exited;
    assert.deepEqual(exit, { code: null, signal: 'SIGINT' }, `${JSON.stringify(exit)}\n${stderr}`);
    assert.deepEqual(readdirSync(tmp), []);
    assert.throws(() => process.kill(chromePid, 0), { code: 'ESRCH' }, 'Chrome was stopped');
  } finally {
    try {
      process.kill(-cli.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
    rmSync(bin, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});
