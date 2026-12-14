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
  let rejectFirstPush = true;
  let refConflicts = 0;
  const branchReads = [];
  const cachedRefs = new Map();
  let pauseNextPatch;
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
    if (endpoint.endsWith('/git/ref/heads/main')) {
      branchReads.push(head);
      // Serve a cached tip for repeated requests to the same branch-ref URL.
      const sha = cachedRefs.get(request.url()) ?? head;
      cachedRefs.set(request.url(), sha);
      return route.fulfill({
        json: { object: { sha } },
        headers: { 'cache-control': 'public, max-age=60' },
      });
    }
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
      if (rejectFirstPush) {
        rejectFirstPush = false;
        refConflicts++;
        head = 'external-commit';
        files.set('external-notes.md', 'An unrelated file');
        files.set('COMPLETED-PRACTICES.md', [
          '### Completed practices', '',
          '| Practice | Completed |', '| --- | --- |',
          '| Terraform (Level 1) | 2026-12-01 |', '',
        ].join('\n'));
        return json({ message: 'Update is not a fast forward' }, 422);
      }
      if (pauseNextPatch) {
        const pause = pauseNextPatch;
        pauseNextPatch = undefined;
        await pause();
      }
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
  assert.equal(refConflicts, 1);
  assert.deepEqual(branchReads.slice(0, 2), ['initial', 'external-commit']);
  assert.equal(files.get('external-notes.md'), 'An unrelated file');
  assert.ok(pathsByCommit.every((paths) => paths.includes('README.md') && paths.includes('COMPLETED-PRACTICES.md')));
  const readme = files.get('README.md');
  assert.match(readme, /### Completed practices/);
  assert.match(readme, /\| Terraform \(Level 1\) \| 2026-12-01 \|/);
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
  // Switch to an active card while the extension UI stays in a different tab.
  // A baseline and two DOM updates are enough to record and publish new tasks.
  const readStorage = (key) => worker.evaluate(async (name) => (await chrome.storage.local.get(name))[name], key);
  const waitFor = async (predicate) => {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail('Timed out waiting for updated extension data');
  };
  const mlopsPath = 'Courses/100-Days-of-MLOps/progress.json';
  await practice.evaluate(() => {
    document.querySelector('[aria-label="Completed practices"]').hidden = true;
    document.querySelector('main').append(document.querySelector('#active-practice').content.cloneNode(true));
  });
  await waitFor(() => JSON.parse(files.get(mlopsPath) || '{}').completedTasks === 36);
  assert.equal((await readStorage('activities')).length, 0);
  await practice.locator('#start-task').evaluate((button) => {
    button.addEventListener('click', () => {
      button.textContent = 'In progress';
      document.querySelector('#mlops-count').textContent = '37';
    });
  });
  await practice.locator('#start-task').click();
  const scanWhileStarting = () => worker.evaluate(async () => {
    const tab = (await chrome.tabs.query({ url: 'https://engineer.kodekloud.com/practice' }))[0];
    return chrome.tabs.sendMessage(tab.id, { type: 'EXTRACT_PROGRESS' });
  });
  assert.equal((await scanWhileStarting()).tracks[0].completedTasks, 36);
  // Give the debounced automatic scan time to run before simulating completion.
  await practice.waitForTimeout(450);
  assert.deepEqual(await readStorage('activities'), []);
  assert.equal(commits, 4);
  await practice.locator('#mlops-completed-counter').evaluate((counter) => { counter.hidden = true; });
  assert.deepEqual((await scanWhileStarting()).tracks, []);
  await practice.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.deepEqual(await readStorage('activities'), []);
  assert.equal(JSON.parse(files.get(mlopsPath)).completedTasks, 36);
  assert.equal(commits, 4);

  let releasePatch;
  const resumePatch = new Promise((resolve) => { releasePatch = resolve; });
  let reachedPatch = false;
  pauseNextPatch = async () => {
    reachedPatch = true;
    await resumePatch;
  };
  await practice.evaluate(() => {
    document.querySelector('#mlops-completed-counter').hidden = false;
    document.querySelector('#mlops-completed').textContent = '37';
    document.querySelector('#mlops-count').textContent = '37';
    document.querySelector('#mlops-pending').textContent = '63';
  });
  await waitFor(() => reachedPatch);
  try {
    // Focusing Active Practice again while the previous push is running must
    // have no effect after that push publishes the same progress.
    await practice.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitFor(async () => (await readStorage('lastSyncResult')).newActivitiesCount === 0);
  } finally {
    releasePatch();
  }
  await waitFor(() => JSON.parse(files.get(mlopsPath)).completedTasks === 37);
  await waitFor(async () => (await readStorage('githubConfig')).lastSyncStatus === 'success');
  await practice.waitForTimeout(450);
  assert.equal(commits, 5);
  assert.deepEqual((await readStorage('activities')).map(({ quantity }) => quantity), [1]);
  assert.deepEqual((await readStorage('tracks')).map(({ trackName }) => trackName), ['100 Days of MLOps']);
  assert.equal(branchReads.length, 6);
  await practice.evaluate(() => {
    document.querySelector('#mlops-completed').textContent = '42';
    document.querySelector('#mlops-count').textContent = '42';
    document.querySelector('#mlops-pending').textContent = '58';
  });
  await waitFor(() => JSON.parse(files.get(mlopsPath)).completedTasks === 42);
  const activities = await readStorage('activities');
  assert.deepEqual(activities.map((activity) => [activity.courseName, activity.quantity]), [['100 Days of MLOps', 5], ['100 Days of MLOps', 1]]);
  await practice.evaluate(() => window.dispatchEvent(new Event('focus')));
  await waitFor(async () => (await readStorage('lastSyncResult')).newActivitiesCount === 0);
  assert.deepEqual(await readStorage('activities'), activities);
  assert.equal(commits, 6);
  // Exercise the browser's synchronous messaging failure in a separate page
  // script world. The installed extension continues to use its isolated world.
  const pageErrors = [];
  practice.on('pageerror', (error) => pageErrors.push(error.message));
  await practice.evaluate(() => {
    window.mockRuntime = { calls: 0, invalidated: false };
    window.chrome.runtime = {
      id: 'fixture-runtime',
      onMessage: { addListener() {} },
      sendMessage() {
        window.mockRuntime.calls++;
        if (window.mockRuntime.invalidated) throw new Error('Extension context invalidated.');
        return Promise.resolve({ result: { status: 'successful' } });
      },
    };
  });
  await practice.addScriptTag({ path: `${extension}/content.js` });
  assert.equal(await practice.evaluate(() => window.mockRuntime.calls), 1);
  await practice.evaluate(() => {
    window.mockRuntime.invalidated = true;
    window.dispatchEvent(new Event('focus'));
  });
  await practice.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await practice.evaluate(() => window.mockRuntime.calls), 2);
  assert.deepEqual(pageErrors, []);
  console.log('Invalidated content-script cleanup passed.');
  console.log('Solution save and automatic GitHub upload passed.');
  console.log('Completed-tab browser test passed.');
} finally {
  await browser.close();
}
