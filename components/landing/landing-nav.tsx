'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, X } from 'lucide-react';
import { REPO_URL } from '@/lib/landing-data';
import { VectorSymbol, VectorWordmark } from './vector-brand';

const NAV_DESTINATIONS = [
  { label: 'Product', href: '#product', index: '01', detail: 'Committed task records and pilot workflow' },
  { label: 'Verification', href: '#verification', index: '02', detail: 'Measured EVM gas evidence and replay' },
  { label: 'Protocol', href: '#protocol', index: '03', detail: 'Seven-stage review and escrow settlement' },
  { label: 'Developers', href: '#developers', index: '04', detail: 'Offline verifier CLI and JSON schema' },
];

type HeaderSurface = 'hero' | 'paper' | 'dark' | 'cobalt';

export function LandingNav() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [surface, setSurface] = useState<HeaderSurface>('hero');

  useEffect(() => {
    const resolveSurface = () => {
      const y = window.scrollY;
      if (y < 48) {
        setSurface('hero');
        return;
      }

      const probeY = 34;
      const bands = document.querySelectorAll<HTMLElement>(
        '.vec-hero, .vec-surface-paper, .vec-interlude, .vec-surface-graphite, .vec-closing-footer',
      );
      for (const band of bands) {
        const rect = band.getBoundingClientRect();
        if (rect.top <= probeY && rect.bottom > probeY) {
          if (band.classList.contains('vec-closing-footer')) {
            setSurface('cobalt');
          } else if (band.classList.contains('vec-surface-paper')) {
            setSurface('paper');
          } else {
            setSurface('dark');
          }
          return;
        }
      }
      setSurface('dark');
    };

    resolveSurface();
    window.addEventListener('scroll', resolveSurface, { passive: true });
    window.addEventListener('resize', resolveSurface, { passive: true });
    return () => {
      window.removeEventListener('scroll', resolveSurface);
      window.removeEventListener('resize', resolveSurface);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const brandTone = surface === 'paper' ? 'dark' : 'light';

  return (
    <>
      <header className={`vec-header vec-header--${surface}`}>
        <div className="vec-header-inner">
          <Link href="/" className="vec-brand-lockup" aria-label="Vector home">
            <VectorSymbol tone={brandTone} size={22} />
            <VectorWordmark tone={brandTone} className="vec-brand-wordmark" />
          </Link>

          <nav className="vec-nav-links" aria-label="Primary">
            {NAV_DESTINATIONS.map((item) => (
              <a key={item.href} href={item.href} className="vec-nav-link">
                {item.label}
              </a>
            ))}
          </nav>

          <div className="vec-header-actions">
            <Link href="/workspace" className="vec-header-workspace">
              Workspace
            </Link>
            <button
              type="button"
              className="vec-menu-trigger"
              onClick={() => setMenuOpen(true)}
              aria-expanded={menuOpen}
              aria-controls="vec-fullscreen-menu"
              aria-label="Open navigation menu"
            >
              <span>Menu</span>
              <span className="vec-menu-bars" aria-hidden="true">
                <span />
                <span />
              </span>
            </button>
          </div>
        </div>
      </header>

      {menuOpen && (
        <div
          id="vec-fullscreen-menu"
          className="vec-menu-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Site navigation"
        >
          <div className="vec-menu-top">
            <Link
              href="/"
              className="vec-brand-lockup"
              onClick={() => setMenuOpen(false)}
              aria-label="Vector home"
            >
              <VectorSymbol tone="light" size={22} />
              <VectorWordmark tone="light" className="vec-brand-wordmark" />
            </Link>

            <button
              type="button"
              className="vec-menu-close"
              onClick={() => setMenuOpen(false)}
              aria-label="Close navigation menu"
            >
              <span>Close</span>
              <X size={16} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>

          <div className="vec-menu-grid">
            <div className="vec-menu-primary">
              <p className="vec-menu-kicker">Index</p>
              <ul className="vec-menu-list">
                {NAV_DESTINATIONS.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      className="vec-menu-item"
                      onClick={() => setMenuOpen(false)}
                    >
                      <span className="vec-menu-index">{item.index}</span>
                      <span className="vec-menu-title">{item.label}</span>
                      <span className="vec-menu-detail">{item.detail}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            <div className="vec-menu-secondary">
              <div className="vec-menu-block">
                <p className="vec-menu-kicker">Application</p>
                <div className="vec-menu-ext-links">
                  <Link
                    href="/workspace"
                    className="vec-menu-ext-link"
                    onClick={() => setMenuOpen(false)}
                  >
                    <span>Open pilot workspace</span>
                    <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
                  </Link>
                  <Link
                    href="/workspace?view=guide"
                    className="vec-menu-ext-link"
                    onClick={() => setMenuOpen(false)}
                  >
                    <span>Verification guide</span>
                    <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
                  </Link>
                  <Link
                    href="/arena"
                    className="vec-menu-ext-link"
                    onClick={() => setMenuOpen(false)}
                  >
                    <span>Preserved browser simulation</span>
                    <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
                  </Link>
                </div>
              </div>

              <div className="vec-menu-block">
                <p className="vec-menu-kicker">Repository</p>
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="vec-menu-ext-link"
                >
                  <span>github.com/SudheerKondamuri/vector</span>
                  <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
                </a>
                <p className="vec-menu-note">
                  First release: invite-only pilot supporting the controlled Solidity reference
                  adapter, one assigned agent per task, and precommitted review policy.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
