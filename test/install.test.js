import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, readdirSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ROOT, CLI, FIXTURES, SUITE_TMP } from './helpers.js';

// Runs the Quick Action's script with a stand-in md2pdf that prints `stderr`, then the path of a PDF if
// `ok`, and with stand-ins for open and osascript. Returns the arguments each of those was called with.
function quickAction({ stderr, ok }, files) {
  const home = mkdtempSync(join(tmpdir(), 'md2pdf-home-'));
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  const script = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  script('md2pdf', `printf '%s\\n' ${stderr.map((line) => `"${line}"`).join(' ')} >&2\n${ok ? 'echo "${1%.md}.pdf"' : 'exit 1'}`);
  for (const name of ['open', 'osascript']) script(name, `printf '%s\\n' "$@" >> "${home}/${name}.log"`);
  const r = spawnSync('/bin/zsh', [join(ROOT, 'quick-action', 'convert.sh'), ...files], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
  const log = (name) => (existsSync(join(home, `${name}.log`)) ? readFileSync(join(home, `${name}.log`), 'utf8') : '');
  return { opened: log('open'), notified: log('osascript') };
}

test('the Quick Action opens the PDF of a conversion that printed a warning (#104)', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  const warning = 'md2pdf: config style $1 no longer exists; using github';
  let r = quickAction({ stderr: [warning], ok: true }, ['/docs/my note.md']);
  assert.equal(r.opened, '/docs/my note.pdf\n');
  assert.equal(r.notified, '');
  r = quickAction({ stderr: [warning], ok: true }, ['/docs/a.md', '/docs/b.md']);
  assert.equal(r.opened, '');
  assert.match(r.notified, /^Created 2 PDFs$/m);
});

test('the Quick Action shows the error of a failed conversion, not the warnings before it (#104)', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  const r = quickAction({ stderr: ['md2pdf: a warning', 'md2pdf: $1: No such file: $1'], ok: false }, ['/docs/[gone]*.md']);
  assert.equal(r.opened, '');
  assert.match(r.notified, /^md2pdf: 1 failed$/m);
  assert.match(r.notified, /^\[gone\]\*\.md: No such file: \/docs\/\[gone\]\*\.md$/m);
  assert.doesNotMatch(r.notified, /a warning/);
});

test("the Quick Action shows only an error's first line, not the details below it (#121)", { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  const r = quickAction({
    stderr: [
      'md2pdf: $1: Chrome quit before printing (exit 1). It may be updating; try again in a moment.',
      '  If it keeps failing, set CHROME_PATH to a different Chrome-based browser.',
      '  Chrome: /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      "  Chrome's output:",
      '    [1129/120000.1:ERROR:something] boom',
    ],
    ok: false,
  }, ['/docs/note.md']);
  assert.match(r.notified, /^md2pdf: 1 failed\nnote\.md: Chrome quit before printing \(exit 1\)\. It may be updating; try again in a moment\.\n$/m);
  assert.doesNotMatch(r.notified, /CHROME_PATH|Chrome:|boom/);
});

