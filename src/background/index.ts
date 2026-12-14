import {
  getSolutionDestination, sameSolutionDestination, solutionFormats, solutionSourceUrl,
  type PracticeSolution, type SolutionFormat,
} from '../utils/practiceSolutions';
import { completedPracticeKey, mergeCompletedPractices, type CompletedPractice, type CompletedPracticeReceipt } from '../utils/completedPractices';
import { getStorageItem, setStorageItem } from '../services/storage.service';
// KodeHub Background Service Worker (Manifest V3)
import { TrackProgress, SyncResult, GitHubSyncResult } from '../types';
import { StorageService } from '../services/storage.service';
import { processSyncSnapshots, reconcileCourseSnapshots } from '../services/sync.service';
import { GitHubService } from '../services/github.service';
import { calculateDailyStats } from '../utils/analyticsCalculator';

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(async (details) => {
    console.log('[KodeHub] Extension initialized / updated:', details.reason);

    try {
      const goals = await StorageService.getGoals();
      const settings = await StorageService.getSettings();

      if (!goals) {
        await StorageService.saveGoals({
          dailyQuestions: 15,
          dailyLabs: 2,
          dailyLessons: 3,
          dailyLearningMinutes: 120,
          weeklyQuestions: 75,
          weeklyLabs: 10,
        });
      }

      if (!settings) {
        await StorageService.saveSettings({
          theme: 'dark',
          showBadge: true,
          notificationsEnabled: false,
          streakFreezeDays: 1,
          autoSync: false,
        });
      }

      await updateBadge();

      if (details.reason === 'install' || details.reason === 'update') {
        const tabs = await chrome.tabs.query({ url: 'https://engineer.kodekloud.com/practice*' });
        await Promise.allSettled(tabs.map(attachPracticeScanner));
      }
    } catch (err) {
      console.error('[KodeHub] Initialization error:', err);
    }
  });
}

async function attachPracticeScanner({ id, url, discarded }: chrome.tabs.Tab) {
  if (id === undefined || discarded || !url ||
      !/^https:\/\/engineer\.kodekloud\.com\/practice\/?(?:[?#]|$)/.test(url)) return;

  const ready = await chrome.tabs.sendMessage(id, { type: 'PING' }).catch(() => null);
  if (!ready?.ready) {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] });
  }
}

if (typeof chrome !== 'undefined' && chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    // A tab may have been inactive or discarded when the extension reloaded.
    void chrome.tabs.get(tabId).then(attachPracticeScanner).catch(() => {
      // The tab can close or navigate before injection finishes.
    });
  });
}

// Update badge count with today's verified completed tasks
export async function updateBadge() {
  if (typeof chrome === 'undefined' || !chrome.action) return;
  try {
    const [settings, activities, goals] = await Promise.all([
      StorageService.getSettings(), StorageService.getActivities(), StorageService.getGoals(),
    ]);
    const stats = calculateDailyStats(activities, goals);
    const count = stats.tasksCompleted || stats.questionsSolved;
    if (count > 0 && settings.showBadge) {
      await chrome.action.setBadgeBackgroundColor({
        color: count >= stats.dailyGoal ? '#286347' : '#87492a',
      });
      await chrome.action.setBadgeText({ text: String(count) });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch (err) {
    console.warn('[KodeHub] Badge update skipped:', err);
  }
}

const rolloverAlarm = 'kodehub-local-midnight';

function refreshDailyBadge() {
  const midnight = new Date();
  midnight.setHours(24, 0, 0, 0);
  chrome.alarms.create(rolloverAlarm, { when: midnight.getTime() });
  void updateBadge();
}

if (typeof chrome !== 'undefined' && chrome.alarms && chrome.action) {
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === rolloverAlarm) refreshDailyBadge();
  });
  chrome.runtime.onStartup.addListener(refreshDailyBadge);
  // Restore the manifest artwork when an older installation has cached its action icon.
  const icons = chrome.runtime.getManifest().action?.default_icon;
  if (icons) void chrome.action.setIcon({ path: icons });
  refreshDailyBadge();
}

// Mutex lock to prevent overlapping sync operations with automatic expiration
let activeSyncId: string | null = null;
let syncLockTime = 0;
const SYNC_LOCK_TIMEOUT_MS = 15000; // Auto-release lock after 15s if interrupted

export function acquireSyncLock(syncId: string): boolean {
  const now = Date.now();
  if (activeSyncId && now - syncLockTime < SYNC_LOCK_TIMEOUT_MS) {
    return false; // Active lock held
  }
  activeSyncId = syncId;
  syncLockTime = now;
  return true;
}

