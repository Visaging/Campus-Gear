"use client";

import Link from "next/link";
import { SessionProvider, useSession } from "@/lib/session";

export const OPEN_MY_STUFF_EVENT = "cg:open-my-stuff";

function OpenMyStuffButtonInner({ className, label }: { className: string; label: string }) {
  const { status } = useSession();

  if (status === "signed-in") {
    return (
      <button
        type="button"
        className={className}
        onClick={() => window.dispatchEvent(new CustomEvent(OPEN_MY_STUFF_EVENT))}
        aria-haspopup="dialog"
      >
        {label}
      </button>
    );
  }

  return (
    <Link href="/portal-connect" className={className}>
      {label}
    </Link>
  );
}

export default function OpenMyStuffButton({
  className = "btn-primary",
  label = "Open My Stuff",
}: {
  className?: string;
  label?: string;
}) {
  return (
    <SessionProvider>
      <OpenMyStuffButtonInner className={className} label={label} />
    </SessionProvider>
  );
}
