import { expect, it } from 'vitest';
import { readCompletedPractices } from '../src/content/kodekloud';
import { completedPracticeMarkdown } from '../src/utils/completedPractices';

it('reads dated Revisit cards without counting hidden or neighboring practice cards', () => {
  const controls: unknown[] = [];
  const body = {};
  for (const [label, text, visible] of [
    ['Revisit', 'Level 4\nLinux\n2026-12-10\nRevisit', true],
    ['Revisit', '100 Days of Cloud (AWS)\n2026-12-09\n2026-12-09\nRevisit', true],
    ['Revisit', 'Hidden course\n2026-12-10\nRevisit', false],
    ['Continue', 'Active course\n2026-12-10\nContinue', true],
  ] as const) {
    const action = { textContent: label, getClientRects: () => visible ? [1] : [] };
    controls.push({ ...action, parentElement: {
      innerText: text, parentElement: body, querySelectorAll: () => [action],
    } });
  }
  expect(readCompletedPractices({ body, querySelectorAll: () => controls } as unknown as Document))
    .toEqual([
      { title: 'Linux (Level 4)', date: '2026-12-10' },
      { title: '100 Days of Cloud (AWS)', date: '2026-12-09' },
    ]);
});

it('preserves previously recorded rows and is idempotent across repeat observations', () => {
  const previous = '| Git (Level 1) | 2026-12-05 |\n';
  const observed = [{ title: 'Linux (Level 4)', date: '2026-12-10' }];
  const updated = completedPracticeMarkdown(previous, observed);
  expect(updated).toContain(previous);
  expect(updated).toContain('| Linux (Level 4) | 2026-12-10 |');
  expect(completedPracticeMarkdown(updated, observed)).toBe(updated);
});
