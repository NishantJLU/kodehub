import {
  getSolutionDestination, sameSolutionDestination, solutionFormats, solutionSourceUrl,
  type PracticeSolution, type SolutionFormat,
} from '../utils/practiceSolutions';
import { completedPracticeKey, mergeCompletedPractices, type CompletedPractice, type CompletedPracticeReceipt } from '../utils/completedPractices';
import { getStorageItem, setStorageItem } from '../services/storage.service';
// KodeHub Background Service Worker (Manifest V3)
import { TrackProgress, SyncResult, GitHubConfig } from '../types';
import { StorageService } from '../services/storage.service';
import { processSyncSnapshots } from '../services/sync.service';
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
    } catch (err) {
      console.error('[KodeHub] Initialization error:', err);
    }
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
    const previousSnapshots = await StorageService.getTrackSnapshots();
    const syncOutcome = processSyncSnapshots(incomingTracks, previousSnapshots, { timestamp: now });

    // Save updated snapshots
    await StorageService.saveTrackSnapshots(syncOutcome.updatedSnapshots);

    // Save tracks list
    await StorageService.saveTracks(incomingTracks);

    // Ensure discovered courses exist in Course catalog dynamically
    for (const track of incomingTracks) {
      await StorageService.saveCourse({
        id: track.trackId,
        name: track.trackName,
        category: 'Certification Track',
        createdAt: now,
      });
    }

    // Save any newly observed activities
    for (const act of syncOutcome.newActivities) {
      await StorageService.saveActivity(act);
    }

    const localSyncResult: SyncResult = {
      syncId,
      status: 'successful',
      lastSyncedAt: now,
      newActivitiesCount: syncOutcome.newCompletionsCount,
      coursesUpdated: syncOutcome.coursesUpdatedCount,
      tracks: incomingTracks,
      diagnostics,
      message:
        syncOutcome.newCompletionsCount > 0
          ? `${syncOutcome.newCompletionsCount} new task completion(s) recorded`
          : 'Up to date. No new completions.',
    };

    await StorageService.saveLastSyncResult(localSyncResult);
    await updateBadge();
    console.log(`[KodeHub Background][${syncId}] LOCAL_SYNC_COMPLETED successfully:`, localSyncResult.message);

    // Trigger GitHub auto-sync ASYNCHRONOUSLY in the background without blocking local sync response!
    triggerGitHubAutoSync(incomingTracks, syncId).catch((ghErr) => {
      console.warn(`[KodeHub Background][${syncId}] GitHub auto-sync background error:`, ghErr);
    });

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

