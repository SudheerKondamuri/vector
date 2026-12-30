import localFont from "next/font/local";
import { Root } from "@/components/app/root";
import "@/components/app/styles/base.css";
import "@/components/app/styles/frame.css";
import "@/components/app/styles/sheet.css";
import "@/components/app/styles/board.css";
import "@/components/app/styles/workspace.css";
import "@/components/app/styles/agreement.css";
import "@/components/app/styles/stages.css";
import "@/components/app/styles/pages.css";
import "@/components/app/styles/entry.css";
import "@/components/app/styles/developers.css";
import "@/components/app/styles/writing.css";

const instrumentSans = localFont({
  src: "../fonts/instrument-sans-latin-standard-normal.woff2",
  weight: "400 700",
  declarations: [{ prop: "font-stretch", value: "75% 100%" }],
  variable: "--font-instrument",
  display: "swap",
  fallback: ["system-ui", "sans-serif"],
});

/**
 * Every page of the application stands in this one layout, which stays while somebody goes from page to page: so an agreement keeps its
 * cords on the way. The pages below only give their address and their title. What they show is in components/app/screens.
 */
export default function ApplicationLayout({ children }: { children: React.ReactNode }) {
  return <><Root font={instrumentSans.variable} />{children}</>;
}
