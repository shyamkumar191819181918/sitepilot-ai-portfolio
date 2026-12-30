import crypto from 'node:crypto';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import {
  normalizeAndValidateRepoPath,
  normalizeFullCommitSha,
  validateBranchName,
  validateRepoFullName,
} from './path-guard';

const MAX_INSPECT_FILE_BYTES = 256 * 1024; // 256 KiB
const MAX_PAGINATION_PAGES = 20;

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function assertValidInstallationId(installationId: number): number {
  if (!Number.isInteger(installationId) || installationId <= 0) {
    throw new AppError(400, 'INVALID_INSTALLATION_ID', 'GitHub installation ID must be a positive integer.');
  }
  return installationId;
}

function getValidatedApiBaseUrl(): string {
  const env = getServerEnv();
  const base = env.GITHUB_API_BASE_URL.replace(/\/$/, '');
  if (env.NODE_ENV === 'production' && !base.startsWith('https://')) {
    throw new AppError(500, 'GITHUB_CONFIG_ERROR', 'GITHUB_API_BASE_URL must use HTTPS in production.');
  }
  return base;
}

function getValidatedOAuthBaseUrl(): string {
  const env = getServerEnv();
  const base = env.GITHUB_OAUTH_BASE_URL.replace(/\/$/, '');
  if (env.NODE_ENV === 'production' && !base.startsWith('https://')) {
    throw new AppError(500, 'GITHUB_CONFIG_ERROR', 'GITHUB_OAUTH_BASE_URL must use HTTPS in production.');
  }
  return base;
}

/**
 * Generates a short-lived RS256 GitHub App JWT on the server.
 * Never exposes private keys or tokens to the browser.
 */
export function createGitHubAppJwt(): string {
  const env = getServerEnv();
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
    throw new AppError(
      503,
      'GITHUB_APP_NOT_CONFIGURED',
      'GitHub App credentials are not configured on this server.'
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 540, // 9 minutes max
      iss: env.GITHUB_APP_ID,
    })
  );
  const signingInput = `${header}.${payload}`;
  const privateKey = env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, '\n');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(privateKey));
  return `${signingInput}.${signature}`;
}

export function verifyGitHubWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | null
): boolean {
  const env = getServerEnv();
  if (!env.GITHUB_WEBHOOK_SECRET || !signatureHeader) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;

  const expected = `sha256=${crypto
    .createHmac('sha256', env.GITHUB_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex')}`;

  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function assertGitHubReadPermission(permissions: Record<string, unknown> | null | undefined): void {
  const contents = permissions?.contents;
  if (contents !== 'read' && contents !== 'write') {
    throw new AppError(
      403,
      'GITHUB_INSUFFICIENT_PERMISSIONS',
      'GitHub App installation lacks contents:read permission for repository inspection.'
    );
  }
}

export function assertGitHubWritePermissions(permissions: Record<string, unknown> | null | undefined): void {
  if (permissions?.contents !== 'write' || permissions?.pull_requests !== 'write') {
    throw new AppError(
      403,
      'GITHUB_INSUFFICIENT_PERMISSIONS',
      'GitHub App installation requires contents:write and pull_requests:write permissions.'
    );
  }
}

async function githubFetch<T>(
  path: string,
  token: string,
  init: RequestInit = {}
): Promise<T> {
  const baseUrl = getValidatedApiBaseUrl();
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'SitePilot-AI-App',
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new AppError(403, 'GITHUB_PERMISSION_DENIED', 'GitHub App lacks permission for this action.');
    }
    if (response.status === 404) {
      throw new AppError(404, 'GITHUB_RESOURCE_NOT_FOUND', 'Requested GitHub resource was not found.');
    }
    if (response.status === 409 || response.status === 422) {
      throw new AppError(409, 'GITHUB_CONFLICT', 'GitHub rejected the requested change due to a conflict or validation rule.');
    }
    throw new AppError(502, 'GITHUB_UPSTREAM_ERROR', `GitHub API returned HTTP ${response.status}.`);
  }

  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// GitHub App User Authorization OAuth (Finding 1)
// Tokens returned by exchangeGitHubOAuthCode are ephemeral in-memory ONLY:
// NEVER persisted, NEVER logged, NEVER sent to the browser.
// ---------------------------------------------------------------------------