// Runs md2pdf as if only `apps` (paths under /Applications or ~/Applications) were installed, with HOME set to
// `home`, which also holds the temp folders md2pdf leaves when it exits early. Instead of starting Chrome,
// md2pdf prints "chose <program>" and exits 3.
function chooseChrome(home, apps) {
  const hook =
    "import fs from 'node:fs'; import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';" +
    `const apps = new Set(${JSON.stringify(apps)}); const real = fs.existsSync;` +
    `fs.existsSync = (p) => (/\\/Applications\\//.test(String(p)) ? apps.has(String(p)) : real(p));` +
    "cp.spawn = (program) => { process.stderr.write('chose ' + program + '\\n'); process.exit(3); };" +
    'syncBuiltinESMExports();';
  const env = { ...process.env, HOME: home, TMPDIR: home };
  delete env.CHROME_PATH;
  return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(hook)}`, CLI, join(FIXTURES, 'sample.md')], {
    encoding: 'utf8',
    env,
  });
}

test('md2pdf finds a browser in ~/Applications, preferring /Applications only for the same browser (#146)', () => {
  const home = mkdtempSync(join(tmpdir(), 'md2pdf-home-'));
  const program = (folder, app) => join(folder, `${app}.app/Contents/MacOS/${app}`);
  const mine = (app) => program(join(home, 'Applications'), app);
  const chosen = (apps) => {
    const r = chooseChrome(home, apps);
    assert.equal(r.status, 3, r.stderr);
    return r.stderr.match(/^chose (.*)$/m)[1];
  };
  try {
    // Only in ~/Applications, for each browser md2pdf looks for.
    for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']) {
      assert.equal(chosen([mine(app)]), mine(app));
    }
    // The same browser in both folders: /Applications wins.
    assert.equal(chosen([program('/Applications', 'Google Chrome'), mine('Google Chrome')]), program('/Applications', 'Google Chrome'));
    // A browser md2pdf prefers wins from ~/Applications over one it prefers less in /Applications.
    assert.equal(chosen([program('/Applications', 'Microsoft Edge'), mine('Google Chrome')]), mine('Google Chrome'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("with no Chrome, the first line says to install it, and only the details mention CHROME_PATH (#137)", { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  // Nothing in /Applications or ~/Applications, as on a Mac without Chrome.
  const home = mkdtempSync(join(tmpdir(), 'md2pdf-home-'));
  let cli;
  try {
    cli = chooseChrome(home, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(cli.status, 1);
  assert.equal(
    cli.stderr,
    "md2pdf: Couldn't find Chrome in Applications. Install Google Chrome there.\n" +
      '  md2pdf looks in /Applications and ~/Applications for Google Chrome, Chromium, Microsoft Edge, Brave Browser or Google Chrome Canary.\n' +
      '  To use a browser installed elsewhere, set CHROME_PATH to the program inside its app:\n' +
      '    CHROME_PATH="/path/to/Google Chrome.app/Contents/MacOS/Google Chrome" md2pdf notes.md\n',
  );
  const r = quickAction({ stderr: cli.stderr.trimEnd().split('\n'), ok: false }, ['/docs/note.md']);
  assert.match(r.notified, /^md2pdf: 1 failed\nnote\.md: Couldn't find Chrome in Applications\. Install Google Chrome there\.\n$/m);
  assert.doesNotMatch(r.notified, /CHROME_PATH/);
});

// install.sh's lines that point the workflow at convert.sh, run on a copy of the workflow as if md2pdf
// were in `root`. Returns the command the Quick Action would then run.
function installedCommand(root) {
  const dir = mkdtempSync(join(tmpdir(), 'md2pdf-install-'));
  cpSync(join(ROOT, 'quick-action', 'Convert to PDF.workflow'), join(dir, 'w.workflow'), { recursive: true });
  const lines = readFileSync(join(ROOT, 'install.sh'), 'utf8').split('\n').filter((line) => /^script_path=|__CONVERT_SCRIPT__\|/.test(line));
  assert.ok(lines.length >= 2 && lines.at(-1).includes('sed'), lines.join('\n'));
  const r = spawnSync('/bin/zsh', ['-c', ['set -eu', ...lines].join('\n')], { encoding: 'utf8', env: { ...process.env, ROOT: root, WORKFLOW: join(dir, 'w.workflow') } });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(join(dir, 'w.workflow', 'Contents', 'document.wflow'), 'utf8').match(/<string>(exec [^<]*)<\/string>/)[1];
}

test('install.sh points the Quick Action at convert.sh from a folder with & in its path (#104)', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  assert.equal(installedCommand('/Users/x/md2pdf'), 'exec "/Users/x/md2pdf/quick-action/convert.sh" "$@"');
  assert.equal(installedCommand('/Users/x/R&D/md2pdf'), 'exec "/Users/x/R&amp;D/md2pdf/quick-action/convert.sh" "$@"');
  assert.equal(installedCommand('/Users/x/a\\b|c & d'), 'exec "/Users/x/a\\b|c &amp; d/quick-action/convert.sh" "$@"');
});

// A home folder for uninstall.sh, in the suite's temp folder and with a space in its name, holding what
// install.sh installs.
function uninstallHome() {
  const home = mkdtempSync(join(tmpdir(), 'md2pdf home '));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'md2pdf'), '');
  mkdirSync(join(home, 'Library', 'Services', 'Convert to PDF.workflow', 'Contents'), { recursive: true });
  return home;
}
const saveStyle = (dir, name = 'config.json') => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), '{"style":"classic"}\n');
  return join(dir, name);
};
const PBS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>NSServicesStatus</key><dict>
<key>(null) - Convert to PDF - runWorkflowAsService</key><dict><key>key_equivalent</key><string>@~^p</string></dict>
<key>(null) - Other Service - runWorkflowAsService</key><dict/>
</dict></dict></plist>
`;

