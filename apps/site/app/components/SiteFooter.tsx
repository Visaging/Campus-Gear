import Link from "next/link";
import Logo from "./Logo";
import ThemeToggle from "./ThemeToggle";

export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container site-footer-inner">
        <div className="footer-brand">
          <Logo />
          <p className="muted footer-tagline">Your college companion.</p>
        </div>
        <nav className="footer-links" aria-label="Footer">
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <a href="https://github.com/Visaging/Campus-Gear" target="_blank" rel="noreferrer noopener">
            GitHub
          </a>
          <a href="mailto:hello@campusgear.app">Contact</a>
        </nav>
        <div className="footer-meta">
          <ThemeToggle />
          <span className="muted">Made for campus life</span>
        </div>
      </div>
    </footer>
  );
}
