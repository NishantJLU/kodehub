export interface CompletedPractice {
  title: string;
  date: string;
}

export function mergeCompletedPractices(...lists: CompletedPractice[][]): CompletedPractice[] {
  const records = new Map<string, CompletedPractice>();
  for (const { title, date } of lists.flat()) {
    records.set(JSON.stringify([title.toLowerCase(), date]), { title, date });
  }
  return [...records.values()].sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

export function completedPracticeMarkdown(previous: string, observed: CompletedPractice[]): string {
  if (!observed.length) return previous;
  const existing = [...previous.matchAll(/^\| ([^|]+?) \| (\d{4}-\d{2}-\d{2}) \|$/gm)]
    .map(([, title, date]) => ({ title, date }));
  const rows = mergeCompletedPractices(existing, observed)
    .map(({ title, date }) => `| ${title} | ${date} |`);
  return ['### Completed practices', '', '| Practice | Completed on |', '| --- | --- |', ...rows,
    '', 'Recorded from the Completed tab in KodeKloud Engineer.', ''].join('\n');
}