export function releaseSyncLock(syncId: string): void {
  if (activeSyncId === syncId) {
    activeSyncId = null;
    syncLockTime = 0;
  }
}

// Authoritative Local Synchronization Handler (Completely decoupled from GitHub push delays)
export async function handleVerifiedSync(
  incomingTracks: TrackProgress[],
  diagnostics?: any,
  syncId = `sync-${Date.now()}`
): Promise<SyncResult> {
  const now = new Date().toISOString();
  console.log(`[KodeHub Background][${syncId}] LOCAL_SYNC_STARTED with ${incomingTracks?.length || 0} tracks`);

  if (!incomingTracks || incomingTracks.length === 0) {
    const failedResult: SyncResult = {
      syncId,
      status: 'waiting_for_data',
      lastSyncedAt: now,
      newActivitiesCount: 0,
      coursesUpdated: 0,
      message: 'No visible tracks detected on page',
      tracks: [],
      diagnostics,
    };
    await StorageService.saveLastSyncResult(failedResult);
    return failedResult;
  }

  if (!acquireSyncLock(syncId)) {
    console.warn(`[KodeHub Background][${syncId}] Concurrent sync prevented; existing lock active.`);
    const prev = await StorageService.getLastSyncResult();
    return (
      prev || {
        syncId,
        status: 'successful',
        lastSyncedAt: now,
        newActivitiesCount: 0,
        coursesUpdated: 0,
        tracks: incomingTracks,
        diagnostics,
      }
    );
  }

  try {
    const [previousSnapshots, previousTracks, activities] = await Promise.all([
      StorageService.getTrackSnapshots(), StorageService.getTracks(), StorageService.getActivities(),
    ]);
    const reconciliation = reconcileCourseSnapshots(incomingTracks, previousTracks, activities);
    const { duplicateIds, tracks: verifiedTracks } = reconciliation;
    for (const id of duplicateIds) delete previousSnapshots[id];
    const syncOutcome = processSyncSnapshots(verifiedTracks, previousSnapshots, { timestamp: now });
    const mergedTracks = new Map(previousTracks.filter((track) => !duplicateIds.has(track.trackId))
      .map((track) => [track.trackId, track]));
    let tracksChanged = duplicateIds.size > 0;
    for (const track of verifiedTracks) {
      const previous = mergedTracks.get(track.trackId);
      if (!duplicateIds.size && previous && Object.keys(track).every((key) =>
        key === 'lastSyncedAt' || track[key as keyof TrackProgress] === previous[key as keyof TrackProgress])) continue;
      mergedTracks.set(track.trackId, { ...track, lastSyncedAt: now });
      tracksChanged = true;
    }
    const tracks = [...mergedTracks.values()];
    const activityIds = new Set(activities.map((activity) => activity.id));
    if (tracksChanged || syncOutcome.coursesUpdatedCount) {
      await StorageService.saveVerifiedProgress(
        tracks, syncOutcome.updatedSnapshots,
        [
          ...syncOutcome.newActivities.filter((activity) => !activityIds.has(activity.id)),
          ...activities.filter((activity) => !activity.trackId || !duplicateIds.has(activity.trackId)),
        ],
      );
    }

    for (const id of duplicateIds) await StorageService.deleteCourse(id);
    // Ensure discovered courses exist in Course catalog dynamically
    for (const track of verifiedTracks) {
      await StorageService.saveCourse({
        id: track.trackId,
        name: track.trackName,
        category: 'Certification Track',
        createdAt: now,
      });
    }

    const localSyncResult: SyncResult = {
      syncId,
      status: 'successful',
      lastSyncedAt: now,
      newActivitiesCount: syncOutcome.newCompletionsCount,
      coursesUpdated: syncOutcome.coursesUpdatedCount,
      tracks,
      diagnostics,
      message:
        syncOutcome.newCompletionsCount > 0
          ? `${syncOutcome.newCompletionsCount} new task completion(s) recorded`
          : 'Up to date. No new completions.',
    };

    await StorageService.saveLastSyncResult(localSyncResult);
    await updateBadge();
    console.log(`[KodeHub Background][${syncId}] LOCAL_SYNC_COMPLETED successfully:`, localSyncResult.message);

    void queueGitHubSync('active-practice').catch((error) => console.warn('[KodeHub] Auto-sync failed:', error));

    return localSyncResult;
  } catch (err: any) {
    console.error(`[KodeHub Background][${syncId}] LOCAL_SYNC_FAILED:`, err);
    const errorResult: SyncResult = {
      syncId,
      status: 'failed',
      lastSyncedAt: now,
      newActivitiesCount: 0,
      coursesUpdated: 0,
      message: err.message || 'Synchronization failed',
      tracks: incomingTracks,
      diagnostics,
    };
    await StorageService.saveLastSyncResult(errorResult);
    return errorResult;
  } finally {
    releaseSyncLock(syncId);
  }
}