export function buildGitHubOAuthAuthorizeUrl(input: {
  state: string;
  redirectUri: string;
}): string {
  const env = getServerEnv();
  if (!env.GITHUB_APP_CLIENT_ID) {
    throw new AppError(
      503,
      'GITHUB_OAUTH_NOT_CONFIGURED',
      'GitHub App OAuth client ID is not configured on this server.'
    );
  }
  const url = new URL(`${getValidatedOAuthBaseUrl()}/login/oauth/authorize`);
  url.searchParams.set('client_id', env.GITHUB_APP_CLIENT_ID);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  return url.toString();
}

export async function exchangeGitHubOAuthCode(input: {
  code: string;
  redirectUri: string;
}): Promise<string> {
  const env = getServerEnv();
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) {
    throw new AppError(
      503,
      'GITHUB_OAUTH_NOT_CONFIGURED',
      'GitHub App OAuth credentials are not configured on this server.'
    );
  }

  const response = await fetch(`${getValidatedOAuthBaseUrl()}/login/oauth/access_token`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'SitePilot-AI-App',
    },
    body: JSON.stringify({
      client_id: env.GITHUB_APP_CLIENT_ID,
      client_secret: env.GITHUB_APP_CLIENT_SECRET,
      code: input.code,
      redirect_uri: input.redirectUri,
    }),
  });

  if (!response.ok) {
    throw new AppError(401, 'GITHUB_OAUTH_EXCHANGE_FAILED', 'Unable to verify GitHub authorization code.');
  }

  const data = (await response.json()) as { access_token?: string; error?: string };
  if (!data.access_token || data.error) {
    throw new AppError(
      401,
      'GITHUB_OAUTH_DENIED',
      'GitHub did not issue a valid user authorization token.'
    );
  }
  return data.access_token;
}

export async function getAuthenticatedGitHubUser(userAccessToken: string): Promise<{
  id: number;
  login: string;
}> {
  const user = await githubFetch<{ id: number; login: string }>('/user', userAccessToken, {
    method: 'GET',
  });
  if (!Number.isInteger(user.id) || user.id <= 0 || !user.login) {
    throw new AppError(502, 'GITHUB_INVALID_USER', 'GitHub returned an invalid user identity.');
  }
  return { id: user.id, login: user.login };
}

export interface GitHubInstallationSummary {
  id: number;
  app_id: number;
  account: { id: number; login: string; type: 'User' | 'Organization' };
  permissions: Record<string, string>;
  suspended_at: string | null;
}

/**
 * Lists ALL installations accessible to the authenticated GitHub user with pagination.
 */
export async function listUserAccessibleInstallations(
  userAccessToken: string
): Promise<GitHubInstallationSummary[]> {
  const all: GitHubInstallationSummary[] = [];
  for (let page = 1; page <= MAX_PAGINATION_PAGES; page += 1) {
    const data = await githubFetch<{
      total_count?: number;
      installations: GitHubInstallationSummary[];
    }>(`/user/installations?per_page=100&page=${page}`, userAccessToken, { method: 'GET' });
    const batch = data.installations ?? [];
    all.push(...batch);
    if (batch.length < 100 || (data.total_count !== undefined && all.length >= data.total_count)) {
      break;
    }
  }
  return all;
}

export async function getUserOrgMembershipRole(
  userAccessToken: string,
  orgLogin: string
): Promise<{ state: string; role: string }> {
  const data = await githubFetch<{ state: string; role: string }>(
    `/user/memberships/orgs/${encodeURIComponent(orgLogin)}`,
    userAccessToken,
    { method: 'GET' }
  );
  return { state: data.state, role: data.role };
}

export async function mintInstallationAccessToken(
  installationId: number
): Promise<{ token: string; expiresAt: string; permissions: Record<string, string> }> {
  const validInstallId = assertValidInstallationId(installationId);
  const appJwt = createGitHubAppJwt();
  const data = await githubFetch<{
    token: string;
    expires_at: string;
    permissions?: Record<string, string>;
  }>(`/app/installations/${validInstallId}/access_tokens`, appJwt, { method: 'POST' });

  return {
    token: data.token,
    expiresAt: data.expires_at,
    permissions: data.permissions ?? {},
  };
}

