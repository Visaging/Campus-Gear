import Link from "next/link";
import Logo from "./Logo";
import PortalNavLink from "./PortalNavLink";
import ThemeToggle from "./ThemeToggle";

export default function SiteHeader() {
  return (
    <header className="site-header">
      <div className="container site-header-inner">
        <Logo />
        <nav className="site-nav" aria-label="Primary">
          <Link href="/modules">Modules</Link>
          <Link href="/#around">Around School</Link>
        </nav>
        <div className="header-actions">
          <ThemeToggle />
          <PortalNavLink />
        </div>
      </div>
    </header>
  );
}
