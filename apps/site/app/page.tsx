import Link from "next/link";
import ModuleGrid from "./components/ModuleGrid";
import OpenMyStuffButton from "./components/OpenMyStuffButton";
import SiteFooter from "./components/SiteFooter";
import SiteHeader from "./components/SiteHeader";

const CLASS_TOPICS = ["PYQs", "VivaBot", "GapMap", "Streak", "FirstResume"];

const CAMPUS_TOPICS: { label: string; shape: "○" | "□"; life?: boolean }[] = [
  { label: "Events", shape: "○", life: true },
  { label: "Campus map", shape: "○", life: true },
  { label: "Internships", shape: "□" },
  { label: "Discounts", shape: "□" },
  { label: "Opportunities", shape: "□" },
];

function BackpackIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 7V5a4 4 0 0 1 8 0v2" />
      <rect x="4" y="7" width="16" height="14" rx="3" />
      <path d="M9 14h6" />
      <path d="M9 18h6" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11Z" />
      <circle cx="12" cy="10" r="2.5" />
    </svg>
  );
}

export default function Page() {
  return (
    <>
      <SiteHeader />
      <main>
        {/* ── Hero: two doors ─────────────────────────────────────────── */}
        <section className="container hero" aria-labelledby="hero-title">
          <h1 id="hero-title">YOUR STUFF. YOUR SCHOOL.</h1>
          <p className="hero-sub">Everything you need for college, in one backpack.</p>
          <div className="doors-grid">
            <article className="door-card card-enter">
              <span className="sticker-chip" aria-hidden="true">
                <BackpackIcon />
              </span>
              <h3>My Stuff</h3>
              <p>Your CUIMS portal, past papers, streak, and resume.</p>
              <OpenMyStuffButton className="btn-primary" label="Open My Stuff" />
            </article>
            <article className="door-card door-card--around card-enter">
              <span className="sticker-chip sticker-chip--alt" aria-hidden="true">
                <PinIcon />
              </span>
              <h3>Around School</h3>
              <p>Events, internships, campus map, student discounts.</p>
              <Link href="/modules" className="btn-outline">
                Explore Around School
              </Link>
            </article>
          </div>
        </section>

        <hr className="section-rule" />

        {/* ── Module grid ─────────────────────────────────────────────── */}
        <section id="gear" className="container section" aria-labelledby="toolkit-title">
          <div className="section-head">
            <p className="label-caps">GEAR</p>
            <h2 id="toolkit-title">Your College Toolkit</h2>
          </div>
          <ModuleGrid />
          <p className="section-foot">
            <Link href="/modules" className="btn-outline">
              See all 15 modules →
            </Link>
          </p>
        </section>

        <hr className="section-rule" />

        {/* ── Two-column journey ──────────────────────────────────────── */}
        <section id="around" className="journey-section" aria-label="For your classes and around campus">
          <div className="container">
            <div className="journey-grid">
              <div className="journey-col">
                <h3>For your classes</h3>
                <ul className="journey-list">
                  {CLASS_TOPICS.map((item) => (
                    <li key={item}>
                      <span className="shape" aria-hidden="true">
                        △
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="journey-col journey-col--around">
                <h3>Around campus</h3>
                <ul className="journey-list">
                  {CAMPUS_TOPICS.map((item) => (
                    <li key={item.label}>
                      <span className={item.life ? "shape shape--life" : "shape"} aria-hidden="true">
                        {item.shape}
                      </span>
                      {item.label}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <hr className="section-rule" />

        {/* ── Portal Feeder spotlight ─────────────────────────────────── */}
        <section className="container section" aria-labelledby="spotlight-title">
          <div className="panel-print spotlight card-enter">
            <p className="label-caps">GEAR 15 · Portal Feeder</p>
            <h2 id="spotlight-title">Connect your college portal</h2>
            <p className="spotlight-body">
              Link CUIMS, get the CAPTCHA image, type the code, and sync your attendance and marks
              automatically.
            </p>
            <ol className="spotlight-steps">
              <li>
                <span className="spotlight-step-num" aria-hidden="true">
                  1
                </span>
                Connect CUIMS (user ID + password)
              </li>
              <li>
                <span className="spotlight-step-num" aria-hidden="true">
                  2
                </span>
                Get CAPTCHA image
              </li>
              <li>
                <span className="spotlight-step-num" aria-hidden="true">
                  3
                </span>
                Type the code shown
              </li>
              <li>
                <span className="spotlight-step-num" aria-hidden="true">
                  4
                </span>
                Sync your records
              </li>
            </ol>
            <Link href="/portal" className="btn-primary">
              Connect CUIMS
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
