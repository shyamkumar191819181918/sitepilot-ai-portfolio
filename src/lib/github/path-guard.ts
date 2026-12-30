import { AppError } from '@/lib/utils/errors';

const MAX_REPO_PATH_LENGTH = 500;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_REGEX = /^[A-Za-z]:/;
const REPO_FULL_NAME_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}$/;
const FULL_COMMIT_SHA_REGEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const SAFE_BRANCH_CHAR_REGEX = /^[A-Za-z0-9._/-]+$/;

/**
 * Strict POSIX repository-path validator for GitHub repository paths.
 * Does NOT use OS path resolution (`path.resolve` / `path.normalize`).
 *
 * Allows harmless filenames containing consecutive dots inside a segment (e.g. `foo..bar.ts`),
 * while rejecting `.` and `..` segments, absolute paths, backslashes, control/null chars,
 * Windows drive prefixes, percent-encoded traversal/separator sequences, and `.git` paths.
 */
export function normalizeAndValidateRepoPath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Repository file path must be a string.');
  }

  if (rawPath.length === 0 || rawPath.length > MAX_REPO_PATH_LENGTH) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Repository file path length is invalid.');
  }

  if (rawPath !== rawPath.trim()) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Repository file path must not have leading or trailing whitespace.');
  }

  if (CONTROL_CHAR_REGEX.test(rawPath)) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Repository file path contains invalid control characters.');
  }

  if (rawPath.includes('\\')) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Backslashes are not allowed in repository file paths.');
  }

  if (rawPath.startsWith('/')) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Absolute paths are not allowed.');
  }

  if (rawPath.endsWith('/')) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Directory-ending paths are not allowed.');
  }

  if (WINDOWS_DRIVE_REGEX.test(rawPath)) {
    throw new AppError(400, 'INVALID_FILE_PATH', 'Windows drive prefixes are not allowed.');
  }

  // Reject malformed or traversal/separator-producing percent-encoded sequences
  if (rawPath.includes('%')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      throw new AppError(400, 'INVALID_FILE_PATH', 'Malformed percent-encoding in repository file path.');
    }
    if (decoded !== rawPath) {
      throw new AppError(
        400,
        'INVALID_FILE_PATH',
        'Percent-encoded characters are not allowed in repository file paths.'
      );
    }
  }

  const segments = rawPath.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i] ?? '';
    if (seg.length === 0) {
      throw new AppError(400, 'INVALID_FILE_PATH', 'Empty path segments are not allowed.');
    }
    if (seg === '.' || seg === '..') {
      throw new AppError(400, 'INVALID_FILE_PATH', 'Relative traversal segments (. or ..) are not allowed.');
    }
    if (seg.toLowerCase() === '.git') {
      throw new AppError(400, 'INVALID_FILE_PATH', 'Access to .git metadata paths is forbidden.');
    }
  }

  return segments.join('/');
}

/**
 * Validates and deduplicates an array of repository target paths.
 * Rejects duplicates and empty arrays when `requireNonEmpty` is true.
 */
export function validateTargetFileList(
  rawPaths: readonly string[],
  options: { requireNonEmpty?: boolean; maxFiles?: number } = {}
): string[] {
  const requireNonEmpty = options.requireNonEmpty ?? true;
  const maxFiles = options.maxFiles ?? 20;

  if (!Array.isArray(rawPaths)) {
    throw new AppError(400, 'INVALID_TARGET_FILES', 'targetFiles must be an array of paths.');
  }
  if (requireNonEmpty && rawPaths.length === 0) {
    throw new AppError(
      400,
      'EMPTY_TARGET_FILES',
      'At least one explicitly approved target file path is required.'
    );
  }
  if (rawPaths.length > maxFiles) {
    throw new AppError(
      400,
      'TOO_MANY_TARGET_FILES',
      `No more than ${maxFiles} target files may be specified.`
    );
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const p of rawPaths) {
    const clean = normalizeAndValidateRepoPath(p);
    if (seen.has(clean)) {
      throw new AppError(
        400,
        'DUPLICATE_TARGET_FILE',
        `Duplicate target file path "${clean}" is not allowed.`
      );
    }
    seen.add(clean);
    normalized.push(clean);
  }

  return normalized;
}

/**
 * Strictly validates a GitHub repository full_name (`owner/repo`).
 */
export function validateRepoFullName(fullName: string): string {
  if (typeof fullName !== 'string' || !REPO_FULL_NAME_REGEX.test(fullName)) {
    throw new AppError(400, 'INVALID_REPOSITORY_NAME', 'Invalid GitHub repository full name.');
  }
  const [owner, repo] = fullName.split('/') as [string, string];
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..' || repo.endsWith('.git')) {
    throw new AppError(400, 'INVALID_REPOSITORY_NAME', 'Invalid GitHub repository full name.');
  }
  return fullName;
}

/**
 * Strictly validates a Git branch name according to Git ref-format safety rules.
 */
export function validateBranchName(branch: string): string {
  if (typeof branch !== 'string' || branch.length === 0 || branch.length > 255) {
    throw new AppError(400, 'INVALID_BRANCH_NAME', 'Invalid Git branch name.');
  }
  if (
    CONTROL_CHAR_REGEX.test(branch) ||
    !SAFE_BRANCH_CHAR_REGEX.test(branch) ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.startsWith('-') ||
    branch.startsWith('.') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock') ||
    branch.includes('//') ||
    branch.includes('..') ||
    branch.includes('@{')
  ) {
    throw new AppError(400, 'INVALID_BRANCH_NAME', 'Branch name contains unsafe characters or ref syntax.');
  }
  return branch;
}

/**
 * Validates and normalizes a full Git commit SHA (40 hex chars for SHA-1 or 64 for SHA-256).
 */
export function normalizeFullCommitSha(sha: string | null | undefined): string {
  if (typeof sha !== 'string' || !FULL_COMMIT_SHA_REGEX.test(sha.trim())) {
    throw new AppError(
      409,
      'BASE_COMMIT_REQUIRED',
      'A full 40- or 64-character hexadecimal base commit SHA is required.'
    );
  }
  return sha.trim().toLowerCase();
}
