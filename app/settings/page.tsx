import { redirect } from "next/navigation";

export default function SettingsRedirectPage() {
  redirect("/workspace?view=profile");
}
