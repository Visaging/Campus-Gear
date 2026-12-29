import Link from "next/link";

export default function Logo({ withWordmark = true }: { withWordmark?: boolean }) {
  return (
    <Link href="/" className="logo" aria-label="Campus Gear home">
      <svg className="logo-stamp" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
        <rect x="6" y="6" width="27" height="27" rx="7" fill="var(--ink)" />
        <rect
          x="2"
          y="2"
          width="27"
          height="27"
          rx="7"
          fill="var(--card)"
          stroke="var(--ink)"
          strokeWidth="2"
        />
        <circle cx="10.5" cy="11" r="3" fill="none" stroke="#FF2E7E" strokeWidth="2" />
        <path
          d="M21.5 7.5 L25.3 13.8 L17.7 13.8 Z"
          fill="none"
          stroke="#5C8AFF"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <rect x="10.5" y="17.5" width="6.5" height="6.5" rx="1.2" fill="none" stroke="#0FD6B2" strokeWidth="2" />
      </svg>
      {withWordmark && <span className="logo-word">Campus Gear</span>}
    </Link>
  );
}
