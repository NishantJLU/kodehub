import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('../dist', import.meta.url));
const fixture = await readFile(new URL('./fixtures/completed-practice.html', import.meta.url), 'utf8');
const browser = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const files = new Map();
  await browser.route('https://engineer.kodekloud.com/practice', (route) =>
    route.fulfill({ contentType: 'text/html', body: fixture }));
  await browser.route('https://api.github.com/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split('/contents/')[1];
    const json = (body, status = 200) => route.fulfill({ json: body, status });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, PUT, OPTIONS',
      'access-control-allow-headers': '*',
    } });
    if (request.method() === 'PUT' && path) {
      files.set(path, request.postDataJSON().content);
      return json({ commit: { sha: 'fixture', html_url: 'https://github.com/fixture/progress/commit/fixture' } }, 201);
    }
    if (path && files.has(path)) return json({ sha: 'fixture', content: files.get(path), encoding: 'base64' });
    if (request.url().includes('/git/trees/')) return json({ tree: [] });
    if (request.url().endsWith('/rate_limit')) return json({});
    return json({ message: 'Not found' }, 404);
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({
    githubConfig: {
      token: 'fixture-only',
      autoSync: false,
      selectedRepo: { name: 'progress', full_name: 'fixture/progress', default_branch: 'main' },
    },
  }));

  const practice = await browser.newPage();
  await practice.goto('https://engineer.kodekloud.com/practice');
  const dashboard = await browser.newPage();
  const extensionId = new URL(worker.url()).hostname;
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html?tab=completed`);
  await dashboard.getByText('0 of 3 published', { exact: false }).waitFor();
  assert.equal(files.has('README.md'), false);
  await worker.evaluate(async () => {
    const { githubConfig } = await chrome.storage.local.get('githubConfig');
    await chrome.storage.local.set({ githubConfig: { ...githubConfig, autoSync: true } });
  });
  // Revisit the same completed cards without changing the DOM.
  await practice.evaluate(() => window.dispatchEvent(new Event('focus')));
  await dashboard.getByText('3 of 3 published', { exact: false }).waitFor();
  await practice.evaluate(() => {
    const template = document.querySelector('#new-practice');
    template.parentElement.append(template.content.cloneNode(true));
  });
  await dashboard.getByText('4 of 4 published', { exact: false }).waitFor();
  const readme = Buffer.from(files.get('README.md'), 'base64').toString('utf8');
  assert.match(readme, /### Completed practices/);
  assert.match(readme, /\| Linux \(Level 4\) \| 2026-12-10 \|/);
  assert.equal(readme.match(/\| Git \(Level 1\) \| 2026-12-05 \|/g)?.length, 1);
  assert.match(readme, /\| 100 Days of Cloud \(AWS\) \| 2026-12-09 \|/);
  assert.match(readme, /\| AI \(Level 1\) \| 2026-12-02 \|/);
  console.log('Completed-tab browser test passed.');
} finally {
  await browser.close();
}
