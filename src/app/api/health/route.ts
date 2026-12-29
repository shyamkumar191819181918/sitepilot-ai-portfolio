import { checkDatabaseHealth } from '@/lib/db/pool';
import { getIntegrationAvailability } from '@/lib/config/env';
import { jsonOk } from '@/lib/security/http';

export const dynamic = 'force-dynamic';

export async function GET() {
  const integrations = getIntegrationAvailability();
  const dbHealth = integrations.databaseConfigured
    ? await checkDatabaseHealth()
    : { ok: false };

  return jsonOk(
    {
      status: 'ok',
      service: 'sitepilot-ai',
      timestamp: new Date().toISOString(),
      database: dbHealth.ok ? 'connected' : integrations.databaseConfigured ? 'unreachable' : 'unconfigured',
      ...(dbHealth.latencyMs !== undefined ? { dbLatencyMs: dbHealth.latencyMs } : {}),
      integrations: {
        firebaseAuth: integrations.firebaseAdminConfigured,
        pagespeed: integrations.pagespeedConfigured,
        gemini: integrations.geminiConfigured,
        githubApp: integrations.githubAppConfigured,
      },
    },
    200
  );
}
