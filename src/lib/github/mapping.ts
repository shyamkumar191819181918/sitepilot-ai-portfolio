import type { Finding } from '@/types/domain';

export interface CandidateFileMatch {
  path: string;
  confidence: 'medium' | 'low';
  reason: string;
}

/**
 * Evidence-based heuristic mapping of audit findings to candidate repository files.
 * Always communicates uncertainty honestly — never claims a file is definitively responsible
 * without direct code/runtime proof.
 */
export function mapFindingToCandidateFiles(
  finding: Finding,
  filePaths: string[]
): {
  matches: CandidateFileMatch[];
  uncertaintyNote: string;
} {
  const lowerFiles = filePaths.map((path) => ({ path, lower: path.toLowerCase() }));
  const matches: CandidateFileMatch[] = [];
  const seen = new Set<string>();

  const add = (path: string, confidence: 'medium' | 'low', reason: string) => {
    if (seen.has(path) || matches.length >= 12) return;
    seen.add(path);
    matches.push({ path, confidence, reason });
  };

  let pathname = '';
  try {
    pathname = new URL(finding.affectedUrl).pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  } catch {
    pathname = '';
  }

  // 1. Match URL route segments where possible
  if (pathname) {
    const slug = pathname.split('/').pop() ?? '';
    if (slug.length >= 2) {
      for (const f of lowerFiles) {
        if (
          f.lower.includes(`/${slug}/page.`) ||
          f.lower.endsWith(`/${slug}.html`) ||
          f.lower.endsWith(`/${slug}.tsx`) ||
          f.lower.endsWith(`/${slug}.jsx`)
        ) {
          add(f.path, 'medium', `File path aligns with affected URL route segment "/${slug}".`);
        }
      }
    }
  } else {
    for (const f of lowerFiles) {
      if (
        f.lower === 'src/app/page.tsx' ||
        f.lower === 'app/page.tsx' ||
        f.lower === 'pages/index.tsx' ||
        f.lower === 'index.html'
      ) {
        add(f.path, 'medium', 'Common root entry file corresponding to the site homepage.');
      }
    }
  }

  // 2. Category / rule specific heuristics
  const rule = finding.ruleId.toLowerCase();
  if (finding.category === 'seo' || rule.includes('meta') || rule.includes('title') || rule.includes('robots') || rule.includes('canonical')) {
    for (const f of lowerFiles) {
      if (
        f.lower.endsWith('layout.tsx') ||
        f.lower.endsWith('robots.ts') ||
        f.lower.endsWith('robots.txt') ||
        f.lower.endsWith('sitemap.ts') ||
        f.lower.endsWith('sitemap.xml') ||
        f.lower.endsWith('next.config.ts') ||
        f.lower.endsWith('next.config.js') ||
        f.lower.endsWith('next.config.mjs') ||
        f.lower.endsWith('index.html')
      ) {
        add(f.path, 'low', `Likely controls metadata, headers, or indexing relevant to rule "${finding.ruleId}".`);
      }
    }
  }

  if (finding.category === 'accessibility' || rule.includes('contrast') || rule.includes('alt') || rule.includes('aria') || rule.includes('label')) {
    for (const f of lowerFiles) {
      if (f.lower.endsWith('globals.css') || f.lower.endsWith('layout.tsx') || f.lower.includes('/components/')) {
        add(f.path, 'low', `May define UI markup, labels, or color tokens related to "${finding.ruleId}".`);
      }
    }
  }

  if (finding.category === 'performance' || rule.includes('lcp') || rule.includes('cls') || rule.includes('render-blocking') || rule.includes('image')) {
    for (const f of lowerFiles) {
      if (
        f.lower.endsWith('next.config.ts') ||
        f.lower.endsWith('next.config.mjs') ||
        f.lower.endsWith('layout.tsx') ||
        f.lower.endsWith('globals.css')
      ) {
        add(f.path, 'low', `Frequently influences asset loading, fonts, or layout stability for "${finding.ruleId}".`);
      }
    }
  }

  if (finding.category === 'best_practices' || rule.includes('csp') || rule.includes('header') || rule.includes('console')) {
    for (const f of lowerFiles) {
      if (f.lower.includes('next.config.') || f.lower.includes('middleware.') || f.lower.includes('headers')) {
        add(f.path, 'low', `Common location for HTTP security headers and runtime behavior relevant to "${finding.ruleId}".`);
      }
    }
  }

  return {
    matches,
    uncertaintyNote:
      'These candidate files are heuristic matches based on file names, route segments, and audit rule category. Inspect the file contents before proposing or approving any change.',
  };
}