// Asynchronous GitHub Auto-Push Handler (Decoupled from local sync)
export async function triggerGitHubAutoSync(
  incomingTracks: TrackProgress[],
  syncId: string
): Promise<void> {
  const ghConfig = await StorageService.getGitHubConfig();
  if (!ghConfig || !ghConfig.token || !ghConfig.selectedRepo || !ghConfig.autoSync) {
    return; // Auto-sync disabled or not configured
  }

  console.log(`[KodeHub Background][${syncId}] GITHUB_PUSH_STARTED to ${ghConfig.selectedRepo.full_name}`);
  const now = new Date().toISOString();

  // Mark GitHub status as syncing in storage
  await StorageService.saveGitHubConfig({
    ...ghConfig,
    lastSyncStatus: 'syncing',
    lastSyncError: null,
  });

  try {
    const goals = (await StorageService.getGoals()) || {
      dailyQuestions: 15,
      dailyLabs: 2,
      dailyLessons: 3,
      dailyLearningMinutes: 120,
      weeklyQuestions: 75,
      weeklyLabs: 10,
    };
    const allActivities = await StorageService.getActivities();

    const ghResult = await GitHubService.syncProgressToGitHub(
      ghConfig,
      incomingTracks,
      allActivities,
      goals
    );

    if (ghResult.success) {
      const updatedConfig: GitHubConfig = {
        ...ghConfig,
        lastSyncAt: now,
        lastSyncCommitSha: ghResult.lastCommitSha || ghConfig.lastSyncCommitSha,
        lastSyncCommitUrl: ghResult.lastCommitUrl || ghConfig.lastSyncCommitUrl,
        lastSyncStatus: 'success',
        lastSyncError: null,
      };
      await StorageService.saveGitHubConfig(updatedConfig);

      if (ghResult.commitsCreated > 0) {
        await StorageService.saveGitHubCommitRecord({
          id: `gh-auto-${Date.now()}`,
          timestamp: now,
          commitSha: ghResult.lastCommitSha || 'auto-sync',
          commitUrl: ghResult.lastCommitUrl || ghConfig.selectedRepo.html_url,
          commitMessage: ghResult.message || 'KodeHub: Auto-sync progress',
          filesChanged: ghResult.filesUpdated,
          status: 'success',
        });
      }
      console.log(`[KodeHub Background][${syncId}] GITHUB_PUSH_COMPLETED: ${ghResult.filesUpdated.length} files updated`);
    } else {
      await StorageService.saveGitHubConfig({
        ...ghConfig,
        lastSyncStatus: 'failed',
        lastSyncError: ghResult.error || 'GitHub push failed',
      });
      console.warn(`[KodeHub Background][${syncId}] GITHUB_PUSH_FAILED:`, ghResult.error);
    }
  } catch (err: any) {
    console.error(`[KodeHub Background][${syncId}] GITHUB_PUSH_EXCEPTION:`, err);
    await StorageService.saveGitHubConfig({
      ...ghConfig,
      lastSyncStatus: 'failed',
      lastSyncError: err?.message || 'GitHub network error',
    });
  }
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

// Extension Message Listener
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'SYNC_COMPLETED_PRACTICES') {
    const url = _sender.url && new URL(_sender.url);
    if (!url || url.origin !== 'https://engineer.kodekloud.com' ||
        !/^\/practice\/?$/.test(url.pathname) || !Array.isArray(message.practices)) return false;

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
      const config = await StorageService.getGitHubConfig();
      const repo = config?.selectedRepo;
      if (config?.autoSync && config.token && repo) {
        const branch = config.branch || repo.default_branch || 'main';
        const receipt = await getStorageItem<CompletedPracticeReceipt | null>(
          `completedPracticeReceipt:${repo.full_name}:${branch}`, null,
        );
        const published = new Set(receipt?.practices.map(completedPracticeKey));
        if (merged.some((practice) => !published.has(completedPracticeKey(practice)))) {
          await triggerGitHubAutoSync(await StorageService.getTracks(), 'completed-practices');
        }
      }
      sendResponse({ status: 'ok' });
    }).catch((error) => {
      console.warn('[KodeHub] Completed practice sync failed:', error);
      sendResponse({ status: 'error' });
    });
    return true;
  }

  if (message.type === 'SAVE_PRACTICE_SOLUTION' && _sender.url?.startsWith(chrome.runtime.getURL(''))) {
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
        await triggerGitHubAutoSync(await StorageService.getTracks(), 'practice-solution')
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
  
  if (message.type === 'EXECUTE_SYNC') {
    const tracks = Array.isArray(message.payload) ? message.payload : message.payload?.tracks || [];
    const diagnostics = message.payload?.diagnostics;
    const syncId = message.payload?.syncId || `sync-${Date.now()}`;
    console.log(`[KodeHub Background][${syncId}] Received EXECUTE_SYNC request for tracks:`, tracks.length);
    handleVerifiedSync(tracks, diagnostics, syncId)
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
  
  if (message.type === 'SYNC_GITHUB') {
    (async () => {
      try {
        const ghConfig = await StorageService.getGitHubConfig();
        if (!ghConfig || !ghConfig.token || !ghConfig.selectedRepo) {
          sendResponse({ status: 'error', error: 'GitHub repository not configured' });
          return;
        }

        await StorageService.saveGitHubConfig({
          ...ghConfig,
          lastSyncStatus: 'syncing',
          lastSyncError: null,
        });

        const tracks = await StorageService.getTracks();
        const activities = await StorageService.getActivities();
        const goals = (await StorageService.getGoals()) || {
          dailyQuestions: 15,
          dailyLabs: 2,
          dailyLessons: 3,
          dailyLearningMinutes: 120,
          weeklyQuestions: 75,
          weeklyLabs: 10,
        };

        const ghResult = await GitHubService.syncProgressToGitHub(ghConfig, tracks, activities, goals);
        const now = new Date().toISOString();

        if (ghResult.success) {
          const updatedConfig: GitHubConfig = {
            ...ghConfig,
            lastSyncAt: now,
            lastSyncCommitSha: ghResult.lastCommitSha || ghConfig.lastSyncCommitSha,
            lastSyncCommitUrl: ghResult.lastCommitUrl || ghConfig.lastSyncCommitUrl,
            lastSyncStatus: 'success',
            lastSyncError: null,
          };
          await StorageService.saveGitHubConfig(updatedConfig);

          if (ghResult.commitsCreated > 0) {
            await StorageService.saveGitHubCommitRecord({
              id: `gh-sync-${Date.now()}`,
              timestamp: now,
              commitSha: ghResult.lastCommitSha || 'manual-sync',
              commitUrl: ghResult.lastCommitUrl || ghConfig.selectedRepo.html_url,
              commitMessage: ghResult.message,
              filesChanged: ghResult.filesUpdated,
              status: 'success',
            });
          }
        } else {
          await StorageService.saveGitHubConfig({
            ...ghConfig,
            lastSyncStatus: 'failed',
            lastSyncError: ghResult.error || 'GitHub sync failed',
          });
        }

        sendResponse({ status: 'ok', result: ghResult });
      } catch (err: any) {
        console.error('[KodeHub Background] SYNC_GITHUB failed:', err);
        const ghConfig = await StorageService.getGitHubConfig();
        if (ghConfig) {
          await StorageService.saveGitHubConfig({
            ...ghConfig,
            lastSyncStatus: 'failed',
            lastSyncError: err?.message || 'GitHub sync failed',
          });
        }
        sendResponse({ status: 'error', error: err?.message || 'GitHub sync failed' });
      }
    })();
    return true;
  }
  return false;
});
}
