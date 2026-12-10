import { useEffect, useState } from 'react';
import { getStorageItem, StorageService } from '../services/storage.service';
import { completedPracticeKey, type CompletedPractice, type CompletedPracticeReceipt,
  type CompletedPracticeScan } from '../utils/completedPractices';

async function loadCompletedPractices() {
  const [practices, scan, config] = await Promise.all([
    getStorageItem<CompletedPractice[]>('completedPractices', []),
    getStorageItem<CompletedPracticeScan | null>('completedPracticeScan', null),
    StorageService.getGitHubConfig(),
  ]);
  const repo = config?.selectedRepo;
  const branch = config?.branch || repo?.default_branch || 'main';
  const receipt = repo ? await getStorageItem<CompletedPracticeReceipt | null>(
    `completedPracticeReceipt:${repo.full_name}:${branch}`, null,
  ) : null;
  return { practices, scan, config, repo, receipt };
}

export function CompletedPracticesView() {
  const [data, setData] = useState<Awaited<ReturnType<typeof loadCompletedPractices>>>();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');

  useEffect(() => {
    let active = true;
    let loadId = 0;
    const refresh = async () => {
      const id = ++loadId;
      const result = await loadCompletedPractices();
      if (active && id === loadId) setData(result);
    };
    const onChange: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area === 'local' && Object.keys(changes).some((key) =>
        key.startsWith('completedPractice') || key === 'githubConfig')) void refresh();
    };
    const storage = globalThis.chrome?.storage;
    storage?.onChanged.addListener(onChange);
    void refresh();
    return () => {
      active = false;
      storage?.onChanged.removeListener(onChange);
    };
  }, []);

  if (!data) return <p role="status">Loading completed practices…</p>;

  const { practices, scan, config, repo, receipt } = data;
  const published = new Set(receipt?.practices.map(completedPracticeKey));
  const synced = practices.filter((practice) => published.has(completedPracticeKey(practice))).length;
  const syncing = retrying || config?.lastSyncStatus === 'syncing';
  const error = retryError || (config?.lastSyncStatus === 'failed' ? config.lastSyncError || 'GitHub sync failed.' : '');

  const push = async () => {
    setRetrying(true);
    setRetryError('');
    try {
      const response = await chrome.runtime.sendMessage({ type: 'SYNC_GITHUB' });
      if (response?.status !== 'ok' || !response.result?.success) {
        setRetryError(response?.error || response?.result?.error || 'GitHub sync failed.');
      }
    } catch {
      setRetryError('Could not reach KodeHub in the browser. Try again.');
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section className="max-w-4xl space-y-4">
      <div className="rounded-xl border border-[#403b35] bg-[#2a2724] p-5">
        <h3 className="font-semibold text-white">GitHub sync</h3>
        <p role="status" className="mt-2 text-sm text-stone-300">
          {scan && `Last scan found ${scan.found} · ${scan.added} new. `}
          {repo ? `${synced} of ${practices.length} published to ${repo.full_name}.` : 'Choose a repository in GitHub Sync.'}
          {syncing && ' Pushing to GitHub…'}
        </p>
        {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {repo && (error || synced < practices.length) && (
            <button type="button" disabled={syncing} onClick={push}
              className="rounded-md bg-copper-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {syncing ? 'Syncing…' : error ? 'Retry GitHub sync' : 'Push to GitHub'}
            </button>
          )}
          {repo && <a href={receipt?.commitUrl || repo.html_url} target="_blank" rel="noreferrer"
            className="text-sm text-copper-300">{receipt?.commitUrl ? 'View commit' : 'View repository'}</a>}
        </div>
      </div>

      {practices.length ? (
        <ul className="divide-y divide-[#403b35] rounded-xl border border-[#403b35]">
          {practices.map((practice) => (
            <li key={completedPracticeKey(practice)} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div>
                <p className="font-medium text-white">{practice.title}</p>
                <time className="text-xs text-stone-400" dateTime={practice.date}>{practice.date}</time>
              </div>
              <span className="text-xs text-copper-300">
                {published.has(completedPracticeKey(practice)) ? 'Published' : syncing ? 'Syncing' : error ? 'Needs retry' : 'Pending'}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-stone-300">Open the Completed tab in KodeKloud Engineer to import your practices.</p>}
    </section>
  );
}