// Runs uninstall.sh with HOME set to `home`. The environment is built from scratch, never from process.env:
// an XDG_CONFIG_HOME or ZDOTDIR from the shell running the tests would point the script at the real config.
// The real `defaults` edits the real Services prefs whatever HOME says, so a stand-in comes first on PATH,
// and pbs, which the script runs by its absolute path, is swapped for a stand-in in a copy of the script.
function uninstall(home, env = {}, cwd = home, { exportFails = false } = {}) {
  for (const path of [home, cwd, ...Object.values(env)]) {
    if (path) assert.ok((path.startsWith('/') ? join(path) : join(cwd, path)).startsWith(`${SUITE_TMP}/`), path);
  }
  const stubs = mkdtempSync(join(tmpdir(), 'md2pdf-stubs-'));
  writeFileSync(join(stubs, 'pbs.plist'), PBS_PLIST);
  const stub = (name, body) => writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('defaults', `printf '%s\\n' "$*" >> '${stubs}/defaults.log'
case "$1 $2" in
  'export pbs') ${exportFails ? 'exit 1' : `cp '${stubs}/pbs.plist' "$3"`} ;;
  'import pbs') cp "$3" '${stubs}/imported.plist' ;;
  *) exit 1 ;;
esac`);
  stub('pbs', `printf '%s\\n' "$*" >> '${stubs}/pbs.log'`);
  const source = readFileSync(join(ROOT, 'uninstall.sh'), 'utf8');
  const script = source.replaceAll('/System/Library/CoreServices/pbs', join(stubs, 'pbs'));
  assert.notEqual(script, source);
  // A backstop: no path from the root in the script but these. It can't catch every way out of HOME.
  const allowed = [join(stubs, 'pbs'), '2>/dev/null', '${TMPDIR:-/tmp}/', '!= /*', '== /*', '== / ]]'];
  const rest = allowed.reduce((text, path) => text.replaceAll(path, ''), script.split('\n').slice(1).join('\n'));
  assert.doesNotMatch(rest, /(^|[^\w.$~])\//m);
  writeFileSync(join(stubs, 'uninstall.sh'), script);
  const childEnv = { HOME: home, PATH: `${stubs}:/usr/bin:/bin`, TMPDIR: SUITE_TMP, ...env };
  const which = spawnSync('/bin/zsh', ['-f', '-c', 'whence -p defaults'], { encoding: 'utf8', env: childEnv, cwd });
  assert.equal(which.stdout, `${join(stubs, 'defaults')}\n`);
  const r = spawnSync('/bin/zsh', ['-f', join(stubs, 'uninstall.sh')], { encoding: 'utf8', env: childEnv, cwd });
  const log = (name) => (existsSync(join(stubs, name)) ? readFileSync(join(stubs, name), 'utf8') : '');
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, defaults: log('defaults.log'), pbs: log('pbs.log'), imported: log('imported.plist') };
}
const zsh = { skip: !existsSync('/bin/zsh') && 'needs zsh' };

