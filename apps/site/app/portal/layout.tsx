import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Portal Feeder — Campus Gear",
  description: "Connect CUIMS once, solve the CAPTCHA yourself and sync your attendance and marks.",
};

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return children;
}