export async function getInstallationInfo(
  installationId: number
): Promise<GitHubInstallationSummary> {
  const validInstallId = assertValidInstallationId(installationId);
  const appJwt = createGitHubAppJwt();
  const info = await githubFetch<GitHubInstallationSummary>(
    `/app/installations/${validInstallId}`,
    appJwt,
    { method: 'GET' }
  );
  const expectedAppId = Number(getServerEnv().GITHUB_APP_ID);
  if (Number.isInteger(expectedAppId) && expectedAppId > 0 && info.app_id !== expectedAppId) {
    throw new AppError(
      403,
      'GITHUB_APP_MISMATCH',
      'Installation does not belong to this GitHub App.'
    );
  }
  return info;
}

export async function getRepositoryInfo(
  token: string,
  fullName: string
): Promise<{
  id: number;
  full_name: string;
  default_branch: string;
  private: boolean;
}> {
  const safeRepo = validateRepoFullName(fullName);
  const data = await githubFetch<{
    id: number;
    full_name: string;
    default_branch: string;
    private: boolean;
  }>(`/repos/${safeRepo}`, token, { method: 'GET' });
  const safeDefaultBranch = validateBranchName(data.default_branch);
  return {
    id: data.id,
    full_name: validateRepoFullName(data.full_name),
    default_branch: safeDefaultBranch,
    private: Boolean(data.private),
  };
}

/**
 * Paginated listing of all repositories accessible to an installation token.
 */
export async function listInstallationRepositories(token: string): Promise<
  Array<{
    id: number;
    full_name: string;
    default_branch: string;
    private: boolean;
    description: string | null;
    language: string | null;
  }>
> {
  const all: Array<{
    id: number;
    full_name: string;
    default_branch: string;
    private: boolean;
    description: string | null;
    language: string | null;
  }> = [];

  for (let page = 1; page <= MAX_PAGINATION_PAGES; page += 1) {
    const data = await githubFetch<{
      total_count?: number;
      repositories: Array<{
        id: number;
        full_name: string;
        default_branch: string;
        private: boolean;
        description: string | null;
        language: string | null;
      }>;
    }>(`/installation/repositories?per_page=100&page=${page}`, token, { method: 'GET' });
    const batch = data.repositories ?? [];
    all.push(...batch);
    if (batch.length < 100 || (data.total_count !== undefined && all.length >= data.total_count)) {
      break;
    }
  }
  return all;
}

export async function getBranchHeadSha(
  token: string,
  fullName: string,
  branch: string
): Promise<string> {
  const safeRepo = validateRepoFullName(fullName);
  const safeBranch = validateBranchName(branch);
  const encodedBranch = safeBranch
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const data = await githubFetch<{ object: { sha: string } }>(
    `/repos/${safeRepo}/git/ref/heads/${encodedBranch}`,
    token,
    { method: 'GET' }
  );
  return normalizeFullCommitSha(data.object.sha);
}

/**
 * Checks whether a branch already exists (returns commit SHA or null on 404).
 */
export async function getBranchHeadShaOrNull(
  token: string,
  fullName: string,
  branch: string
): Promise<string | null> {
  try {
    return await getBranchHeadSha(token, fullName, branch);
  } catch (err) {
    if (err instanceof AppError && err.statusCode === 404) {
      return null;
    }
    throw err;
  }
}

export async function getRepositoryFileTree(
  token: string,
  fullName: string,
  branch: string,
  maxItems = 500
): Promise<{ commitSha: string; tree: Array<{ path: string; type: string; size?: number }>; truncated: boolean }> {
  const safeRepo = validateRepoFullName(fullName);
  const commitSha = await getBranchHeadSha(token, safeRepo, branch);
  const data = await githubFetch<{
    tree: Array<{ path: string; type: string; size?: number }>;
    truncated?: boolean;
  }>(`/repos/${safeRepo}/git/trees/${commitSha}?recursive=1`, token, { method: 'GET' });

  const blobs = (data.tree ?? []).filter((entry) => entry.type === 'blob');
  return {
    commitSha,
    tree: blobs.slice(0, maxItems),
    truncated: Boolean(data.truncated) || blobs.length > maxItems,
  };
}

