export type AuditCategory =
  | 'performance'
  | 'seo'
  | 'accessibility'
  | 'best_practices';

export const AUDIT_CATEGORIES: readonly AuditCategory[] = [
  'performance',
  'seo',
  'accessibility',
  'best_practices',
] as const;

export type DeviceProfile = 'mobile' | 'desktop';
export type DeviceSelection = 'mobile' | 'desktop' | 'both';

export type ScanStatus = 'queued' | 'running' | 'completed' | 'failed';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type ExplanationMode = 'simple' | 'developer';
export type ComplexityLevel = 'low' | 'medium' | 'high';

export type ProposalStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED';

export type ReviewDecision =
  | 'SUBMITTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'REOPENED'
  | 'SUPERSEDED';

export type GitHubInstallationStatus = 'active' | 'disconnected' | 'suspended';

export type GitHubExecutionStatus =
  | 'pending'
  | 'branch_created'
  | 'committed'
  | 'pr_opened'
  | 'failed'
  | 'abandoned';

export interface Profile {
  uid: string;
  displayName: string;
  email: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface Site {
  id: string;
  ownerUid: string;
  name: string;
  canonicalUrl: string;
  canonicalOrigin: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ScanMetadataV1 {
  schemaVersion: 1;
  sourceEngine: string;
  requestedUrl: string;
  finalUrl: string | null;
  fetchedAt: string | null;
  labMetrics: Record<string, { value: number | null; unit: string; displayValue?: string }>;
  fieldMetrics: Record<string, { value: number | null; unit: string; category?: string }>;
  limitations: string[];
  categorySummaries: Partial<Record<AuditCategory, { score: number | null; auditCount: number }>>;
}

export interface Scan {
  id: string;
  siteId: string;
  ownerUid: string;
  submittedUrl: string;
  deviceProfile: DeviceProfile;
  status: ScanStatus;
  scannerVersion: string;
  rescanOfScanId: string | null;
  idempotencyKey: string | null;
  startedAt: string | null;
  completedAt: string | null;
  failureCode: string | null;
  safeFailureMessage: string | null;
  rawMetadata: ScanMetadataV1 | Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ScanResult {
  id: string;
  scanId: string;
  ownerUid: string;
  category: AuditCategory;
  score: number | null;
  scoreSource: string;
  scoreMode: 'lab' | 'field' | 'hybrid';
  metricsJson: Record<string, unknown>;
  rawSummaryJson: Record<string, unknown>;
  createdAt: string;
}

export interface Finding {
  id: string;
  scanId: string;
  ownerUid: string;
  category: AuditCategory;
  sourceEngine: string;
  ruleId: string;
  title: string;
  description: string;
  severity: Severity;
  priority: number;
  priorityReason: string;
  evidenceJson: Record<string, unknown>;
  affectedUrl: string;
  affectedElement: string | null;
  metricValue: number | null;
  metricUnit: string | null;
  documentationUrl: string | null;
  recommendedAction: string;
  fingerprint: string;
  createdAt: string;
}

export interface ScanReport {
  scan: Scan;
  site: Site;
  results: ScanResult[];
  findings: Finding[];
  severityCounts: Record<Severity, number>;
}

export interface ScanComparison {
  baselineScanId: string;
  currentScanId: string;
  siteId: string;
  deviceProfile: DeviceProfile;
  categoryDeltas: Array<{
    category: AuditCategory;
    baselineScore: number | null;
    currentScore: number | null;
    delta: number | null;
  }>;
  findingCounts: {
    baseline: number;
    current: number;
    delta: number;
  };
  severityDistribution: {
    baseline: Record<Severity, number>;
    current: Record<Severity, number>;
  };
  newFindings: Finding[];
  resolvedFindings: Finding[];
  note: string;
}

export interface SimpleExplanationOutput {
  mode: 'simple';
  summary: string;
  whyItMatters: string;
  businessImpact: string;
  severityPlain: string;
  evidenceSummary: string;
  nextSteps: string[];
  priorityGuidance: string;
  confirmedFacts: string[];
  hypotheses: string[];
}

export interface DeveloperExplanationOutput {
  mode: 'developer';
  technicalDescription: string;
  evidenceAnalysis: string;
  potentialCauses: string[];
  browserBehavior: string;
  suggestedImplementation: string;
  codeContext: string | null;
  risks: string[];
  validationMethod: string;
  confirmedFacts: string[];
  hypotheses: string[];
}

export type StructuredExplanation =
  | SimpleExplanationOutput
  | DeveloperExplanationOutput;

export interface AIExplanationRecord {
  id: string;
  ownerUid: string;
  findingId: string;
  mode: ExplanationMode;
  artifactType: 'explanation' | 'summary';
  structuredOutput: StructuredExplanation;
  modelMetadata: Record<string, unknown>;
  createdAt: string;
}

export interface StructuredRecommendation {
  objective: string;
  proposedImprovement: string;
  reason: string;
  expectedBenefit: string;
  complexity: ComplexityLevel;
  risks: string[];
  implementationSteps: string[];
  validationStrategy: string;
  relatedFindingId: string;
}

export interface AIRecommendationRecord {
  id: string;
  ownerUid: string;
  findingId: string;
  structuredRecommendation: StructuredRecommendation;
  evidence: Record<string, unknown>;
  expectedImpact: string;
  complexity: ComplexityLevel;
  validationPlan: string;
  modelMetadata: Record<string, unknown>;
  createdAt: string;
}

export interface FixProposal {
  id: string;
  ownerUid: string;
  findingId: string;
  recommendationId: string | null;
  repositoryId: string | null;
  baseCommitSha: string | null;
  title: string;
  problem: string;
  proposedChange: string;
  expectedBenefit: string;
  relevantContext: string | null;
  risks: string;
  validationPlan: string;
  targetFiles: string[];
  unifiedDiff: string | null;
  contentHash: string;
  version: number;
  status: ProposalStatus;
  createdAt: string;
  updatedAt: string;
}

export interface FixProposalReview {
  id: string;
  proposalId: string;
  ownerUid: string;
  decision: ReviewDecision;
  comments: string | null;
  approvedVersion: number;
  approvedContentHash: string;
  decidedAt: string;
}

export interface GitHubInstallation {
  id: string;
  ownerUid: string;
  installationId: number;
  accountId: number | null;
  accountLogin: string;
  accountType: 'User' | 'Organization';
  verifiedGitHubUserId: number | null;
  appId: number | null;
  status: GitHubInstallationStatus;
  permissionsJson: Record<string, unknown>;
  metadataJson: Record<string, unknown>;
  connectedAt: string;
  suspendedAt: string | null;
  disconnectedAt: string | null;
  updatedAt: string;
}

export interface GitHubRepository {
  id: string;
  ownerUid: string;
  installationRecordId: string;
  githubRepoId: number;
  fullName: string;
  defaultBranch: string;
  isPrivate: boolean;
  isSelected: boolean;
  siteId: string | null;
  metadataJson: Record<string, unknown>;
  removedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubExecution {
  id: string;
  ownerUid: string;
  proposalId: string;
  repositoryId: string;
  approvalReviewId: string;
  baseBranch: string;
  baseCommitSha: string;
  featureBranch: string;
  diffHash: string;
  commitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  executionStatus: GitHubExecutionStatus;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  safeFailureMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UsageSummary {
  periodDate: string;
  scanCount: number;
  scanLimit: number;
  scanRemaining: number;
  aiRequestCount: number;
  aiLimit: number;
  aiRemaining: number;
  burstLimit: number;
  burstWindowSeconds: number;
}
