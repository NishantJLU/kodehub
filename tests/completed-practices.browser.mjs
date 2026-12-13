import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  let staged = [];
  let head = 'initial';
  let commits = 0;
  const pathsByCommit = [];
  const blobSha = (content) => createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0${content}`).digest('hex');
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
    const endpoint = new URL(request.url()).pathname;
    if (endpoint.endsWith('/git/ref/heads/main')) return json({ object: { sha: head } });
    if (request.method() === 'GET' && endpoint.endsWith(`/git/commits/${head}`)) return json({ tree: { sha: head } });
    if (request.method() === 'GET' && endpoint.includes('/git/trees/')) {
      return json({ tree: [...files].map(([filePath, content]) => ({
        path: filePath, type: 'blob', sha: blobSha(content),
      })) });
    }
    if (endpoint.endsWith('/git/trees') && request.method() === 'POST') {
      const payload = request.postDataJSON();
      assert.equal(payload.base_tree, head);
      staged = payload.tree;
      return json({ sha: 'staged-tree' }, 201);
    }
    if (endpoint.endsWith('/git/commits') && request.method() === 'POST') {
      assert.deepEqual(request.postDataJSON().parents, [head]);
      return json({ sha: `commit-${commits + 1}`, html_url: 'https://github.com/fixture/progress/commit/fixture' }, 201);
    }
    if (endpoint.endsWith('/git/refs/heads/main') && request.method() === 'PATCH') {
      assert.equal(request.postDataJSON().force, false);
      for (const { path: filePath, content } of staged) files.set(filePath, content);
      head = request.postDataJSON().sha;
      pathsByCommit.push(staged.map((file) => file.path));
      commits++;
      return json({ object: { sha: head } });
    }
    assert.notEqual(request.method(), 'PUT', 'Routine sync should avoid per-file writes');
    if (path && files.has(path)) {
      const content = files.get(path);
      return json({ sha: blobSha(content), content: Buffer.from(content).toString('base64'), encoding: 'base64' });
    }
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
  dashboard.setDefaultTimeout(15000);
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
  assert.equal(commits, 2);
  assert.ok(pathsByCommit.every((paths) => paths.includes('README.md') && paths.includes('COMPLETED-PRACTICES.md')));
  const readme = files.get('README.md');
  assert.match(readme, /### Completed practices/);
  assert.match(readme, /\| Linux \(Level 4\) \| 2026-12-10 \|/);
  assert.equal(readme.match(/\| Git \(Level 1\) \| 2026-12-05 \|/g)?.length, 1);
  assert.match(readme, /\| 100 Days of Cloud \(AWS\) \| 2026-12-09 \|/);
  assert.match(readme, /\| AI \(Level 1\) \| 2026-12-02 \|/);
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html?tab=solutions&source=${encodeURIComponent('https://app.kodekloud.com/learn/course/example?token=fixture')}`);
  const saveSolution = dashboard.getByRole('button', { name: 'Save solution', exact: true });
  const editor = dashboard.getByLabel('Code, commands, or notes');
  await dashboard.getByLabel('Practice title').fill('Private scratchpad');
  await editor.fill('Local only.');
  await saveSolution.click();
  await dashboard.getByText('Markdown notes · Local only').waitFor();

  await dashboard.getByLabel('Practice title').fill('Read file permissions');
  await dashboard.getByLabel('Format', { exact: true }).selectOption('sh');
  await editor.fill('stat example.txt\n');
  await dashboard.getByRole('checkbox', { name: /Include on GitHub/ }).check();
  await saveSolution.click();
  await dashboard.getByText('Shell · Published').waitFor();
  assert.equal(commits, 3);
  const uploaded = [...files].filter(([path]) => path.startsWith('Solutions/'));
  assert.equal(uploaded.length, 2);
  const solutionFile = uploaded.find(([path]) => path.endsWith('/solution.sh'));
  const solutionReadme = uploaded.find(([path]) => path.endsWith('/README.md'));
  assert.equal(solutionFile?.[1], 'stat example.txt\n');
  assert.match(solutionReadme?.[1] ?? '', /https:\/\/app.kodekloud.com\/learn\/course\/example>/);
  assert.match(files.get('README.md'), /Browse published solutions/);
  console.log('Solution save and automatic GitHub upload passed.');
  console.log('Completed-tab browser test passed.');
} finally {
  await browser.close();
}