export async function getRepositoryFileContent(
  token: string,
  fullName: string,
  filePath: string,
  ref: string
): Promise<{ path: string; sha: string; size: number; content: string }> {
  const safeRepo = validateRepoFullName(fullName);
  const cleanPath = normalizeAndValidateRepoPath(filePath);
  const safeRef = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(ref)
    ? ref.toLowerCase()
    : validateBranchName(ref);

  const encodedPath = cleanPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  const data = await githubFetch<{
    path: string;
    sha: string;
    size: number;
    encoding?: string;
    content?: string;
  }>(`/repos/${safeRepo}/contents/${encodedPath}?ref=${encodeURIComponent(safeRef)}`, token, {
    method: 'GET',
  });

  if (data.size > MAX_INSPECT_FILE_BYTES) {
    throw new AppError(413, 'FILE_TOO_LARGE', 'File exceeds the 256 KiB inspection limit.');
  }
  const content =
    data.encoding === 'base64' && data.content
      ? Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
      : '';

  return { path: normalizeAndValidateRepoPath(data.path), sha: data.sha, size: data.size, content };
}

export async function createFeatureBranch(
  token: string,
  fullName: string,
  featureBranch: string,
  baseCommitSha: string
): Promise<void> {
  const safeRepo = validateRepoFullName(fullName);
  const safeBranch = validateBranchName(featureBranch);
  const safeSha = normalizeFullCommitSha(baseCommitSha);

  await githubFetch(`/repos/${safeRepo}/git/refs`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ref: `refs/heads/${safeBranch}`,
      sha: safeSha,
    }),
  });
}

export async function commitSingleFileToBranch(
  token: string,
  fullName: string,
  input: {
    branch: string;
    path: string;
    content: string;
    message: string;
    currentFileSha: string;
  }
): Promise<{ commitSha: string }> {
  const safeRepo = validateRepoFullName(fullName);
  const safeBranch = validateBranchName(input.branch);
  const cleanPath = normalizeAndValidateRepoPath(input.path);

  const encodedPath = cleanPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');

  const data = await githubFetch<{ commit: { sha: string } }>(
    `/repos/${safeRepo}/contents/${encodedPath}`,
    token,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: input.message,
        content: Buffer.from(input.content, 'utf8').toString('base64'),
        branch: safeBranch,
        sha: input.currentFileSha,
      }),
    }
  );
  return { commitSha: normalizeFullCommitSha(data.commit.sha) };
}

export async function findPullRequestByHeadBranch(
  token: string,
  fullName: string,
  headBranch: string
): Promise<{ number: number; htmlUrl: string; state: string; headSha: string | null } | null> {
  const safeRepo = validateRepoFullName(fullName);
  const safeBranch = validateBranchName(headBranch);
  const owner = safeRepo.split('/')[0]!;

  const prs = await githubFetch<
    Array<{ number: number; html_url: string; state: string; head?: { sha?: string } }>
  >(
    `/repos/${safeRepo}/pulls?head=${encodeURIComponent(`${owner}:${safeBranch}`)}&state=all&per_page=1`,
    token,
    { method: 'GET' }
  );
  const first = prs[0];
  if (!first) return null;
  let headSha: string | null = null;
  if (typeof first.head?.sha === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(first.head.sha)) {
    headSha = first.head.sha.toLowerCase();
  }
  return { number: first.number, htmlUrl: first.html_url, state: first.state, headSha };
}

export async function openPullRequest(
  token: string,
  fullName: string,
  input: {
    title: string;
    body: string;
    headBranch: string;
    baseBranch: string;
  }
): Promise<{ number: number; htmlUrl: string; headSha: string | null }> {
  const safeRepo = validateRepoFullName(fullName);
  const safeHead = validateBranchName(input.headBranch);
  const safeBase = validateBranchName(input.baseBranch);

  const data = await githubFetch<{ number: number; html_url: string; head?: { sha?: string } }>(
    `/repos/${safeRepo}/pulls`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: input.title,
        body: input.body,
        head: safeHead,
        base: safeBase,
      }),
    }
  );
  let headSha: string | null = null;
  if (typeof data.head?.sha === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(data.head.sha)) {
    headSha = data.head.sha.toLowerCase();
  }
  return { number: data.number, htmlUrl: data.html_url, headSha };
}
