// Real browser measurement for the miniature Calendar fixture.
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { tmpdir } = require('node:os');

function browserPath() {
  const locations = [process.env.QS_EVAL_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  const browser = locations.find(path => path && existsSync(path));

  if (!browser) throw new Error('Set QS_EVAL_CHROME to a Chrome or Chromium executable.');

  return browser;
}

function measure(directory) {
  const profile = mkdtempSync(join(tmpdir(), 'qs-calendar-browser-'));
  const probe = join(directory, 'measure.html');
  writeFileSync(probe, `<!doctype html><meta charset="utf-8"><iframe id="frame" width="320" height="500" style="border:0" src="calendar.html"></iframe><pre id="result"></pre><script>
    const frame = document.getElementById('frame');
    frame.onload = () => {
      const doc = frame.contentDocument;
      const reason = doc.querySelector('.reason');
      const actions = [...doc.querySelectorAll('button')];
      const visible = element => { const r = element.getBoundingClientRect(); return r.left >= 0 && r.right <= 320 && r.width > 0 && r.height > 0; };
      const style = frame.contentWindow.getComputedStyle(reason);
      doc.getElementById('details').click();
      const detailsAction = doc.getElementById('status').textContent === 'Details opened';
      doc.getElementById('close').click();
      document.getElementById('result').textContent = JSON.stringify({ width: doc.documentElement.clientWidth,
        noOverflow: doc.documentElement.scrollWidth <= 320 && reason.scrollWidth <= reason.clientWidth,
        reasonVisible: visible(reason) && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && style.textOverflow !== 'ellipsis' && style.webkitLineClamp === 'none' && reason.scrollHeight <= reason.clientHeight + 1,
        typography: style.fontSize === '16px', actionsVisible: actions.length === 2 && actions.every(visible),
        detailsAction, closeAction: doc.getElementById('status').textContent === 'Closed' });
    };
  </script>`);

  try {
    const run = spawnSync(browserPath(), ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-extensions', '--allow-file-access-from-files', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--user-data-dir=' + profile, '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(probe).href],
    { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, HOME: profile, TMPDIR: profile, LANG: 'C.UTF-8' } });

    if (run.error) throw new Error('Browser measurement failed or timed out.');
    const result = run.stdout?.match(/<pre id="result">(\{[^<]+\})<\/pre>/);

    if (!result) throw new Error('Browser did not return a viewport measurement.');

    return JSON.parse(result[1]);
  } finally {
    rmSync(profile, { recursive: true, force: true });
    rmSync(probe, { force: true });
  }
}

module.exports = { browserPath, measure };

if (require.main === module) {
  const result = measure(__dirname);
  console.log(result);

  if (result.width !== 320 || Object.entries(result).some(([key, value]) => key !== 'width' && value !== true)) process.exitCode = 1;
}
