"use client";

// Client shell for a single module page: session gate + module header + the module view.

import Link from "next/link";
import SiteFooter from "@/app/components/SiteFooter";
import SiteHeader from "@/app/components/SiteHeader";
import { MODULE_VIEWS } from "@/app/components/modules/registry";
import { SessionProvider, useSession } from "@/lib/session";
import { CATEGORY_LABELS, SHAPES, findModule } from "@/lib/modules";

function ModuleRunnerInner({ id }: { id: string }) {
  const { status, token, user, displayId } = useSession();
  const gearModule = findModule(id);

  if (!gearModule) return null;

  const padded = String(gearModule.n).padStart(2, "0");
  const View = MODULE_VIEWS[gearModule.id];

  return (
    <div className="module-shell">
      <SiteHeader />
      <main className="container section module-page">
        <Link href="/modules" className="portal-back">
          ← All modules
        </Link>

        <header className="module-hero">
          <div className="module-head">
            <span className="gear-num">GEAR {padded}</span>
            <span className="module-shape" aria-hidden="true">
              {SHAPES[gearModule.category]}
            </span>
          </div>
          <h1 className="module-hero-title">{gearModule.title}</h1>
          <p className="hero-sub module-hero-sub">
            {gearModule.subtitle}. {gearModule.description}
          </p>
          <div className="mod-badge-row">
            <span className="badge">{CATEGORY_LABELS[gearModule.category]}</span>
            {status === "signed-in" ? (
              <span className="mod-connected">Connected as {displayId}</span>
            ) : null}
          </div>
        </header>

        {status === "loading" ? (
          <div className="loading-row" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>Checking your portal connection…</span>
          </div>
        ) : null}

        {status === "signed-out" ? (
          <section className="card panel-print empty-card step-fade" aria-labelledby="module-gate-title">
            <span className="empty-icon" aria-hidden="true">
              {SHAPES[gearModule.category]}
            </span>
            <span className="label-caps">
              GEAR {padded} · {gearModule.title}
            </span>
            <h2 id="module-gate-title">Connect your college portal to continue</h2>
            <p>
              Connect your CUIMS account once and this module — plus every other Campus Gear tool — unlocks
              instantly.
            </p>
            <div className="mod-actions">
              <Link href="/portal-connect" className="btn-primary">
                Connect CUIMS
              </Link>
              <Link href="/modules" className="btn-ghost">
                Back to modules
              </Link>
            </div>
          </section>
        ) : null}

        {status === "signed-in" && token ? (
          View ? (
            <View
              token={token}
              user={user ?? { id: "", portal_user_id: "" }}
              displayId={displayId}
            />
          ) : (
            <section className="card panel-print empty-card">
              <span className="empty-icon" aria-hidden="true">
                🛠️
              </span>
              <h2>This module is on its way</h2>
              <p>The {gearModule.title} screen isn&apos;t available yet. Try another module from the toolkit.</p>
              <div className="mod-actions">
                <Link href="/modules" className="btn-primary">
                  Back to modules
                </Link>
              </div>
            </section>
          )
        ) : null}
      </main>
      <SiteFooter />
    </div>
  );
}

export default function ModuleRunner({ id }: { id: string }) {
  return (
    <SessionProvider>
      <ModuleRunnerInner id={id} />
    </SessionProvider>
  );
}