// All extension entry points publish through this worker. Read local data when
// a job starts, so a queued push cannot replace progress with an older snapshot.
let gitHubSyncQueue = Promise.resolve();
type GitHubSyncTrigger = 'active-practice' | 'completed-practices' | 'solution' | 'manual';

function queueGitHubSync(trigger: GitHubSyncTrigger): Promise<GitHubSyncResult | undefined> {
  const job = gitHubSyncQueue.then(() => publishProgress(trigger));
  gitHubSyncQueue = job.then(() => undefined, () => undefined);
  return job;
}

async function publishProgress(trigger: GitHubSyncTrigger): Promise<GitHubSyncResult | undefined> {
  const config = await StorageService.getGitHubConfig();
  const destination = getSolutionDestination(config);
  if (!config?.token || !config.selectedRepo || !destination || (trigger !== 'manual' && !config.autoSync)) return;

  const startedAt = new Date().toISOString();
  const tracks = await StorageService.getTracks();
  if (config.lastSyncStatus === 'success') {
    const lastPush = config.lastSyncAt;
    if (trigger === 'active-practice' && lastPush && tracks.every((track) => track.lastSyncedAt <= lastPush)) {
      return;
    }
    if (trigger === 'completed-practices') {
      const [practices, receipt] = await Promise.all([
        getStorageItem<CompletedPractice[]>('completedPractices', []),
        getStorageItem<CompletedPracticeReceipt | null>(
          `completedPracticeReceipt:${destination.repo}:${destination.branch}`, null,
        ),
      ]);
      const published = new Set(receipt?.practices.map(completedPracticeKey));
      if (practices.every((practice) => published.has(completedPracticeKey(practice)))) return;
    }
  }

  await StorageService.saveGitHubConfig({ ...config, lastSyncStatus: 'syncing', lastSyncError: null });
  let result: GitHubSyncResult;
  try {
    const [activities, goals] = await Promise.all([StorageService.getActivities(), StorageService.getGoals()]);
    result = await GitHubService.syncProgressToGitHub(config, tracks, activities, goals);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'GitHub sync failed';
    result = { success: false, message, error: message, commitsCreated: 0, filesUpdated: [], filesSkipped: [] };
  }

  const current = await StorageService.getGitHubConfig();
  if (current?.token !== config.token || !sameSolutionDestination(getSolutionDestination(current), destination)) {
    return result;
  }
  const timestamp = new Date().toISOString();
  await StorageService.saveGitHubConfig({
    ...current,
    lastSyncAt: result.success ? startedAt : current.lastSyncAt,
    lastSyncCommitSha: result.lastCommitSha || current.lastSyncCommitSha,
    lastSyncCommitUrl: result.lastCommitUrl || current.lastSyncCommitUrl,
    lastSyncStatus: result.success ? 'success' : 'failed',
    lastSyncError: result.success ? null : result.error || result.message,
  });

  if (result.success && result.commitsCreated > 0) {
    await StorageService.saveGitHubCommitRecord({
      id: `gh-sync-${timestamp}`,
      timestamp,
      commitSha: result.lastCommitSha || 'sync',
      commitUrl: result.lastCommitUrl || config.selectedRepo.html_url,
      commitMessage: result.message,
      filesChanged: result.filesUpdated,
      status: 'success',
    });
  }
  return result;
}

// Storage change listener
if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes.activities || changes.goals || changes.settings)) {
      updateBadge();
    }
  });
}

let completedPracticeSync = Promise.resolve();
let solutionSaves = Promise.resolve();
let activePracticeSync = Promise.resolve();

