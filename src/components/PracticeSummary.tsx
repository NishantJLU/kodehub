import type { DailyStats } from '../types';
import { formatDuration } from '../utils/dateUtils';

export function PracticeSummary({ stats }: { stats: DailyStats }) {
  const completed = stats.tasksCompleted || stats.questionsSolved;
  const metrics = [
    ['Tasks recorded', stats.tasksCompleted],
    ['Labs', stats.labsCompleted],
    ['Lessons', stats.lessonsCompleted],
    ['Study time', formatDuration(stats.learningTimeMinutes)],
  ] as const;

  return (
    <section className="practice-summary" aria-label="Today's practice">
      <div className="practice-goal">
        <h3>Daily practice goal</h3>
        <div className="goal-count">{completed}<small> / {stats.dailyGoal}</small></div>
        <progress aria-label="Daily practice goal" max={100} value={stats.progressPercent} />
      </div>
      <dl className="practice-metrics">
        {metrics.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    </section>
  );
}
