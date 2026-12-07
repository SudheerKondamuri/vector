import { redirect } from "next/navigation";

export default function ActivityRedirectPage() {
  redirect("/workspace?view=notifications");
}