test('uninstall.sh removes the launcher, the Quick Action, its shortcut and the saved style (#104)', zsh, () => {
  const home = uninstallHome();
  const config = saveStyle(join(home, '.config', 'md2pdf'));
  const r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(home, '.local', 'bin', 'md2pdf')));
  assert.ok(!existsSync(join(home, 'Library', 'Services', 'Convert to PDF.workflow')));
  assert.ok(!existsSync(join(home, '.config', 'md2pdf')));
  assert.ok(existsSync(join(home, '.config')));
  assert.equal(r.stdout, `Removed ${config}\nmd2pdf uninstalled.\n`);
  assert.match(r.defaults, /^export pbs (.+)\nimport pbs \1\n$/);
  assert.ok(r.defaults.startsWith(`export pbs ${SUITE_TMP}/`), r.defaults);
  assert.doesNotMatch(r.imported, /Convert to PDF/);
  assert.match(r.imported, /Other Service/);
  assert.equal(r.pbs, '-update\n');
  assert.deepEqual(readdirSync(SUITE_TMP).filter((name) => name.startsWith('md2pdf-pbs')), []);

  const again = uninstall(home);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, 'md2pdf uninstalled.\n');
});

test('uninstall.sh removes only config.json, never anything else in its folder (#104)', zsh, () => {
  let home = uninstallHome();
  let dir = join(home, '.config', 'md2pdf');
  const config = saveStyle(dir);
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  let r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(config));
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8'), 'mine');

  // A config.json that isn't a file is kept, with what's in it.
  home = uninstallHome();
  dir = join(home, '.config', 'md2pdf', 'config.json');
  saveStyle(dir, 'inside.json');
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'inside.json')));
  assert.equal(r.stdout, `Kept ${dir}: not a file\nmd2pdf uninstalled.\n`);

  // A config.json that is a link goes, and what it links to stays.
  home = uninstallHome();
  const target = saveStyle(join(home, 'dotfiles'), 'style.json');
  mkdirSync(join(home, '.config', 'md2pdf'), { recursive: true });
  symlinkSync(target, join(home, '.config', 'md2pdf', 'config.json'));
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(home, '.config', 'md2pdf')));
  assert.equal(readFileSync(target, 'utf8'), '{"style":"classic"}\n');

  // Through a linked md2pdf folder, only config.json goes; the link stays.
  home = uninstallHome();
  const linked = mkdtempSync(join(tmpdir(), 'md2pdf-linked-'));
  saveStyle(linked);
  mkdirSync(join(home, '.config'));
  symlinkSync(linked, join(home, '.config', 'md2pdf'));
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(linked), []);
  assert.deepEqual(readdirSync(join(home, '.config')), ['md2pdf']);

  // Through a linked ~/.config, as a dotfiles manager makes, only config.json goes.
  home = uninstallHome();
  const dotfiles = mkdtempSync(join(tmpdir(), 'md2pdf-dotfiles-'));
  saveStyle(join(dotfiles, 'md2pdf'));
  writeFileSync(join(dotfiles, 'other.conf'), 'mine');
  symlinkSync(dotfiles, join(home, '.config'));
  r = uninstall(home);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(dotfiles), ['other.conf']);
});

