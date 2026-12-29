"use client";

// apps/site/app/components/PortalNavLink.tsx — header identity chip. When a
// student is signed in it shows their CUIMS name, id and portal avatar;
// otherwise it invites them to connect CUIMS.

import Link from "next/link";
import { useEffect, useState } from "react";
import { SessionProvider, useSession } from "@/lib/session";
import MyStuffDrawer from "./MyStuffDrawer";
import { OPEN_MY_STUFF_EVENT } from "./OpenMyStuffButton";

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? "" : "";
  return (first + last).toUpperCase();
}

function PortalNavLinkInner() {
  const { status, token, user, displayId } = useSession();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (status !== "signed-in") return;
    const onOpen = () => setDrawerOpen(true);
    window.addEventListener(OPEN_MY_STUFF_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MY_STUFF_EVENT, onOpen);
  }, [status]);

  if (status === "signed-in") {
    const fullName = (user?.full_name || user?.name || "").trim();
    const portalId = (user?.portal_user_id || "").trim();
    // Older bridge accounts stored the CUIMS id as `name`; don't show it twice.
    const showName = fullName && fullName.toLowerCase() !== portalId.toLowerCase() ? fullName : "";
    const avatar = (user?.avatar_url || "").trim();
    const subId = portalId ? displayId : "";
    return (
      <>
        <div className="header-identity-group">
          <button
            type="button"
            className="btn-nav header-mystuff-btn"
            onClick={() => setDrawerOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            title="Open My Stuff quick-launch drawer"
          >
            My Stuff
          </button>
          <Link href="/portal" className="btn-nav user-chip" title="Open my portal">
            {avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="user-chip-avatar" src={avatar} alt="" />
            ) : (
              <span className="user-chip-avatar user-chip-avatar--initials" aria-hidden="true">
                {showName ? initialsOf(showName) : "ME"}
              </span>
            )}
            <span className="user-chip-text">
              <span className="user-chip-name">{showName || "My portal"}</span>
              {subId ? <span className="user-chip-id">{subId}</span> : null}
            </span>
          </Link>
        </div>
        {token ? (
          <MyStuffDrawer
            token={token}
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            displayName={showName || subId || "Student"}
          />
        ) : null}
      </>
    );
  }
  return (
    <Link href="/portal-connect" className="btn-nav">
      Connect CUIMS
    </Link>
  );
}

export default function PortalNavLink() {
  return (
    <SessionProvider>
      <PortalNavLinkInner />
    </SessionProvider>
  );
}
