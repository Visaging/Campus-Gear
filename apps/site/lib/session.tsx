"use client";

// apps/site/lib/session.tsx — client-side CUIMS session context shared by the
// modules directory, the module screens and the header portal link.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, clearToken, displayPortalId, getToken, me, type User } from "./api";

export type SessionStatus = "loading" | "signed-out" | "signed-in";

export interface SessionValue {
  status: SessionStatus;
  token: string | null;
  user: User | null;
  /** CUIMS user id for display (case preserved, bridge domain stripped). */
  displayId: string;
}

const LOADING: SessionValue = { status: "loading", token: null, user: null, displayId: "" };
const SIGNED_OUT: SessionValue = { status: "signed-out", token: null, user: null, displayId: "" };

// Module-level cache: the header portal link, the modules directory and the
// module screen each mount their own SessionProvider, so without a shared
// cache one page view fires 2+ `/auth/me` calls. The API rate-limits that
// endpoint (20/min per IP), so we reuse one lookup per token for a minute and
// dedupe concurrent requests.
const SESSION_TTL_MS = 60_000;
let cached: { token: string; user: User; at: number } | null = null;
let inflight: { token: string; promise: Promise<User> } | null = null;

/** Drop the cached `/auth/me` result (call when the token changes or is rejected). */
export function forgetSession(): void {
  cached = null;
  inflight = null;
}

async function loadUser(token: string): Promise<User> {
  if (cached && cached.token === token && Date.now() - cached.at < SESSION_TTL_MS) {
    return cached.user;
  }
  if (inflight && inflight.token === token) {
    return inflight.promise;
  }
  const request = me(token).then((user) => {
    cached = { token, user, at: Date.now() };
    return user;
  });
  const tracked = request.finally(() => {
    if (inflight && inflight.promise === tracked) inflight = null;
  });
  inflight = { token, promise: tracked };
  return tracked;
}

const SessionContext = createContext<SessionValue>(LOADING);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<SessionValue>(LOADING);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const stored = getToken();
      if (!stored) {
        if (!cancelled) setValue(SIGNED_OUT);
        return;
      }

      try {
        const user = await loadUser(stored);
        if (cancelled) return;
        setValue({
          status: "signed-in",
          token: stored,
          user,
          displayId: user.portal_user_id ? displayPortalId(user.portal_user_id) : "your CUIMS account",
        });
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          forgetSession();
          clearToken();
          setValue(SIGNED_OUT);
          return;
        }
        // Network hiccup, rate limit or server error — keep the session so the
        // module can show its own error instead of locking the student out.
        setValue({
          status: "signed-in",
          token: stored,
          user: { id: "", portal_user_id: "" },
          displayId: "your CUIMS account",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  return useContext(SessionContext);
}
