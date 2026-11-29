"use client";

import Link from "next/link";
import { Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const navigation = [
  { label: "Product", href: "#product" },
  { label: "How it works", href: "#workflow" },
  { label: "Evidence", href: "#evidence" },
  { label: "Resources", href: "#resources" },
];

export default function LandingNavigation() {
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 900px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMenuOpen(false);
    };

    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenuOpen(false);
      toggleRef.current?.focus();
    };
    const closeOutside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !headerRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };

    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [menuOpen]);

  const closeMenu = () => setMenuOpen(false);

  return (
    <header className="landing-header" ref={headerRef}>
      <Link className="landing-wordmark" href="/" onClick={closeMenu}>
        Vector
      </Link>

      <nav className="landing-desktop-nav" aria-label="Main navigation">
        {navigation.map(({ label, href }) => (
          <a href={href} key={href}>{label}</a>
        ))}
      </nav>

      <Link className="landing-cta landing-header-cta" href="/workspace" onClick={closeMenu}>
        Enter workspace
      </Link>

      <button
        className="landing-menu-toggle"
        type="button"
        ref={toggleRef}
        aria-expanded={menuOpen}
        aria-controls="landing-mobile-menu"
        aria-label={menuOpen ? "Close navigation" : "Open navigation"}
        onClick={() => setMenuOpen(open => !open)}
      >
        {menuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
      </button>

      <div className="landing-mobile-menu" id="landing-mobile-menu" hidden={!menuOpen}>
        <nav aria-label="Mobile navigation">
          {navigation.map(({ label, href }) => (
            <a className="landing-mobile-menu-link" href={href} key={href} onClick={closeMenu}>
              {label}
            </a>
          ))}
          <Link className="landing-mobile-menu-link" href="/workspace?view=guide" onClick={closeMenu}>
            Workflow guide
          </Link>
          <Link className="landing-cta" href="/workspace" onClick={closeMenu}>
            Enter workspace
          </Link>
        </nav>
        <p className="landing-mobile-menu-note">Invite-only software pilot</p>
      </div>
    </header>
  );
}
