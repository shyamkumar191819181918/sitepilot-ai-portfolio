export interface SecretFinding {
  rule: string;
  matchPreview: string;
  line: number;
}

const SECRET_KEY_ALT =
  '(?:password|passwd|client_secret|api_secret|private_key|api_key|access_token|auth_token|webhook_secret)';

const SECRET_PATTERNS: Array<{ rule: string; regex: RegExp }> = [
  { rule: 'private_key_block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { rule: 'github_pat', regex: /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/ },
  { rule: 'github_fine_grained_pat', regex: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { rule: 'google_api_key', regex: /\bAIza[0-9A-Za-z\-_]{35,}/ },
  { rule: 'aws_access_key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { rule: 'slack_token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { rule: 'stripe_live_key', regex: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/ },
  { rule: 'jwt_like_secret', regex: /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/ },
  {
    // Matches single- or double-quoted secret assignments including API_KEY, ACCESS_TOKEN,
    // AUTH_TOKEN, WEBHOOK_SECRET, PASSWORD, etc. Excludes placeholders & template interpolation.
    rule: 'generic_hardcoded_secret',
    regex: new RegExp(
      `\\b[A-Z0-9_]*${SECRET_KEY_ALT}\\s*[:=]\\s*(['"])(?!\\$|\\{\\{|your[-_]|placeholder|changeme|example|replace[-_]with|dummy|test[-_]?only)(?!.*\\bprocess\\.env\\b)[^'"]{12,}\\1`,
      'i'
    ),
  },
  {
    // .env-style unquoted secret assignment (e.g. API_SECRET=abc123... or DB_PASSWORD=supersecretvalue)
    // Requires UPPER_SNAKE key suffix, = operator, no spaces/interpolation/process.env/placeholder words.
    rule: 'env_unquoted_secret',
    regex: new RegExp(
      `^(?:\\+\\s*)?(?:export\\s+)?[A-Z0-9_]*${SECRET_KEY_ALT}\\s*=\\s*(?!['"]|\\$|\\{\\{|process\\.env\\b|your[-_]|placeholder|changeme|example|replace[-_]with|dummy|test[-_]?only)[A-Za-z0-9+/=._\\-:@!#%^&*~]{12,}\\s*$`,
      'i'
    ),
  },
];

function redactMatch(value: string): string {
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}***${value.slice(-2)}`;
}

/**
 * Scans proposed code or unified diffs for potential secrets before storing or writing to GitHub.
 */
export function scanTextForSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    // Skip deleted lines in unified diffs so removing a secret is allowed
    if (line.startsWith('-') && !line.startsWith('---')) continue;

    for (const pattern of SECRET_PATTERNS) {
      const match = pattern.regex.exec(line);
      if (match) {
        findings.push({
          rule: pattern.rule,
          matchPreview: redactMatch(match[0]),
          line: i + 1,
        });
      }
    }
  }

  return findings;
}

/**
 * Redacts likely secrets from untrusted text before sending to Gemini AI.
 */
export function redactSecretsForAiPrompt(text: string): string {
  let sanitized = text;
  for (const pattern of SECRET_PATTERNS) {
    const flags = pattern.regex.flags.includes('g')
      ? pattern.regex.flags
      : `${pattern.regex.flags}g`;
    const multilineFlags = flags.includes('m') ? flags : `${flags}m`;
    const globalRegex = new RegExp(pattern.regex.source, multilineFlags);
    sanitized = sanitized.replace(globalRegex, '[REDACTED_SECRET]');
  }
  return sanitized;
}
