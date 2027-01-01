// apps/app/lib/auth.tsx — auth context backed by AsyncStorage (token + cached profile).
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import * as apiClient from "./api";

const TOKEN_KEY = "campusgear_token";
const USER_KEY = "campusgear_user";

// Link state is session-only. Neither a stored app token nor a snapshot proves retention.
type PortalLink = { portalUserId: string; mode: "saved" | "temporary" | "unavailable" };
type Session = { token: string; user: apiClient.User; portalLink: PortalLink | null };

type AuthContextValue = {
  token: string | null;
  user: apiClient.User | null;
  ready: boolean;
  portalLink: PortalLink | null;
  setPortalLink: (link: PortalLink | null) => void;
  portalConnect: (portalUserId: string, password: string, stayLoggedIn: boolean, consent: boolean) => Promise<void>;
  portalDisconnect: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function profile(user: apiClient.User): apiClient.User {
  const { id, portal_user_id } = user;
  if (typeof id !== "string" || !id.trim() || id.includes("@") || typeof portal_user_id !== "string" || !portal_user_id.trim()) {
    throw new Error("Invalid account profile.");
  }
  return { id, portal_user_id };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const token = session?.token ?? null;
  const user = session?.user ?? null;
  const portalLink = session?.portalLink ?? null;

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [storedToken, storedUser] = await Promise.all([
          AsyncStorage.getItem(TOKEN_KEY),
          AsyncStorage.getItem(USER_KEY),
        ]);
        if (active && storedToken?.trim() && storedUser) {
          setSession({ token: storedToken, user: profile(JSON.parse(storedUser)), portalLink: null });
        }
      } catch {
        // Never restore a bearer independently of its owner.
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => { active = false; };
  }, []);

  const portalConnect = async (portalUserId: string, password: string, stayLoggedIn: boolean, consent: boolean) => {
    const result = await apiClient.portalConnect({
      portal_user_id: portalUserId.trim(), password, stay_logged_in: stayLoggedIn, consent,
    });
    const owner = profile(result.user);
    if (stayLoggedIn) {
      await AsyncStorage.multiSet([
        [TOKEN_KEY, result.access_token],
        [USER_KEY, JSON.stringify(owner)],
      ]);
    } else {
      await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
    }
    setSession({
      token: result.access_token,
      user: owner,
      portalLink: { portalUserId: owner.portal_user_id, mode: stayLoggedIn ? "saved" : "temporary" },
    });
  };

  const setPortalLink = (link: PortalLink | null) => {
    setSession(current => current && current.token === token ? { ...current, portalLink: link } : current);
  };

  const portalDisconnect = async () => {
    if (!token) throw new Error("Sign in before removing CUIMS credentials.");
    const result = await apiClient.portalDisconnect(token);
    if (result?.cleared !== true) throw new Error("CUIMS credential removal was not confirmed.");
    setPortalLink({ portalUserId: portalLink?.portalUserId ?? user.portal_user_id, mode: "unavailable" });
  };

  const signOut = async () => {
    await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
    setSession(null);
  };

  const value = useMemo(
    () => ({ token, user, ready, portalLink, setPortalLink, portalConnect, portalDisconnect, signOut }),
    [token, user, ready, portalLink]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
