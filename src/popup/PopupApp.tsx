import { solutionSourceUrl } from '../utils/practiceSolutions';
import { PracticeSummary } from '../components/PracticeSummary';
import React, { useEffect, useState } from 'react';
import {
  Plus,
  ExternalLink,
  Flame,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock3,
  Github,
} from 'lucide-react';
import {
  DailyActivity,
  Course,
  LearningGoals,
  DailyStats,
  WeeklyDayStat,
  StreakInfo,
  SyncResult,
  TrackProgress,
  GitHubConfig,
} from '../types';
import { StorageService } from '../services/storage.service';
import { calculateDailyStats, calculateWeeklyActivity } from '../utils/analyticsCalculator';
import { calculateStreak } from '../utils/streakCalculator';
import { formatHeaderDate, formatDuration } from '../utils/dateUtils';
import { ActivityLogModal } from '../components/ActivityLogModal';

export const PopupApp: React.FC = () => {
  const [activities, setActivities] = useState<DailyActivity[]>([]);
  const [tracks, setTracks] = useState<TrackProgress[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [goals, setGoals] = useState<LearningGoals>({
    dailyQuestions: 15,
    dailyLabs: 2,
    dailyLessons: 3,
    dailyLearningMinutes: 120,
    weeklyQuestions: 75,
    weeklyLabs: 10,
  });

  const [isLogModalOpen, setIsLogModalOpen] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isKodeKloudTab, setIsKodeKloudTab] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSync, setLastSync] = useState<SyncResult | null>(null);
  const [gitHubConfig, setGitHubConfig] = useState<GitHubConfig | null>(null);
  const [isGitHubSyncing, setIsGitHubSyncing] = useState<boolean>(false);

  // Load real data from storage
  const loadData = async () => {
    try {
      const [storedActivities, storedCourses, storedGoals, storedLastSync, storedGitHub, storedTracks] = await Promise.all([
        StorageService.getActivities(),
        StorageService.getCourses(),
        StorageService.getGoals(),
        StorageService.getLastSyncResult(),
        StorageService.getGitHubConfig(),
        StorageService.getTracks(),
      ]);

      setActivities(storedActivities);
      setTracks(storedTracks);
      setCourses(storedCourses);
      setGoals(storedGoals);
      setLastSync(storedLastSync);
      setGitHubConfig(storedGitHub);
    } catch (err) {
      console.error('[KodeHub Popup] Failed to load popup data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  // Inspect if current active tab is KodeKloud
  const checkActiveTab = async () => {
    if (typeof chrome === 'undefined' || !chrome.tabs) return;

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url && (tab.url.includes('engineer.kodekloud.com') || tab.url.includes('kodekloud.com'))) {
        setIsKodeKloudTab(true);
      } else {
        setIsKodeKloudTab(false);
      }
    } catch (err) {
      console.warn('[KodeHub Popup] Tab detection error:', err);
    }
  };

  // Helper to send message to tab as Promise with timeout
  const sendTabMessage = (tabId: number, message: any, timeoutMs = 5000): Promise<any> => {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for KodeKloud page response.'));
        }
      }, timeoutMs);

      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || 'Tab communication error'));
        } else {
          resolve(response);
        }
      });
    });
  };

  // Helper to send message to background worker as Promise with timeout
  const executeBackgroundSync = (payload: any, timeoutMs = 8000): Promise<any> => {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for background synchronization.'));
        }
      }, timeoutMs);

      chrome.runtime.sendMessage({ type: 'EXECUTE_SYNC', payload }, (bgResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || 'Background worker error'));
        } else {
          resolve(bgResponse);
        }
      });
    });
  };

  // User-initiated synchronization with resilient dynamic script injection
  const triggerSync = async () => {
    if (typeof chrome === 'undefined' || !chrome.tabs || isSyncing) return;
    setIsSyncing(true);
    const syncId = `sync-${Date.now()}`;
    console.log(`[KodeHub Popup][${syncId}] SYNC_STARTED`);

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab?.id || !tab.url || (!tab.url.includes('engineer.kodekloud.com') && !tab.url.includes('kodekloud.com'))) {
        setIsSyncing(false);
        const existingTracks = await StorageService.getTracks();
        console.warn(`[KodeHub Popup][${syncId}] TAB_DETECTION_FAILED: Not on KodeKloud practice page`);
        setLastSync({
          syncId,
          status: 'waiting_for_data',
          lastSyncedAt: new Date().toISOString(),
          newActivitiesCount: 0,
          coursesUpdated: 0,
          message: 'Open engineer.kodekloud.com/practice to sync',
          tracks: existingTracks,
          diagnostics: {
            stage: 'TAB_DETECTION',
            status: 'FAILED',
            reason: 'NOT_KODEKLOUD_TAB',
            url: tab?.url || '',
            activeTabUrl: tab?.url || '',
            elementsScanned: 0,
            cardsDiscovered: 0,
            strategiesUsed: [],
            extractionDurationMs: 0,
            validationWarnings: ['Active tab is not a KodeKloud page'],
            timestamp: new Date().toISOString(),
          },
        });
        return;
      }

      console.log(`[KodeHub Popup][${syncId}] TAB_DETECTED:`, tab.id, tab.url);

      let response: any = null;
      let contentScriptInjected = false;
      let contentScriptReady = false;

      // Ping to check if content script is active
      try {
        const ping = await sendTabMessage(tab.id, { type: 'PING' }, 1000);
        if (ping?.ready || ping?.status === 'ok') {
          contentScriptReady = true;
        }
      } catch {
        contentScriptReady = false;
      }

      // If not ready, dynamically inject content script
      if (!contentScriptReady && chrome.scripting && tab.id) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content.js'],
          });
          contentScriptInjected = true;
          console.log(`[KodeHub Popup][${syncId}] CONTENT_SCRIPT_INJECTED dynamically.`);
          await new Promise((res) => setTimeout(res, 200));
        } catch (injectErr: any) {
          console.warn(`[KodeHub Popup][${syncId}] CONTENT_SCRIPT_INJECTION warning:`, injectErr);
        }
      }

      // Request live extraction
      console.log(`[KodeHub Popup][${syncId}] CONTENT_SCRIPT_REQUESTED`);
      try {
        response = await sendTabMessage(tab.id, { type: 'EXTRACT_PROGRESS' }, 5000);
      } catch (err: any) {
        console.error(`[KodeHub Popup][${syncId}] CONTENT_SCRIPT_REQUEST_FAILED:`, err);
        throw new Error('Unable to connect to KodeKloud page. Refresh the page.');
      }
      console.log(`[KodeHub Popup][${syncId}] CONTENT_SCRIPT_RESPONDED:`, response?.status);

      if (response?.status === 'completed_practices') {
        const result: SyncResult = {
          syncId,
          status: 'successful',
          lastSyncedAt: new Date().toISOString(),
          newActivitiesCount: 0,
          coursesUpdated: 0,
          message: response.message,
          tracks: await StorageService.getTracks(),
        };
        await StorageService.saveLastSyncResult(result);
        setLastSync(result);
        setIsSyncing(false);
        return;
      }

      // Handle page loading state gracefully
      if (response?.status === 'waiting_for_data') {
        setIsSyncing(false);
        const existingTracks = await StorageService.getTracks();
        const waitResult: SyncResult = {
          syncId,
          status: 'waiting_for_data',
          lastSyncedAt: new Date().toISOString(),
          newActivitiesCount: 0,
          coursesUpdated: 0,
          message: response.message || 'Page elements are still loading...',
          tracks: existingTracks,
          diagnostics: response.diagnostics,
        };
        setLastSync(waitResult);
        await StorageService.saveLastSyncResult(waitResult);
        return;
      }

      const tracks = response?.data?.tracks || response?.tracks;
      const diagnostics = response?.data?.diagnostics || response?.diagnostics;
      const isSuccess =
        response &&
        (response.status === 'ok' || response.status === 'success' || response.success === true) &&
        Array.isArray(tracks);

      if (isSuccess) {
        console.log(`[KodeHub Popup][${syncId}] COURSES_EXTRACTED: ${tracks.length} tracks found`);

        if (tracks.length === 0) {
          setIsSyncing(false);
          const existingTracks = await StorageService.getTracks();
          const emptyResult: SyncResult = {
            syncId,
            status: 'waiting_for_data',
            lastSyncedAt: new Date().toISOString(),
            newActivitiesCount: 0,
            coursesUpdated: 0,
            message: 'No practice courses detected. Go to Practice tab.',
            tracks: existingTracks,
            diagnostics: {
              ...(diagnostics || {}),
              stage: 'DOM_EXTRACTION',
              status: 'WAITING_FOR_DATA',
              reason: 'NO_COURSES_DETECTED',
              activeTabUrl: tab.url,
            },
          };
          setLastSync(emptyResult);
          await StorageService.saveLastSyncResult(emptyResult);
          return;
        }

        // Delegate authoritative snapshot diffing to background worker
        console.log(`[KodeHub Popup][${syncId}] LOCAL_SYNC_REQUESTED in background worker`);
        const bgResponse = await executeBackgroundSync({
          syncId,
          tracks,
          diagnostics: {
            ...(diagnostics || {}),
            stage: 'BACKGROUND_SYNC',
            status: 'SUCCESS',
            contentScriptInjected,
            contentScriptReady: true,
            activeTabUrl: tab.url,
            backgroundResponseReceived: true,
          },
        });

        if (!bgResponse?.result) throw new Error(bgResponse?.error || 'Could not save progress.');
        if (bgResponse.result) {
          setLastSync(bgResponse.result);
          console.log(`[KodeHub Popup][${syncId}] LOCAL_SYNC_COMPLETED:`, bgResponse.result.message);
        }
        await loadData();
        setIsSyncing(false);
      } else {
        const errorMsg = response?.error || response?.message || 'Unable to read practice courses from page.';
        throw new Error(errorMsg);
      }
    } catch (e: any) {
      console.error(`[KodeHub Popup][${syncId}] SYNC_FAILED:`, e);
      setIsSyncing(false);
      // Preserve existing tracks on failure - NEVER wipe them!
      const existingTracks = await StorageService.getTracks();
      const failResult: SyncResult = {
        syncId,
        status: 'failed',
        lastSyncedAt: new Date().toISOString(),
        newActivitiesCount: 0,
        coursesUpdated: 0,
        message: e?.message || 'Sync failed. Refresh page.',
        tracks: existingTracks,
        diagnostics: {
          stage: 'DOM_EXTRACTION',
          status: 'FAILED',
          reason: e?.message || 'EXTRACTION_FAILURE',
          url: typeof window !== 'undefined' && window.location ? window.location.href : '',
          elementsScanned: 0,
          cardsDiscovered: existingTracks.length,
          strategiesUsed: [],
          extractionDurationMs: 0,
          validationWarnings: [e?.message || 'Unknown failure'],
          timestamp: new Date().toISOString(),
        },
      };
      setLastSync(failResult);
      await StorageService.saveLastSyncResult(failResult);
    }
  };

  useEffect(() => {
    loadData();
    checkActiveTab();
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
      void chrome.runtime.sendMessage({ type: 'REFRESH_BADGE' });
    }

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      const listener = (changes: any, area: string) => {
        if (area === 'local' && (changes.activities || changes.goals || changes.lastSyncResult || changes.githubConfig || changes.tracks)) {
          loadData();
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    }
  }, []);

  const openDashboard = () => {
    if (typeof chrome !== 'undefined' && chrome.tabs) {
      const dashboardUrl = chrome.runtime.getURL('dashboard.html');
      chrome.tabs.create({ url: dashboardUrl });
    } else {
      window.open('/dashboard.html', '_blank');
    }
  };

  const openSolutions = async () => {
    const params = new URLSearchParams({ tab: 'solutions' });
    if (typeof chrome !== 'undefined' && chrome.tabs) {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const source = solutionSourceUrl(tab?.url ?? '');
        if (source) {
          params.set('source', source);
          if (tab.title) params.set('title', tab.title.slice(0, 120));
        }
      } catch {
        // The form can also be opened without a practice link.
      }
      await chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html?${params}`) });
    } else {
      window.open(`/dashboard.html?${params}`, '_blank');
    }
  };

  const handlePushGitHub = () => {
    if (typeof chrome === 'undefined' || isGitHubSyncing) return;
    setIsGitHubSyncing(true);
    chrome.runtime.sendMessage({ type: 'SYNC_GITHUB' }, () => {
      setIsGitHubSyncing(false);
      loadData();
    });
  };

  const now = new Date();
  const dailyStats: DailyStats = calculateDailyStats(activities, goals, now);
  const weeklyData: WeeklyDayStat[] = calculateWeeklyActivity(activities, now);
  const streakInfo: StreakInfo = calculateStreak(activities, now);
  const courseProgress = tracks.filter((track) => track.completedTasks > 0)
    .sort((a, b) => a.trackName.localeCompare(b.trackName));
  const maxWeeklyCount = Math.max(...weeklyData.map((d) => d.tasks + d.questions || d.totalActivities || 1), 16);

  // Format last sync time display
  const formatSyncTime = (isoString?: string) => {
    if (!isoString) return '--:--';
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '--:--';
    }
  };

  if (isLoading) {
    return (
      <div className="w-[380px] h-[480px] bg-[#191817] flex flex-col items-center justify-center text-stone-400 gap-3">
        <RefreshCw className="w-6 h-6 animate-spin text-copper-400" />
        <span className="text-xs">Loading learning data...</span>
      </div>
    );
  }

  return (
    <div className="practice-popup w-[390px] max-h-[580px] overflow-y-auto bg-[#191817] text-stone-100 p-3.5 font-sans select-none antialiased">
      {/* 1. Header Bar */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <img src="/icons/kodehub-copper-128.png" alt="" className="w-7 h-7 rounded-md" />
          <div>
            <div className="text-xs font-bold text-white tracking-tight leading-none">KodeHub</div>
            <div className="text-[10px] text-stone-400 font-medium">KodeKloud Engineer</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Sync Button */}
          <button
            onClick={triggerSync}
            disabled={isSyncing}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold transition active:scale-95 shadow-sm ${
              isKodeKloudTab
                ? 'bg-copper-600 hover:bg-copper-500 text-white'
                : 'bg-stone-800 hover:bg-stone-700 text-stone-300'
            }`}
            title={isKodeKloudTab ? 'Sync progress from active KodeKloud page' : 'Open KodeKloud Engineer to sync'}
          >
            <RefreshCw className={`w-2.5 h-2.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Syncing...' : 'Sync'}</span>
          </button>

          {/* Verification Status Badge */}
          <div
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium border shadow-sm ${
              lastSync?.status === 'successful'
                ? 'bg-emerald-950/70 border-emerald-800/80 text-emerald-400'
                : lastSync?.status === 'failed'
                ? 'bg-rose-950/70 border-rose-800/80 text-rose-400'
                : 'bg-stone-900 border-stone-700 text-stone-400'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                lastSync?.status === 'successful'
                  ? 'bg-emerald-400 animate-pulse'
                  : lastSync?.status === 'failed'
                  ? 'bg-rose-400'
                  : 'bg-stone-500'
              }`}
            />
            <span>
              {lastSync?.status === 'successful'
                ? 'Scanned'
                : lastSync?.status === 'failed'
                ? 'Sync Failed'
                : 'Waiting Data'}
            </span>
          </div>
        </div>
      </div>

      <header className="journal-heading">
        <h2>Today’s practice</h2><time>{formatHeaderDate(now)}</time>
      </header>
      <PracticeSummary stats={dailyStats} />
      {courseProgress.length > 0 && (
        <details className="mb-3 rounded-xl border border-[#403b35] bg-[#2a2724] p-3 text-xs">
          <summary className="cursor-pointer font-semibold text-stone-100">Course task totals</summary>
          <ul className="mt-2 space-y-1 text-stone-300">
            {courseProgress.map((track) => (
              <li key={track.trackId} className="flex justify-between gap-2">
                <span>{track.trackName}</span>
                <span className="shrink-0 tabular-nums">{track.completedTasks}/{track.totalTasks} completed</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* 5. Weekly Activity Card */}
      <div className="bg-[#2a2724] border border-[#403b35] rounded-xl p-3 mb-3 shadow-sm">
        <div className="flex items-center justify-between text-xs mb-2">
          <span className="font-semibold text-white">Weekly activity</span>
          <span className="text-[10px] text-stone-400">Last 7 days</span>
        </div>

        <div className="h-20 flex items-end justify-between gap-1 pt-2">
          {weeklyData.map((d, index) => {
            const count = d.tasks + d.questions || d.totalActivities || 0;
            const barHeight = count > 0 ? Math.min(100, Math.max(14, Math.round((count / maxWeeklyCount) * 100))) : 4;
            const isToday = index === 6;

            return (
              <div key={d.dateStr} className="flex-1 flex flex-col items-center gap-1 group">
                <div
                  className="w-full relative flex items-end justify-center rounded-sm"
                  style={{ height: '56px' }}
                >
                  <div
                    className={`w-full rounded-sm transition-all duration-300 ${
                      count > 0
                        ? isToday
                          ? 'bg-[#e9aa78]'
                          : 'bg-[#bd794b]/80 hover:bg-[#e9aa78]'
                        : 'bg-[#34302b]'
                    }`}
                    style={{ height: `${barHeight}%` }}
                  />
                  {count > 0 && (
                    <span className="absolute -top-4 text-[9px] text-stone-300 opacity-0 group-hover:opacity-100 transition whitespace-nowrap bg-stone-900/90 px-1 rounded pointer-events-none z-10">
                      {count}
                    </span>
                  )}
                </div>
                <span
                  className={`text-[9px] ${
                    isToday ? 'text-copper-400 font-bold' : 'text-stone-400'
                  }`}
                >
                  {d.dayLetter}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 6. Streak Bar */}
      <div className="bg-[#2a2724] border border-[#403b35] rounded-xl px-3 py-2 flex items-center justify-between text-xs mb-3 shadow-sm">
        <div className="flex items-center gap-1.5 font-medium text-stone-200">
          <Flame className="w-4 h-4 text-amber-500 fill-amber-500 animate-pulse" />
          <span>{streakInfo.currentStreak}-day streak</span>
        </div>
        <div className="text-[10px] text-stone-400">
          Longest: {streakInfo.longestStreak} days
        </div>
      </div>

      {/* Sync Status Banner */}
      {lastSync && (
        <div className="mb-2.5 px-2.5 py-1.5 bg-[#2a2724] border border-[#403b35] rounded-xl flex items-center justify-between text-[11px] text-stone-300">
          <div className="flex items-center gap-1.5 truncate">
            {lastSync.status === 'successful' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : lastSync.status === 'failed' ? (
              <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            ) : (
              <Clock3 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            <span className="truncate">{lastSync.message || 'Ready to sync'}</span>
          </div>
          <span className="text-[10px] text-stone-400 font-mono shrink-0 ml-2">
            {formatSyncTime(lastSync.lastSyncedAt)}
          </span>
        </div>
      )}

      {/* GitHub Sync Status Bar (Decoupled from local sync) */}
      {gitHubConfig?.selectedRepo && (
        <div className="mb-2.5 px-2.5 py-1.5 bg-[#211f1d] border border-[#403b35] rounded-xl flex items-center justify-between text-[10px] text-stone-300">
          <div className="flex items-center gap-1.5 truncate">
            <Github className="w-3 h-3 text-stone-400 shrink-0" />
            <span className="truncate text-stone-300 font-mono">
              {gitHubConfig.selectedRepo.name}
            </span>
            {gitHubConfig.autoSync && (
              <span className="text-[8px] px-1 rounded bg-copper-950/90 text-copper-400 border border-copper-800/80">
                Auto
              </span>
            )}
            {gitHubConfig.lastSyncStatus === 'syncing' && (
              <span className="text-[8px] px-1.5 py-0.5 rounded bg-amber-950/90 text-amber-300 border border-amber-800/80 flex items-center gap-1">
                <RefreshCw className="w-2 h-2 animate-spin" />
                Pushing...
              </span>
            )}
            {gitHubConfig.lastSyncStatus === 'failed' && (
              <span
                className="text-[8px] px-1.5 py-0.5 rounded bg-rose-950/90 text-rose-300 border border-rose-800/80"
                title={gitHubConfig.lastSyncError || 'GitHub push failed'}
              >
                Push Failed
              </span>
            )}
          </div>
          <button
            onClick={handlePushGitHub}
            disabled={isGitHubSyncing || gitHubConfig.lastSyncStatus === 'syncing'}
            className="text-copper-400 hover:text-copper-300 flex items-center gap-1 shrink-0 font-medium hover:underline disabled:opacity-50"
            title="Push verified progress to GitHub"
          >
            <RefreshCw className={`w-2.5 h-2.5 ${isGitHubSyncing || gitHubConfig.lastSyncStatus === 'syncing' ? 'animate-spin' : ''}`} />
            <span>{isGitHubSyncing || gitHubConfig.lastSyncStatus === 'syncing' ? 'Pushing...' : gitHubConfig.lastSyncStatus === 'failed' ? 'Retry' : 'Push'}</span>
          </button>
        </div>
      )}

      {gitHubConfig?.lastSyncStatus === 'failed' && gitHubConfig.lastSyncError && (
        <p className="mb-2.5 px-2 text-[10px] text-rose-300" role="status">{gitHubConfig.lastSyncError}</p>
      )}

      {/* 7. Action Footer */}
      <div className="flex items-center gap-2 pt-1 border-t border-[#403b35]">
        <button
          onClick={() => setIsLogModalOpen(true)}
          className="flex-1 bg-copper-600 hover:bg-copper-500 text-white font-semibold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition active:scale-98 shadow-sm"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Log Activity</span>
        </button>

        <button
          type="button"
          onClick={openSolutions}
          className="rounded-xl border border-[#403b35] bg-[#2a2724] px-2 py-2 text-xs text-stone-300 hover:text-white"
        >
          Save solution
        </button>

        <button
          onClick={openDashboard}
          className="bg-[#2a2724] hover:bg-[#34302b] text-stone-300 hover:text-white p-2 rounded-xl border border-[#403b35] transition flex items-center justify-center"
          title="Open Full Analytics Dashboard"
        >
          <span className="text-xs">Dashboard</span><ExternalLink className="ml-2 w-4 h-4" />
        </button>
      </div>

      {/* Modal for Manual Activity Logging */}
      <ActivityLogModal
        isOpen={isLogModalOpen}
        onClose={() => setIsLogModalOpen(false)}
        courses={courses}
        onActivitySaved={loadData}
      />
    </div>
  );
};
