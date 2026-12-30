'use client';

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, type Auth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

const emulatorHost = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST;

function isLoopbackEmulatorHost(host: string | undefined): host is string {
  if (!host) return false;
  return /^(127\.0\.0\.1|localhost)(:\d{2,5})?$/.test(host.trim());
}

export function isFirebaseClientConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.authDomain &&
      firebaseConfig.projectId &&
      firebaseConfig.appId &&
      !firebaseConfig.apiKey.startsWith('your-') &&
      firebaseConfig.apiKey !== 'placeholder'
  );
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let emulatorConnected = false;

export function getFirebaseClientAuth(): Auth {
  if (!isFirebaseClientConfigured()) {
    throw new Error(
      'Firebase client authentication is not configured. Set NEXT_PUBLIC_FIREBASE_* environment variables.'
    );
  }
  if (!cachedApp) {
    const existing = getApps();
    cachedApp = existing.length > 0 && existing[0] ? existing[0] : initializeApp(firebaseConfig);
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(cachedApp);
    if (!emulatorConnected && isLoopbackEmulatorHost(emulatorHost)) {
      connectAuthEmulator(cachedAuth, `http://${emulatorHost.trim()}`, {
        disableWarnings: true,
      });
      emulatorConnected = true;
    }
  }
  return cachedAuth;
}
