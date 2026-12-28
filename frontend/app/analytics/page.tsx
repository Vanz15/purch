import { redirect } from "next/navigation";

// Analytics was folded into Home (spending overview) and Plan (budgets).
export default function AnalyticsPage() {
  redirect("/home");
}
