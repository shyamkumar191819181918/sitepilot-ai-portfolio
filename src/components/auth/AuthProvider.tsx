'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
} from 'firebase/auth';
import type { Profile, UsageSummary } from '@/types/domain';
import { apiFetch, ApiClientError } from '@/lib/client/api';
import {
  getFirebaseClientAuth,
  isFirebaseClientConfigured,
} from '@/lib/auth/firebase-client';

interface IntegrationsStatus {
  databaseConfigured: boolean;
  firebaseAdminConfigured: boolean;
  geminiConfigured: boolean;
  pagespeedConfigured: boolean;
  githubAppConfigured: boolean;
}

interface AuthContextValue {
  loading: boolean;
  profile: Profile | null;
  usage: UsageSummary | null;
  integrations: IntegrationsStatus | null;
  firebaseConfigured: boolean;
  refreshSession: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationsStatus | null>(null);
  const firebaseConfigured = isFirebaseClientConfigured();

  const refreshSession = useCallback(async () => {
    try {
      const data = await apiFetch<{
        authenticated: boolean;
        profile: Profile | null;
        usage: UsageSummary | null;
        integrations: IntegrationsStatus;
      }>('/api/auth/session');
      setProfile(data.profile);
      setUsage(data.usage);
      setIntegrations(data.integrations);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setProfile(null);
        setUsage(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch<{
      authenticated: boolean;
      profile: Profile | null;
      usage: UsageSummary | null;
      integrations: IntegrationsStatus;
    }>('/api/auth/session')
      .then((data) => {
        if (!active) return;
        setProfile(data.profile);
        setUsage(data.usage);
        setIntegrations(data.integrations);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
          setProfile(null);
          setUsage(null);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const auth = getFirebaseClientAuth();
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const idToken = await cred.user.getIdToken(true);
    await apiFetch('/api/auth/session', {
      method: 'POST',
      json: { idToken, displayName: cred.user.displayName ?? undefined },
    });
    await refreshSession();
  }, [refreshSession]);

  const signUp = useCallback(async (name: string, email: string, password: string) => {
    const auth = getFirebaseClientAuth();
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(cred.user, { displayName: name.trim() });
    const idToken = await cred.user.getIdToken(true);
    await apiFetch('/api/auth/session', {
      method: 'POST',
      json: { idToken, displayName: name.trim() },
    });
    await refreshSession();
  }, [refreshSession]);

  const signOut = useCallback(async () => {
    try {
      await apiFetch('/api/auth/session', { method: 'DELETE' });
    } catch {
      // ignore
    }
    if (firebaseConfigured) {
      try {
        await firebaseSignOut(getFirebaseClientAuth());
      } catch {
        // ignore
      }
    }
    setProfile(null);
    setUsage(null);
  }, [firebaseConfigured]);

  return (
    <AuthContext.Provider
      value={{
        loading,
        profile,
        usage,
        integrations,
        firebaseConfigured,
        refreshSession,
        signIn,
        signUp,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
