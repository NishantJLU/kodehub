import type { GitHubConfig } from '../types';

export const solutionFormats = {
  md: 'Markdown notes',
  sh: 'Shell',
  py: 'Python',
  cpp: 'C++',
  js: 'JavaScript',
  ts: 'TypeScript',
  yaml: 'YAML',
  json: 'JSON',
  tf: 'Terraform',
  txt: 'Plain text',
} as const;

export type SolutionFormat = keyof typeof solutionFormats;

export interface SolutionDestination {
  repo: string;
  branch: string;
}

export interface PracticeSolution {
  id: string;
  title: string;
  format: SolutionFormat;
  content: string;
  sourceUrl?: string;
  savedAt: string;
  destination?: SolutionDestination;
}

export function getSolutionDestination(config: GitHubConfig | null): SolutionDestination | undefined {
  const repo = config?.selectedRepo;
  if (!repo || !config.token) return undefined;
  return { repo: repo.full_name, branch: config.branch || repo.default_branch || 'main' };
}

export function sameSolutionDestination(a: SolutionDestination | undefined, b: SolutionDestination): boolean {
  return a?.repo.toLowerCase() === b.repo.toLowerCase() && a.branch === b.branch;
}

export function solutionSourceUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && ['engineer.kodekloud.com', 'app.kodekloud.com'].includes(url.hostname)) {
      return url.origin + url.pathname;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function solutionDirectory(solution: PracticeSolution): string {
  const slug = solution.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `Solutions/${slug || 'practice'}-${solution.id}`;
}
