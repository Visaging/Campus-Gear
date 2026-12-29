"use client";

// Connected-aware CTAs for the /modules page. Rendered inside a SessionProvider
// on the page so every card shares one session lookup.

import Link from "next/link";
import { useSession } from "@/lib/session";
import { moduleHref, type GearModule } from "@/lib/modules";

export function ModuleCardCta({ module }: { module: GearModule }) {
  const { status } = useSession();

  if (status === "signed-in") {
    return (
      <Link href={moduleHref(module)} className="btn-primary module-detail-cta">
        Open module →
      </Link>
    );
  }

  return (
    <Link href={module.cta.href} className="btn-outline module-detail-cta">
      {module.cta.label}
    </Link>
  );
}

export function ModulesSpotlightCta() {
  const { status, displayId } = useSession();
  const signedIn = status === "signed-in";

  return (
    <>
      <p className="label-caps">GEAR 15 · Portal Feeder</p>
      <h2 id="modules-cta-title">
        {signedIn ? "Your portal is connected" : "Start with your college portal"}
      </h2>
      <p className="spotlight-body">
        {signedIn
          ? `You're connected as ${displayId}. Every module above is unlocked — open any one to get going, or manage your connection in the portal.`
          : "Connect CUIMS once and the rest of the toolkit gets a lot more useful — attendance, marks, gap reports and your daily streak."}
      </p>
      <div className="modules-cta-row">
        <Link href="/portal" className="btn-primary">
          {signedIn ? "Open Portal Feeder" : "Connect CUIMS"}
        </Link>
        <Link href="/" className="link-quiet">
          Back to home
        </Link>
      </div>
    </>
  );
}
