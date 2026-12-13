import { useEffect, useState, type FormEvent } from 'react';
import { getStorageItem, StorageService } from '../services/storage.service';
import {
  getSolutionDestination, sameSolutionDestination, solutionDirectory, solutionFormats, solutionSourceUrl,
  type PracticeSolution, type SolutionDestination, type SolutionFormat,
} from '../utils/practiceSolutions';

async function loadSolutions() {
  const [solutions, config] = await Promise.all([
    getStorageItem<PracticeSolution[]>('practiceSolutions', []),
    StorageService.getGitHubConfig(),
  ]);
  const published = await Promise.all(solutions.map((solution) =>
    getStorageItem(`publishedSolution:${solution.id}`, false)));
  return {
    solutions,
    published: new Set(solutions.filter((_, index) => published[index]).map((solution) => solution.id)),
    destination: getSolutionDestination(config),
    autoSync: config?.autoSync,
    syncing: config?.lastSyncStatus === 'syncing',
    error: config?.lastSyncStatus === 'failed' ? config.lastSyncError || 'GitHub push failed.' : '',
  };
}

const fieldClass = 'w-full rounded-md border border-[#514b44] bg-[#211f1d] px-3 py-2 text-sm text-white';
const actionClass = 'rounded-md bg-copper-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';

export function PracticeSolutionsView() {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const sourceUrl = solutionSourceUrl(params.get('source') ?? '');
  const [title, setTitle] = useState(() => params.get('title')?.slice(0, 120) ?? '');
  const [format, setFormat] = useState<SolutionFormat>('md');
  const [content, setContent] = useState('');
  const [publishTo, setPublishTo] = useState<SolutionDestination>();
  const [saving, setSaving] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [data, setData] = useState<Awaited<ReturnType<typeof loadSolutions>>>();

  useEffect(() => {
    let requestId = 0;
    const refresh = async () => {
      const id = ++requestId;
      const result = await loadSolutions();
      if (id === requestId) setData(result);
    };
    const listener: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area === 'local' && Object.keys(changes).some((key) =>
        key === 'practiceSolutions' || key === 'githubConfig' || key.startsWith('publishedSolution:'))) void refresh();
    };
    const storage = globalThis.chrome?.storage;
    storage?.onChanged.addListener(listener);
    void refresh();
    return () => {
      requestId++;
      storage?.onChanged.removeListener(listener);
    };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'SAVE_PRACTICE_SOLUTION',
        solution: { title, format, content, sourceUrl, destination: publish ? publishTo : undefined },
      });
      if (result?.status !== 'ok') throw new Error(result?.error || 'Could not save the solution.');
      setContent('');
      setPublishTo(undefined);
      setNotice('Solution saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the solution.');
    } finally {
      setSaving(false);
    }
  }

  async function push() {
    setPushing(true);
    setError('');
    try {
      const response = await chrome.runtime.sendMessage({ type: 'SYNC_GITHUB' });
      if (response?.status !== 'ok' || !response.result?.success) {
        throw new Error(response?.error || response?.result?.error || 'GitHub push failed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GitHub push failed.');
    } finally {
      setPushing(false);
    }
  }

  const destination = data?.destination;
  const publish = !!destination && sameSolutionDestination(publishTo, destination);
  const hasPending = destination && data.solutions.some(
    (solution) => !data.published.has(solution.id) && sameSolutionDestination(solution.destination, destination),
  );

  return (
    <div className="max-w-3xl space-y-6">
      <form onSubmit={save} className="space-y-4 rounded-xl border border-[#403b35] bg-[#2a2724] p-5">
        <h3 className="font-semibold text-white">Save a practice solution</h3>
        {sourceUrl && <a className="text-sm text-copper-300" href={sourceUrl} target="_blank" rel="noreferrer">Open linked practice</a>}
        <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
          <label className="space-y-1 text-sm">
            <span>Practice title</span>
            <input className={fieldClass} required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <div className="space-y-1 text-sm">
            <label htmlFor="solution-format">Format</label>
            <select id="solution-format" className={fieldClass} value={format} onChange={(event) => setFormat(event.target.value as SolutionFormat)}>
              {Object.entries(solutionFormats).map(([extension, label]) =>
                <option key={extension} value={extension}>{label}</option>)}
            </select>
          </div>
        </div>
        <label className="block space-y-1 text-sm">
          <span>Code, commands, or notes</span>
          <textarea className={`${fieldClass} min-h-44 font-mono`} required maxLength={64000}
            value={content} onChange={(event) => setContent(event.target.value)} spellCheck={false} />
        </label>
        {destination ? (
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-1 accent-copper-400" type="checkbox" checked={publish}
              onChange={(event) => setPublishTo(event.target.checked ? destination : undefined)} />
            <span>
              Include on GitHub at <strong>{destination.repo}</strong> ({destination.branch}).
              {' '}{data.autoSync ? 'KodeHub will push when you save.' : 'KodeHub will include it on your next GitHub push.'}
            </span>
          </label>
        ) : <p className="text-sm text-stone-300">Connect a repository in GitHub Sync to publish solutions.</p>}
        {publish && destination && (
          <p className="text-sm text-stone-300">Review your solution for tokens, passwords, and lab credentials before publishing.</p>
        )}
        <button className={actionClass} disabled={saving || !title.trim() || !content.trim()}>
          {saving ? 'Saving…' : 'Save solution'}
        </button>
        {notice && <p role="status" className="text-sm text-stone-300">{notice}</p>}
      </form>
      {(error || data?.error && hasPending) && (
        <p role="alert" className="text-sm text-rose-300">{error || data?.error}</p>
      )}
      <section className="space-y-3" aria-label="Saved solutions">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold text-white">Saved solutions</h3>
          {hasPending && <button className={actionClass} type="button" onClick={push}
            disabled={pushing || saving || data.syncing}>
            {pushing || data.syncing ? 'Pushing…' : 'Push pending solutions'}
          </button>}
        </div>
        {data?.solutions.length === 0 && <p className="text-sm text-stone-400">No solutions saved yet.</p>}
        {data?.solutions.map((solution) => {
          const published = data.published.has(solution.id);
          return (
            <details key={solution.id} className="rounded-xl border border-[#403b35] bg-[#211f1d] px-4 py-3">
              <summary className="cursor-pointer text-sm text-white">
                {solution.title}
                <span className="ml-2 text-xs text-stone-300">
                  {solutionFormats[solution.format]} · {published ? 'Published' : solution.destination ? 'Pending' : 'Local only'}
                </span>
              </summary>
              {published && solution.destination && (
                <a className="mt-2 inline-block text-sm text-copper-300" target="_blank" rel="noreferrer"
                  href={`https://github.com/${solution.destination.repo}/tree/${encodeURIComponent(solution.destination.branch)}/${solutionDirectory(solution)}`}>
                  View on GitHub
                </a>
              )}
              <pre className="mt-3 overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-[#191817] p-3 text-sm text-stone-200">{solution.content}</pre>
            </details>
          );
        })}
      </section>
    </div>
  );
}
