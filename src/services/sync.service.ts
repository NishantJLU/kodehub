import { TrackProgress, TrackSnapshot, DailyActivity, SyncResult } from '../types';

export function generateStableTrackId(trackName: string): string {
  const normalized = trackName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `track-${normalized || 'unnamed'}`;
}

function recordedRange(activity: DailyActivity): [number, number] | undefined {
  const match = activity.id.match(/-(\d+)-to-(\d+)$/);
  if (activity.source !== 'verified_platform' || !activity.trackId ||
      !activity.id.startsWith(`act-sync-${activity.trackId}-`) || !match) return;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end > start && end - start === activity.quantity) return [start, end];
}

export function reconcileCourseSnapshots(
  incoming: TrackProgress[], stored: TrackProgress[], activities: DailyActivity[],
) {
  const canonicalByCourseId = new Map<string, TrackProgress>();
  const observedCourseIds = new Set(incoming.map((track) => track.courseId));
  const duplicateIds = new Set<string>();
  for (const track of [...stored, ...incoming]) {
    const id = track.courseId?.toLowerCase();
    if (!id || !/^[a-f0-9]{24}$/.test(id)) continue;
    const canonical = canonicalByCourseId.get(id);
    if (!canonical) {
      canonicalByCourseId.set(id, track);
      continue;
    }
    if (canonical.trackId === track.trackId || !observedCourseIds.has(track.courseId)) continue;

    // Older scans can have saved a task title as a second course. Remove its
    // history only when the canonical course already covers each recorded task.
    const ranges = activities.filter((activity) => activity.trackId === canonical.trackId)
      .map(recordedRange).filter((range) => range !== undefined).sort(([a], [b]) => a - b);
    const aliases = activities.filter((activity) => activity.trackId === track.trackId);
    if (aliases.every((activity) => {
      const range = recordedRange(activity);
      if (!range) return false;
      let covered = range[0];
      for (const [start, end] of ranges) {
        if (start > covered) break;
        covered = Math.max(covered, end);
        if (covered >= range[1]) return true;
      }
      return false;
    })) duplicateIds.add(track.trackId);
  }

  const tracks = new Map<string, TrackProgress>();
  for (const track of incoming) {
    const canonical = canonicalByCourseId.get(track.courseId?.toLowerCase() ?? '');
    const normalized = canonical ? { ...track, trackId: canonical.trackId, trackName: canonical.trackName } : track;
    const previous = tracks.get(normalized.trackId);
    if (!previous || track.trackId === normalized.trackId) tracks.set(normalized.trackId, normalized);
  }

  return { tracks: [...tracks.values()], duplicateIds };
}

export interface SyncProcessResult {
  newActivities: DailyActivity[];
  updatedSnapshots: Record<string, TrackSnapshot>;
  newCompletionsCount: number;
  coursesUpdatedCount: number;
  tracks: TrackProgress[];
}

/**
 * Pure synchronization processor:
 * Compares incoming track progress snapshots against previously stored snapshots.
 * Only records newly observed completions (deltas).
 * Never assumes historical tasks were completed today.
 * Never fabricates learning history.
 */
export function processSyncSnapshots(
  incomingTracks: TrackProgress[],
  previousSnapshots: Record<string, TrackSnapshot>,
  options: { timestamp?: string } = {}
): SyncProcessResult {
  const now = options.timestamp || new Date().toISOString();
  const updatedSnapshots: Record<string, TrackSnapshot> = { ...previousSnapshots };
  const newActivities: DailyActivity[] = [];
  let newCompletionsCount = 0;
  let coursesUpdatedCount = 0;

  for (const track of incomingTracks) {
    const trackId = track.trackId || generateStableTrackId(track.trackName);
    const currCount = Number(track.completedTasks) || 0;
    const prevSnapshot = previousSnapshots[trackId];

    if (!prevSnapshot) {
      // First time observing this track:
      // Store initial snapshot baseline.
      // Do NOT assume past cumulative completions happened today.
      updatedSnapshots[trackId] = {
        trackId,
        completedTasks: currCount,
        observedAt: now,
      };
      coursesUpdatedCount++;
      // No delta on first observation
      continue;
    }

    const prevCount = Number(prevSnapshot.completedTasks) || 0;
    const delta = currCount - prevCount;

    if (delta > 0) {
      // Newly observed completion!
      newCompletionsCount += delta;
      coursesUpdatedCount++;

      // Create stable idempotent activity record
      newActivities.push({
        id: `act-sync-${trackId}-${prevCount}-to-${currCount}`,
        trackId,
        courseName: track.trackName,
        activityType: 'task',
        quantity: delta,
        completedAt: now,
        source: 'verified_platform',
        title: `${track.trackName} - ${delta} Task${delta > 1 ? 's' : ''} Completed`,
        durationMinutes: delta * 15, // Estimate 15 mins per task
        notes: `Verified on KodeKloud (${currCount}/${track.totalTasks} total completed)`,
      });

      // Update stored snapshot
      updatedSnapshots[trackId] = {
        trackId,
        completedTasks: currCount,
        observedAt: now,
      };
    }
    // Keep the highest recorded completion count so a temporary reset cannot
    // count those same tasks a second time when the counter catches up.
  }

  return {
    newActivities,
    updatedSnapshots,
    newCompletionsCount,
    coursesUpdatedCount,
    tracks: incomingTracks,
  };
}
