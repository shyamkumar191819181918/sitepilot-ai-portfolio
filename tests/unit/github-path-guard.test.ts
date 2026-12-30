import { describe, expect, it } from 'vitest';
import {
  normalizeAndValidateRepoPath,
  normalizeFullCommitSha,
  validateBranchName,
  validateRepoFullName,
  validateTargetFileList,
} from '@/lib/github/path-guard';
import { parseAndAuthorizeUnifiedDiff } from '@/lib/github/executor';

const VALID_SHA1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const VALID_SHA256 = 'a'.repeat(64);

function makeModDiff(oldPath: string, newPath: string): string {
  return [
    `--- a/${oldPath}`,
    `+++ b/${newPath}`,
    '@@ -1,1 +1,1 @@',
    '-old line',
    '+new line',
    '',
  ].join('\n');
}

describe('GitHub Path Guard & Patch Authorization (Finding 3 & A2/A6)', () => {
  it('accepts valid POSIX paths including filenames containing consecutive dots', () => {
    expect(normalizeAndValidateRepoPath('src/app/page.tsx')).toBe('src/app/page.tsx');
    expect(normalizeAndValidateRepoPath('src/utils/foo..bar.ts')).toBe('src/utils/foo..bar.ts');
    expect(normalizeAndValidateRepoPath('README.md')).toBe('README.md');
  });

  it.each([
    ['', 'empty'],
    ['/etc/passwd', 'absolute'],
    ['src/../secrets.env', 'dot-dot traversal'],
    ['../outside.ts', 'leading traversal'],
    ['./index.ts', 'dot segment'],
    ['src/', 'trailing slash'],
    ['src//app.ts', 'empty segment'],
    ['src\\app.ts', 'backslash'],
    ['src/file\x00.ts', 'null byte'],
    ['src/file\n.ts', 'control char'],
    ['C:/Windows/win.ini', 'windows drive prefix'],
    ['src/%2e%2e/secret.ts', 'percent-encoded traversal'],
    ['src/%ZZ.ts', 'malformed percent encoding'],
    ['.git/config', '.git metadata'],
    ['.git', '.git root'],
    ['src/sub/.git/config', 'nested .git metadata'],
    [' src/a.ts', 'leading whitespace'],
  ])('rejects unsafe path %j (%s)', (badPath) => {
    expect(() => normalizeAndValidateRepoPath(badPath)).toThrow();
  });

  it('rejects empty and duplicate target file lists', () => {
    expect(() => validateTargetFileList([], { requireNonEmpty: true })).toThrow(/at least one/i);
    expect(() => validateTargetFileList(['src/a.ts', 'src/a.ts'])).toThrow(/duplicate/i);
    expect(validateTargetFileList(['src/a.ts', 'src/foo..bar.ts'])).toEqual([
      'src/a.ts',
      'src/foo..bar.ts',
    ]);
  });

  it('validates repository full names and branch names', () => {
    expect(validateRepoFullName('owner/my-repo_1.0')).toBe('owner/my-repo_1.0');
    expect(() => validateRepoFullName('../evil')).toThrow();
    expect(() => validateRepoFullName('owner/repo.git')).toThrow();
    expect(() => validateRepoFullName('owner/repo/extra')).toThrow();

    expect(validateBranchName('sitepilot/fix-12345678-abcdef01')).toBe(
      'sitepilot/fix-12345678-abcdef01'
    );
    expect(() => validateBranchName('main..other')).toThrow();
    expect(() => validateBranchName('-bad')).toThrow();
    expect(() => validateBranchName('refs/heads/main.lock')).toThrow();
    expect(() => validateBranchName('bad@{0}')).toThrow();
  });

  it('requires normalized full 40- or 64-character hex commit SHAs', () => {
    expect(normalizeFullCommitSha(VALID_SHA1.toUpperCase())).toBe(VALID_SHA1);
    expect(normalizeFullCommitSha(VALID_SHA256)).toBe(VALID_SHA256);
    expect(() => normalizeFullCommitSha('abc1234')).toThrow();
    expect(() => normalizeFullCommitSha(null)).toThrow();
    expect(() => normalizeFullCommitSha('g'.repeat(40))).toThrow();
  });

  describe('parseAndAuthorizeUnifiedDiff', () => {
    it('allows single-file and multi-file modifications within the approved allowlist', () => {
      const single = makeModDiff('src/a.ts', 'src/a.ts');
      const parsedSingle = parseAndAuthorizeUnifiedDiff(single, ['src/a.ts']);
      expect(parsedSingle).toHaveLength(1);
      expect(parsedSingle[0]?.targetPath).toBe('src/a.ts');

      const multi = makeModDiff('src/a.ts', 'src/a.ts') + makeModDiff('src/foo..bar.ts', 'src/foo..bar.ts');
      const parsedMulti = parseAndAuthorizeUnifiedDiff(multi, ['src/a.ts', 'src/foo..bar.ts']);
      expect(parsedMulti.map((p) => p.targetPath)).toEqual(['src/a.ts', 'src/foo..bar.ts']);
    });

    it('rejects empty allowlist even when diff looks valid', () => {
      expect(() => parseAndAuthorizeUnifiedDiff(makeModDiff('src/a.ts', 'src/a.ts'), [])).toThrow(
        /at least one/i
      );
    });

    it('rejects diff headers missing or swapping a/ and b/ prefixes', () => {
      const swapped = ['--- b/src/a.ts', '+++ a/src/a.ts', '@@ -1,1 +1,1 @@', '-old', '+new', ''].join('\n');
      expect(() => parseAndAuthorizeUnifiedDiff(swapped, ['src/a.ts'])).toThrow(/must start with/i);

      const unprefixed = ['--- src/a.ts', '+++ src/a.ts', '@@ -1,1 +1,1 @@', '-old', '+new', ''].join('\n');
      expect(() => parseAndAuthorizeUnifiedDiff(unprefixed, ['src/a.ts'])).toThrow(/must start with/i);
    });

    it('rejects unapproved target path', () => {
      expect(() =>
        parseAndAuthorizeUnifiedDiff(makeModDiff('src/secret.ts', 'src/secret.ts'), ['src/a.ts'])
      ).toThrow(/not in the approved target file list/i);
    });

    it('rejects duplicate patches targeting the same file', () => {
      const dup = makeModDiff('src/a.ts', 'src/a.ts') + makeModDiff('src/a.ts', 'src/a.ts');
      expect(() => parseAndAuthorizeUnifiedDiff(dup, ['src/a.ts'])).toThrow(/duplicate/i);
    });

    it('rejects renames where old and new paths differ', () => {
      expect(() =>
        parseAndAuthorizeUnifiedDiff(makeModDiff('src/a.ts', 'src/b.ts'), ['src/a.ts', 'src/b.ts'])
      ).toThrow(/renames are not supported/i);
    });

    it('rejects file additions and deletions (/dev/null)', () => {
      const addDiff = ['--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1,1 @@', '+hi', ''].join('\n');
      expect(() => parseAndAuthorizeUnifiedDiff(addDiff, ['src/new.ts'])).toThrow(
        /additions and deletions/i
      );

      const delDiff = ['--- a/src/old.ts', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-bye', ''].join('\n');
      expect(() => parseAndAuthorizeUnifiedDiff(delDiff, ['src/old.ts'])).toThrow(
        /additions and deletions/i
      );
    });
  });
});