test('uninstall.sh removes the saved style from XDG_CONFIG_HOME and ~/.config (#104)', zsh, () => {
  let home = uninstallHome();
  const xdg = mkdtempSync(join(tmpdir(), 'md2pdf xdg '));
  const xdgConfig = saveStyle(join(xdg, 'md2pdf'));
  let config = saveStyle(join(home, '.config', 'md2pdf'));
  let r = uninstall(home, { XDG_CONFIG_HOME: xdg });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(xdg), []);
  assert.ok(!existsSync(config));
  assert.equal(r.stdout, `Removed ${xdgConfig}\nRemoved ${config}\nmd2pdf uninstalled.\n`);

  // Empty counts as unset, as in the CLI.
  config = saveStyle(join(home, '.config', 'md2pdf'));
  r = uninstall(home, { XDG_CONFIG_HOME: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Removed ${config}\nmd2pdf uninstalled.\n`);

  // ~/.config named twice, however it's spelled, is cleaned once.
  const kept = join(home, '.config', 'md2pdf', 'config.json');
  mkdirSync(kept, { recursive: true });
  r = uninstall(home, { XDG_CONFIG_HOME: `${home}/.config/` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Kept ${kept}: not a file\nmd2pdf uninstalled.\n`);

  // A relative XDG_CONFIG_HOME names no one folder, so it's skipped.
  home = uninstallHome();
  const cwd = mkdtempSync(join(tmpdir(), 'md2pdf-cwd-'));
  const relative = saveStyle(join(cwd, 'rel', 'md2pdf'));
  r = uninstall(home, { XDG_CONFIG_HOME: 'rel' }, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(relative));
  assert.match(r.stdout, /^Skipped XDG_CONFIG_HOME \(rel\): not an absolute path$/m);
});

test('uninstall.sh keeps a config file named by MD2PDF_CONFIG, unless it is the standard one (#104)', zsh, () => {
  let home = uninstallHome();
  const mine = saveStyle(join(home, '.config', 'md2pdf'), 'mine.json');
  let config = saveStyle(join(home, '.config', 'md2pdf'));
  let r = uninstall(home, { MD2PDF_CONFIG: mine });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(mine));
  assert.equal(r.stdout, `Removed ${config}\nKept ${mine} (set by MD2PDF_CONFIG)\nmd2pdf uninstalled.\n`);

  home = uninstallHome();
  config = saveStyle(join(home, '.config', 'md2pdf'));
  r = uninstall(home, { MD2PDF_CONFIG: config });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Removed ${config}\nmd2pdf uninstalled.\n`);
});

test('uninstall.sh removes nothing when HOME is not an absolute path to a folder (#104)', zsh, () => {
  const cwd = mkdtempSync(join(tmpdir(), 'md2pdf-cwd-'));
  const config = saveStyle(join(cwd, 'home', '.config', 'md2pdf'));
  writeFileSync(join(cwd, 'file'), '');
  for (const home of ['home', join(cwd, 'file'), join(cwd, 'gone')]) {
    const r = uninstall(home, {}, cwd);
    assert.ok(existsSync(config), home);
    assert.equal(r.defaults, '', home);
    assert.equal(r.status, 1, home);
    assert.equal(r.stderr, `uninstall.sh: HOME (${home}) isn't a home folder; nothing removed.\n`);
  }
});

test('uninstall.sh says so when it can\'t read the shortcut (#104)', zsh, () => {
  const r = uninstall(uninstallHome(), {}, undefined, { exportFails: true });
  assert.match(r.defaults, /^export pbs .+\n$/);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "Kept the keyboard shortcut: couldn't read the Services preferences\nmd2pdf uninstalled, except what's listed above.\n");
});

test('uninstall.sh carries on past a file it can\'t remove, then says so (#104)', zsh, () => {
  const home = uninstallHome();
  const dir = join(home, '.config', 'md2pdf');
  const config = saveStyle(dir);
  chmodSync(dir, 0o555);
  try {
    const r = uninstall(home);
    assert.ok(existsSync(config));
    assert.ok(!existsSync(join(home, 'Library', 'Services', 'Convert to PDF.workflow')));
    assert.match(r.defaults, /^export pbs (.+)\nimport pbs \1\n$/);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /config\.json: Permission denied\n/);
    assert.match(r.stderr, /^md2pdf uninstalled, except what's listed above\.$/m);
    assert.equal(r.stdout, '');
  } finally {
    chmodSync(dir, 0o755);
  }
});
