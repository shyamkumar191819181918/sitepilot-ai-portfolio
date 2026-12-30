import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  Compass,
  GitPullRequest,
  Lock,
  ShieldCheck,
  Sparkles,
  Gauge,
  Search,
  Accessibility,
  Sliders,
  UserCheck,
  Code2,
} from 'lucide-react';

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-8">
          <Link href="/" className="flex items-center gap-2.5 font-bold text-slate-900">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Compass className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-base tracking-tight">SitePilot AI</span>
          </Link>
          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex" aria-label="Landing navigation">
            <a href="#features" className="hover:text-slate-900">Features</a>
            <a href="#how-it-works" className="hover:text-slate-900">How it works</a>
            <a href="#audiences" className="hover:text-slate-900">For Teams</a>
            <a href="#security" className="hover:text-slate-900">Security</a>
          </nav>
          <div className="flex items-center gap-2.5">
            <Link
              href="/auth/login"
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              Sign in
            </Link>
            <Link
              href="/auth/signup"
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Get started
            </Link>
          </div>
        </div>
      </header>

      <main>
      {/* Hero */}
      <section className="relative overflow-hidden border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-8 sm:py-24">
          <div className="grid gap-12 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-7 space-y-6">
              <span className="inline-flex items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Don&apos;t just find website problems. Help fix them.
              </span>
              <h1 className="text-4xl font-extrabold tracking-tight text-slate-900 sm:text-5xl">
                Find website problems. Understand them. Fix them with confidence.
              </h1>
              <p className="max-w-2xl text-lg leading-relaxed text-slate-600">
                SitePilot AI analyses website performance, SEO, accessibility and best practices,
                explains issues using AI and helps developers manage proposed improvements with
                human approval.
              </p>
              <div className="flex flex-wrap gap-3 pt-2">
                <Link
                  href="/auth/signup"
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 shadow-sm"
                >
                  Open SitePilot AI
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <a
                  href="#how-it-works"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Explore the workflow
                </a>
              </div>
            </div>

            {/* Honest Product Workflow Preview Card (no fake stats/scores) */}
            <div className="lg:col-span-5">
              <div className="rounded-2xl border border-slate-200 bg-slate-900 p-6 text-slate-100 shadow-lg">
                <p className="text-xs font-semibold uppercase tracking-wider text-blue-400">
                  Controlled Improvement Pipeline
                </p>
                <ol className="mt-4 space-y-3 text-sm">
                  {[
                    ['1', 'Website Audit', 'PageSpeed Insights (Mobile & Desktop) across 4 categories'],
                    ['2', 'Evidence-Backed Findings', 'Normalized, fingerprinted rules stored in PostgreSQL'],
                    ['3', 'Dual-Mode AI Explanations', 'Plain-English Simple Mode & technical Developer Mode'],
                    ['4', 'Fix Approval Centre', 'Content-hashed proposals with explicit human sign-off'],
                    ['5', 'Controlled GitHub PRs', 'Feature branch only, secret-scanned, never auto-merged'],
                  ].map(([step, heading, desc]) => (
                    <li
                      key={step}
                      className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-800/60 p-3"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">
                        {step}
                      </span>
                      <div>
                        <p className="font-semibold text-white">{heading}</p>
                        <p className="text-xs text-slate-300">{desc}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Four Audit Categories */}
      <section id="features" className="mx-auto max-w-6xl px-4 py-16 sm:px-8">
        <div className="max-w-2xl">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Four essential audit categories in one workflow
          </h2>
          <p className="mt-2 text-slate-600">
            Every scan normalizes real PageSpeed Insights lab and field measurements into structured,
            comparable records without invented metrics.
          </p>
        </div>
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              icon: Gauge,
              title: 'Performance',
              body: 'Core Web Vitals lab metrics (LCP, FCP, CLS, TBT, Speed Index), CrUX field data when available, and prioritized diagnostics.',
            },
            {
              icon: Search,
              title: 'SEO',
              body: 'Crawlability, metadata, titles, canonical rules, and structured evidence linked directly to the affected URL.',
            },
            {
              icon: Accessibility,
              title: 'Accessibility',
              body: 'Rule IDs, severity classification, affected DOM selectors, and standards documentation for inclusive interfaces.',
            },
            {
              icon: Sliders,
              title: 'Best Practices',
              body: 'Browser health, modern web standards, security hygiene, and actionable recommendations with honest measurement limits.',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <h3 className="mt-4 text-base font-semibold text-slate-900">{item.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{item.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* How it works */}
      <section id="how-it-works" className="border-y border-slate-200 bg-white py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-8">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            From audit finding to reviewed pull request
          </h2>
          <p className="mt-2 max-w-2xl text-slate-600">
            SitePilot AI separates detection, explanation, human approval, and GitHub execution so
            automated output never mutates your repository unreviewed.
          </p>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {[
              {
                title: '1. Register & Scan Safely',
                body: 'Add a public website URL. Server-side SSRF validation checks protocol, ports, IP ranges, and DNS resolution before reserving atomic scan quota.',
              },
              {
                title: '2. Understand with Gemini AI',
                body: 'Request Simple Mode summaries for business clarity or Developer Mode technical analysis distinguishing confirmed facts from hypotheses.',
              },
              {
                title: '3. Approve & Open a PR',
                body: 'Inspect candidate files, review the unified diff, record explicit approval tied to the content hash, and open a feature-branch pull request.',
              },
            ].map((step) => (
              <div key={step.title} className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                <h3 className="font-semibold text-slate-900">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{step.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Audiences */}
      <section id="audiences" className="mx-auto max-w-6xl px-4 py-16 sm:px-8">
        <div className="grid gap-6 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex items-center gap-2 text-blue-700 font-semibold text-sm">
              <UserCheck className="h-4 w-4" aria-hidden="true" />
              Business Owners
            </div>
            <h3 className="mt-3 text-xl font-bold text-slate-900">Clear decisions without jargon</h3>
            <ul className="mt-4 space-y-2.5 text-sm text-slate-600">
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Plain-English Simple Mode explanations of every finding</li>
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Business impact and practical priority guidance</li>
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Explicit Approve or Reject controls in the Fix Approval Centre</li>
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Before/after scan comparisons with honest limitations</li>
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex items-center gap-2 text-indigo-700 font-semibold text-sm">
              <Code2 className="h-4 w-4" aria-hidden="true" />
              Developers
            </div>
            <h3 className="mt-3 text-xl font-bold text-slate-900">Evidence-first engineering workflow</h3>
            <ul className="mt-4 space-y-2.5 text-sm text-slate-600">
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Technical evidence, DOM selectors, and metric units</li>
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />GitHub App integration with short-lived installation tokens</li>
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Heuristic finding-to-source mapping with transparent uncertainty</li>
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />Unified diff review, stale-commit rejection, and branch PR creation</li>
            </ul>
          </div>
        </div>
      </section>

      {/* Fix Centre & Security */}
      <section id="security" className="border-t border-slate-200 bg-slate-900 py-16 text-slate-100">
        <div className="mx-auto max-w-6xl px-4 sm:px-8">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Security-first by architecture
            </h2>
            <p className="mt-2 text-slate-300">
              Designed as a clean-room reference platform with defense-in-depth across identity,
              database isolation, network egress, AI prompts, and GitHub writes.
            </p>
          </div>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                icon: Lock,
                title: 'PostgreSQL RLS & Least Privilege',
                body: 'Every owner-scoped table enforces Row-Level Security with transaction-local verified Firebase UIDs and a restricted runtime role.',
              },
              {
                icon: ShieldCheck,
                title: 'SSRF & Prompt-Injection Defense',
                body: 'Strict URL/DNS validation blocks private/metadata IPs. Website and repository content is isolated as untrusted data and secret-redacted.',
              },
              {
                icon: GitPullRequest,
                title: 'Human-Approved GitHub Writes',
                body: 'Every branch/PR verifies an explicit approval record matching the exact content hash and base commit SHA. Never writes to main.',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="rounded-xl border border-slate-800 bg-slate-800/60 p-5">
                  <Icon className="h-5 w-5 text-blue-400" aria-hidden="true" />
                  <h3 className="mt-3 font-semibold text-white">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-300">{item.body}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-sm text-slate-600 sm:flex-row sm:px-8">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <Compass className="h-4 w-4 text-blue-600" aria-hidden="true" />
            SitePilot AI
          </div>
          <p className="text-center text-xs text-slate-500">
            Portfolio engineering project — MIT License. No fabricated metrics or commercial billing.
          </p>
          <div className="flex items-center gap-4">
            <Link href="/auth/login" className="hover:text-slate-900">Sign in</Link>
            <Link href="/auth/signup" className="hover:text-slate-900">Create account</Link>
            <Link href="/dashboard" className="hover:text-slate-900">Dashboard</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
