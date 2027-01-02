import type { Metadata } from "next";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";

export const metadata: Metadata = {
  title: "Privacy — Campus Gear",
  description:
    "How Campus Gear handles your CUIMS credentials, uploads and share links. Plain language, no dark patterns.",
};

export default function PrivacyPage() {
  return (
    <>
      <SiteHeader />
      <main className="container section legal-page" aria-labelledby="legal-title">
        <div className="section-head">
          <p className="label-caps">LEGAL</p>
          <h1 id="legal-title">Privacy</h1>
          <p className="legal-updated">Last updated: 29 December 2026</p>
        </div>

        <div className="legal-body">
          <section className="legal-section" aria-labelledby="privacy-collect">
            <h2 id="privacy-collect">What we collect</h2>
            <p>Campus Gear only stores what you give it or ask it to fetch for you:</p>
            <ul>
              <li>
                <strong>Account details</strong> — your email, display name, branch, year and CGPA
                if you fill them in.
              </li>
              <li>
                <strong>Portal connection</strong> — your CUIMS user ID and password when you connect
                the Portal Feeder, plus the attendance and marks snapshots you sync.
              </li>
              <li>
                <strong>Your stuff</strong> — past papers, gap reports, resumes, viva and speaking
                sessions, quest progress, sprints, gig profiles, events and the rest of the toolkit
                content you create.
              </li>
              <li>
                <strong>Session token</strong> — a new portal sign-in lasts for this tab.
                Reconnecting keeps your existing Campus Gear session settings. Saving your CUIMS
                credentials does not extend your browser session.
              </li>
            </ul>
          </section>

          <section className="legal-section" aria-labelledby="privacy-creds">
            <h2 id="privacy-creds">Your portal password</h2>
            <p>
              Campus Gear does not save your CUIMS password in browser storage or send it to AI
              models. You enter the CAPTCHA yourself. We keep encrypted CUIMS credentials on the
              server for future syncs only if you opt in. Otherwise, the server holds them
              temporarily for one attempt or five minutes, whichever comes first.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="privacy-ai">
            <h2 id="privacy-ai">AI features</h2>
            <p>
              Features like VivaBot, ToastTech, GapMap and FirstResume send only the input they need
              — your answers, a pasted speech, marks or resume fields — to the AI provider that
              powers the feedback. They do not receive your portal credentials, sign-in token or
              unrelated files.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="privacy-uploads">
            <h2 id="privacy-uploads">Uploads are private by default</h2>
            <p>
              Files you upload and content you create are visible to you only. Nothing is public
              unless you explicitly create a share link for it.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="privacy-share">
            <h2 id="privacy-share">Share links</h2>
            <p>
              Share links are opt-in, one link per item. A share page shows only the item you chose,
              your display name and a view count. It never shows your CUIMS credentials, portal user
              ID, email or any other records. Anyone with the link can open it, so only share what
              you are comfortable making visible.
            </p>
          </section>

          <section className="legal-section" aria-labelledby="privacy-choices">
            <h2 id="privacy-choices">Your choices</h2>
            <ul>
              <li>Disconnect your portal at any time to remove saved CUIMS credentials from the server.</li>
              <li>
                You can ask to see, correct or delete your data under India&apos;s Digital Personal
                Data Protection Act, 2023.
              </li>
              <li>We do not sell your data, and there are no ads on Campus Gear.</li>
            </ul>
          </section>

          <div className="panel-print legal-contact">
            <p className="label-caps">Questions?</p>
            <p>
              Email{" "}
              <a href="mailto:hello@campusgear.app" className="legal-link">
                hello@campusgear.app
              </a>{" "}
              and we will help with access or deletion requests.
            </p>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
