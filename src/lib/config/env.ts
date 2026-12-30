import { z } from 'zod';

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  FIREBASE_AUTH_EMULATOR_HOST: z.string().optional(),

  SESSION_COOKIE_NAME: z.string().min(3).max(64).default('sitepilot_session'),
  SESSION_COOKIE_MAX_AGE_SECONDS: z.coerce.number().int().min(300).max(1209600).default(432000),
  CSRF_SECRET: z.string().optional(),

  DATABASE_URL: z.string().optional(),
  DATABASE_WEBHOOK_URL: z.string().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DATABASE_SSL: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  USE_CLOUD_SQL_CONNECTOR: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  CLOUD_SQL_INSTANCE_CONNECTION_NAME: z.string().optional(),
  CLOUD_SQL_DB_NAME: z.string().optional(),
  CLOUD_SQL_DB_USER: z.string().optional(),
  CLOUD_SQL_DB_PASSWORD: z.string().optional(),
  CLOUD_SQL_WEBHOOK_DB_USER: z.string().optional(),
  CLOUD_SQL_WEBHOOK_DB_PASSWORD: z.string().optional(),
  CLOUD_SQL_IP_TYPE: z.enum(['PUBLIC', 'PRIVATE']).default('PUBLIC'),

  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default('gemini-helium'),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  GEMINI_MAX_INPUT_CHARS: z.coerce.number().int().min(1000).max(100000).default(24000),
  GEMINI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),

  PAGESPEED_API_KEY: z.string().optional(),
  PAGESPEED_TIMEOUT_MS: z.coerce.number().int().min(2000).max(120000).default(45000),
  PAGESPEED_MAX_RESPONSE_BYTES: z.coerce
    .number()
    .int()
    .min(65536)
    .max(52428800)
    .default(10485760),

  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_APP_CLIENT_ID: z.string().optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  GITHUB_API_BASE_URL: z.string().url().default('https://api.github.com'),
  GITHUB_OAUTH_BASE_URL: z.string().url().default('https://github.com'),

  DAILY_SCAN_QUOTA: z.coerce.number().int().min(1).max(1000).default(3),
  DAILY_AI_QUOTA: z.coerce.number().int().min(1).max(5000).default(20),
  SCAN_BURST_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
  SCAN_BURST_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),

  ENABLE_GITHUB_INTEGRATION: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  ENABLE_AI_FEATURES: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
})
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (!env.GITHUB_API_BASE_URL.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['GITHUB_API_BASE_URL'],
          message: 'GITHUB_API_BASE_URL must use https:// in production.',
        });
      }
      if (!env.GITHUB_OAUTH_BASE_URL.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['GITHUB_OAUTH_BASE_URL'],
          message: 'GITHUB_OAUTH_BASE_URL must use https:// in production.',
        });
      }
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (typeof window !== 'undefined') {
    throw new Error('getServerEnv() must only be called on the server.');
  }
  if (!cachedEnv) {
    cachedEnv = serverEnvSchema.parse(process.env);
  }
  return cachedEnv;
}

export function resetServerEnvCacheForTests(): void {
  cachedEnv = null;
}

export function getIntegrationAvailability() {
  const env = getServerEnv();
  return {
    databaseConfigured: Boolean(
      env.DATABASE_URL || (env.USE_CLOUD_SQL_CONNECTOR && env.CLOUD_SQL_INSTANCE_CONNECTION_NAME)
    ),
    firebaseAdminConfigured: Boolean(
      env.FIREBASE_PROJECT_ID ||
        env.FIREBASE_SERVICE_ACCOUNT_JSON ||
        env.FIREBASE_AUTH_EMULATOR_HOST
    ),
    geminiConfigured: Boolean(env.GEMINI_API_KEY) && env.ENABLE_AI_FEATURES,
    pagespeedConfigured: Boolean(env.PAGESPEED_API_KEY),
    githubAppConfigured:
      Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY) &&
      env.ENABLE_GITHUB_INTEGRATION,
  };
}