// Extension Message Listener
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const senderUrl = _sender.url ? new URL(_sender.url) : undefined;
  const fromPractice = senderUrl?.origin === 'https://engineer.kodekloud.com' &&
    /^\/practice\/?$/.test(senderUrl.pathname);
  const fromExtension = _sender.url?.startsWith(chrome.runtime.getURL(''));
  if (message.type === 'SYNC_COMPLETED_PRACTICES') {
    if (!fromPractice || !Array.isArray(message.practices)) return false;

    completedPracticeSync = completedPracticeSync.then(async () => {
      const previous = await getStorageItem<CompletedPractice[]>('completedPractices', []);
      const observed = message.practices.filter((entry: CompletedPractice) =>
        entry && typeof entry.title === 'string' && /^[\p{L}\p{N} .()+&/-]{1,140}$/u.test(entry.title) &&
        typeof entry.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.date));
      const merged = mergeCompletedPractices(previous, observed);
      const changed = JSON.stringify(previous) !== JSON.stringify(merged);
      if (observed.length) {
        await setStorageItem('completedPracticeScan', {
          found: mergeCompletedPractices(observed).length,
          added: merged.length - previous.length,
        });
      }
      if (changed) await setStorageItem('completedPractices', merged);
      void queueGitHubSync('completed-practices').catch((error) => console.warn('[KodeHub] Auto-sync failed:', error));
      sendResponse({ status: 'ok' });
    }).catch((error) => {
      console.warn('[KodeHub] Completed practice sync failed:', error);
      sendResponse({ status: 'error' });
    });
    return true;
  }

  if (message.type === 'SAVE_PRACTICE_SOLUTION' && fromExtension) {
    solutionSaves = solutionSaves.then(async () => {
      const draft = message.solution;
      const title = typeof draft?.title === 'string' ? draft.title.trim().replace(/\s+/g, ' ') : '';
      if (!title || title.length > 120 || typeof draft.content !== 'string' ||
          !draft.content.trim() || draft.content.length > 64000 ||
          !Object.hasOwn(solutionFormats, draft.format)) {
        sendResponse({ status: 'error', error: 'Enter a title, a supported format, and up to 64,000 characters.' });
        return;
      }
      const config = await StorageService.getGitHubConfig();
      const destination = getSolutionDestination(config);
      if (draft.destination && (!destination || !sameSolutionDestination(draft.destination, destination))) {
        sendResponse({ status: 'error', error: 'The GitHub destination changed. Review it before saving.' });
        return;
      }
      const solution: PracticeSolution = {
        id: crypto.randomUUID(),
        title,
        format: draft.format as SolutionFormat,
        content: draft.content,
        sourceUrl: solutionSourceUrl(draft.sourceUrl),
        savedAt: new Date().toISOString(),
        destination: draft.destination ? destination : undefined,
      };
      const existing = await getStorageItem<PracticeSolution[]>('practiceSolutions', []);
      await setStorageItem('practiceSolutions', [solution, ...existing]);
      if (solution.destination && config?.autoSync) {
        void queueGitHubSync('solution')
          .catch((error) => console.warn('[KodeHub] Solution sync failed:', error));
      }
      sendResponse({ status: 'ok' });
    }).catch((error) => {
      console.warn('[KodeHub] Solution save or sync failed:', error);
      sendResponse({ status: 'error', error: 'Could not save the solution. Try again.' });
    });
    return true;
  }

  if (message.type === 'OPEN_DASHBOARD') {
    const url = chrome.runtime.getURL('dashboard.html');
    chrome.tabs.create({ url });
    sendResponse({ status: 'ok' });
    return false;
  }
  
  if (message.type === 'REFRESH_BADGE') {
    updateBadge().then(() => sendResponse({ status: 'ok' }));
    return true;
  }
  
  if ((message.type === 'EXECUTE_SYNC' && fromExtension) ||
      (message.type === 'SYNC_ACTIVE_PRACTICE' && fromPractice)) {
    const tracks = Array.isArray(message.payload) ? message.payload : message.payload?.tracks || [];
    const diagnostics = message.payload?.diagnostics;
    const syncId = message.payload?.syncId || `sync-${Date.now()}`;
    console.log(`[KodeHub Background][${syncId}] Received EXECUTE_SYNC request for tracks:`, tracks.length);
    activePracticeSync = activePracticeSync.then(() => handleVerifiedSync(tracks, diagnostics, syncId))
      .then((result) => {
        console.log(`[KodeHub Background][${syncId}] EXECUTE_SYNC completed with status:`, result.status);
        sendResponse({ status: 'ok', result });
      })
      .catch((err) => {
        console.error(`[KodeHub Background][${syncId}] EXECUTE_SYNC failed:`, err);
        sendResponse({
          status: 'error',
          error: err?.message || 'Sync failed in background worker',
        });
      });
    return true; // Keep channel open for async response
  }
  
  if (message.type === 'SYNC_GITHUB' && fromExtension) {
    queueGitHubSync('manual').then((result) => {
      sendResponse(result ? { status: 'ok', result } : { status: 'error', error: 'GitHub repository not configured' });
    }).catch((error) => sendResponse({ status: 'error', error: error?.message || 'GitHub sync failed' }));
    return true;
  }
  return false;
});
}
