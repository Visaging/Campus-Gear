// apps/app/lib/auth.tsx — auth context backed by AsyncStorage (token + cached profile).
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import * as apiClient from "./api";

const TOKEN_KEY = "campusgear_token";
const USER_KEY = "campusgear_user";

type AuthContextValue = {
  token: string | null;
  user: apiClient.User | null;
  ready: boolean;
  portalConnect: (portal_user_id: string, password: string, stay_logged_in: boolean) => Promise<void>;
  portalDisconnect: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<apiClient.User | null>(null);
  const [ready, setReady] = useState(false);

  // Restore a saved session on startup.
  useEffect(() => {
    (async () => {
      try {
        const [storedToken, storedUser] = await Promise.all([
          AsyncStorage.getItem(TOKEN_KEY),
          AsyncStorage.getItem(USER_KEY),
        ]);
        if (storedToken) {
          setToken(storedToken);
          if (storedUser) setUser(JSON.parse(storedUser));
        }
      } catch {
        // Corrupt storage — start signed out.
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const persist = async (t: string, u: apiClient.User) => {
    setToken(t);
    setUser(u);
    await AsyncStorage.multiSet([
      [TOKEN_KEY, t],
      [USER_KEY, JSON.stringify(u)],
    ]);
  };

  const portalConnect = async (portal_user_id: string, password: string, stay_logged_in: boolean) => {
    const res = await apiClient.portalConnect({ portal_user_id: portal_user_id.trim(), password, stay_logged_in });
    await persist(res.access_token, res.user);
  };

  const portalDisconnect = async () => {
    // Best-effort server disconnect so the CUIMS link is cleared server-side too.
    if (token) {
      try {
        await apiClient.portalDisconnect(token);
      } catch {
        // Server unreachable or token already invalid — still clear the local session.
      }
    }
    setToken(null);
    setUser(null);
    await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
  };

  const value = useMemo(
    () => ({ token, user, ready, portalConnect, portalDisconnect }),
    [token, user, ready]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
