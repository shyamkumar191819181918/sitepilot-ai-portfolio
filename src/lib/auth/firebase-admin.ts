import { initializeApp, getApps, cert, applicationDefault, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

let adminApp: App | null = null;

function getOrInitAdminApp(): App {
  if (adminApp) return adminApp;
  const existing = getApps();
  if (existing.length > 0 && existing[0]) {
    adminApp = existing[0];
    return adminApp;
  }

  const env = getServerEnv();

  if (env.FIREBASE_AUTH_EMULATOR_HOST) {
    adminApp = initializeApp({
      projectId: env.FIREBASE_PROJECT_ID ?? 'demo-sitepilot-local',
    });
    return adminApp;
  }

  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      adminApp = initializeApp({
        credential: cert({
          projectId: parsed.project_id ?? env.FIREBASE_PROJECT_ID,
          clientEmail: parsed.client_email,
          privateKey: parsed.private_key?.replace(/\\n/g, '\n'),
        }),
        projectId: parsed.project_id ?? env.FIREBASE_PROJECT_ID,
      });
      return adminApp;
    } catch {
      throw new AppError(
        500,
        'AUTH_CONFIG_ERROR',
        'Firebase Admin service account configuration is invalid.'
      );
    }
  }

  if (!env.FIREBASE_PROJECT_ID) {
    throw new AppError(
      503,
      'AUTH_UNAVAILABLE',
      'Firebase authentication is not configured on this server.'
    );
  }

  adminApp = initializeApp({
    credential: applicationDefault(),
    projectId: env.FIREBASE_PROJECT_ID,
  });
  return adminApp;
}

export interface VerifiedIdentity {
  uid: string;
  email: string | null;
  name: string | null;
  authTime: number;
  exp: number;
}

function mapDecodedToken(decoded: DecodedIdToken): VerifiedIdentity {
  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : null,
    name: typeof decoded.name === 'string' ? decoded.name : null,
    authTime: decoded.auth_time,
    exp: decoded.exp,
  };
}

export async function verifyFirebaseIdToken(
  idToken: string,
  checkRevoked = true
): Promise<VerifiedIdentity> {
  try {
    const auth = getAuth(getOrInitAdminApp());
    const decoded = await auth.verifyIdToken(idToken, checkRevoked);
    return mapDecodedToken(decoded);
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn('firebase_id_token_rejected', {
      code: (err as { code?: string })?.code ?? 'unknown',
    });
    throw new AppError(401, 'INVALID_ID_TOKEN', 'Authentication token is invalid or expired.');
  }
}

export async function createFirebaseSessionCookie(
  idToken: string,
  expiresInMs: number
): Promise<string> {
  try {
    const auth = getAuth(getOrInitAdminApp());
    return await auth.createSessionCookie(idToken, { expiresIn: expiresInMs });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'SESSION_CREATE_FAILED', 'Unable to establish authenticated session.');
  }
}

export async function verifyFirebaseSessionCookie(
  sessionCookie: string,
  checkRevoked = true
): Promise<VerifiedIdentity> {
  try {
    const auth = getAuth(getOrInitAdminApp());
    const decoded = await auth.verifySessionCookie(sessionCookie, checkRevoked);
    return mapDecodedToken(decoded);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'INVALID_SESSION', 'Session is invalid, expired, or revoked.');
  }
}

export async function revokeFirebaseRefreshTokens(uid: string): Promise<void> {
  try {
    const auth = getAuth(getOrInitAdminApp());
    await auth.revokeRefreshTokens(uid);
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn('firebase_revoke_failed', {
      code: (err as { code?: string })?.code ?? 'unknown',
    });
  }
}
