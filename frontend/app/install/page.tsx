import type { Metadata } from "next";
import { InstallHelp } from "@/components/InstallHelp";

export const metadata: Metadata = {
  title: "Install Purch — iPhone, Android, desktop",
  description: "Add Purch to your Home Screen for free — no App Store needed. Works offline for manual logging, with optional push notifications.",
};

export default function InstallPage() {
  return <InstallHelp />;
}
