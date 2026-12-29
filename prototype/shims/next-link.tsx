import type { AnchorHTMLAttributes } from "react";
import { Link } from "../src/router";

/** Stands in for `next/link`, so that the real landing page runs here unchanged. */
export default function NextLink({ href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <Link to={href} move={href.startsWith("/workspace") ? "enter" : "fade"} {...rest} />;
}
