import crypto from 'node:crypto';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';

const MAX_INSPECT_FILE_BYTES = 256 * 1024; // 256 KiB

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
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
  rawBody: string,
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

async function githubFetch<T>(
  path: string,
  token: string,
  init: RequestInit = {}
): Promise<T> {
  const baseUrl = getServerEnv().GITHUB_API_BASE_URL.replace(/\/$/, '');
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

export async function mintInstallationAccessToken(
  installationId: number
): Promise<{ token: string; expiresAt: string; permissions: Record<string, string> }> {
  const appJwt = createGitHubAppJwt();
  const data = await githubFetch<{
    token: string;
    expires_at: string;
    permissions?: Record<string, string>;
  }>(`/app/installations/${installationId}/access_tokens`, appJwt, { method: 'POST' });

  return {
    token: data.token,
    expiresAt: data.expires_at,
    permissions: data.permissions ?? {},
  };
}

export async function getInstallationInfo(installationId: number): Promise<{
  id: number;
  account: { login: string; type: 'User' | 'Organization' };
  permissions: Record<string, string>;
}> {
  const appJwt = createGitHubAppJwt();
  return githubFetch(`/app/installations/${installationId}`, appJwt, { method: 'GET' });
}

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
  const data = await githubFetch<{
    repositories: Array<{
      id: number;
      full_name: string;
      default_branch: string;
      private: boolean;
      description: string | null;
      language: string | null;
    }>;
  }>('/installation/repositories?per_page=100', token, { method: 'GET' });
  return data.repositories ?? [];
}

export async function getBranchHeadSha(
  token: string,
  fullName: string,
  branch: string
): Promise<string> {
  const data = await githubFetch<{ object: { sha: string } }>(
    `/repos/${fullName}/git/ref/heads/${encodeURIComponent(branch)}`,
    token,
    { method: 'GET' }
  );
  return data.object.sha;
}

export async function getRepositoryFileTree(
  token: string,
  fullName: string,
  branch: string,
  maxItems = 500
): Promise<{ commitSha: string; tree: Array<{ path: string; type: string; size?: number }>; truncated: boolean }> {
  const commitSha = await getBranchHeadSha(token, fullName, branch);
  const data = await githubFetch<{
    tree: Array<{ path: string; type: string; size?: number }>;
    truncated?: boolean;
  }>(`/repos/${fullName}/git/trees/${commitSha}?recursive=1`, token, { method: 'GET' });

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
  const cleanPath = filePath.replace(/^\/+/, '');
  if (!cleanPath || cleanPath.includes('..') || cleanPath.includes('\\')) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Invalid repository file path.');
  }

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
  }>(`/repos/${fullName}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, token, {
    method: 'GET',
  });

  if (data.size > MAX_INSPECT_FILE_BYTES) {
    throw new AppError(413, 'FILE_TOO_LARGE', 'File exceeds the 256 KiB inspection limit.');
  }
  const content =
    data.encoding === 'base64' && data.content
      ? Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
      : '';

  return { path: data.path, sha: data.sha, size: data.size, content };
}

export async function createFeatureBranch(
  token: string,
  fullName: string,
  featureBranch: string,
  baseCommitSha: string
): Promise<void> {
  await githubFetch(`/repos/${fullName}/git/refs`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ref: `refs/heads/${featureBranch}`,
      sha: baseCommitSha,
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
    currentFileSha?: string;
  }
): Promise<{ commitSha: string }> {
  const encodedPath = input.path
    .replace(/^\/+/, '')
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');

  const data = await githubFetch<{ commit: { sha: string } }>(
    `/repos/${fullName}/contents/${encodedPath}`,
    token,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: input.message,
        content: Buffer.from(input.content, 'utf8').toString('base64'),
        branch: input.branch,
        ...(input.currentFileSha ? { sha: input.currentFileSha } : {}),
      }),
    }
  );
  return { commitSha: data.commit.sha };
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
): Promise<{ number: number; htmlUrl: string }> {
  const data = await githubFetch<{ number: number; html_url: string }>(
    `/repos/${fullName}/pulls`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: input.title,
        body: input.body,
        head: input.headBranch,
        base: input.baseBranch,
      }),
    }
  );
  return { number: data.number, htmlUrl: data.html_url };
}
