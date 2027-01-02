'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { REPO_URL } from '@/lib/landing-data';

type NavTone = 'hero' | 'paper' | 'dark' | 'cobalt';

const NAV_LINKS = [
  { href: '#architecture', label: 'Architecture' },
  { href: '#workflows', label: 'Workflows' },
  { href: '#evidence', label: 'Evidence' },
  { href: '#protocol', label: 'Protocol' },
  { href: '#developers', label: 'Developers' },
];

export function LandingNav() {
  const [tone, setTone] = useState<NavTone>('hero');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const updateTone = () => {
      const y = window.scrollY;
      if (y < 48) {
        setTone('hero');
        return;
      }

      const probeY = 74;
      const sections = document.querySelectorAll<HTMLElement>(
        '.vec-hero, .vec-surface-paper, .vec-surface-paper-alt, .vec-surface-graphite, .vec-interlude, .vec-closing',
      );

      for (const el of sections) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= probeY && rect.bottom > probeY) {
          if (el.classList.contains('vec-closing')) {
            setTone('cobalt');
          } else if (
            el.classList.contains('vec-surface-paper') ||
            el.classList.contains('vec-surface-paper-alt')
          ) {
            setTone('paper');
          } else if (
            el.classList.contains('vec-surface-graphite') ||
            el.classList.contains('vec-interlude')
          ) {
            setTone('dark');
          } else {
            setTone('hero');
          }
          return;
        }
      }
    };

    updateTone();
    window.addEventListener('scroll', updateTone, { passive: true });
    window.addEventListener('resize', updateTone);
    return () => {
      window.removeEventListener('scroll', updateTone);
      window.removeEventListener('resize', updateTone);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  return (
    <>
      <header className={`vec-nav vec-nav-${tone}`}>
        <div className="vec-canvas vec-nav-inner">
          <Link href="/" className="vec-brand" aria-label="Vellane home">
            <span className="vec-brand-mark" aria-hidden="true">
              <span className="vec-brand-blade vec-brand-blade-left" />
              <span className="vec-brand-blade vec-brand-blade-right" />
            </span>
            <span className="vec-brand-word">VELLANE</span>
          </Link>

          <nav className="vec-nav-links" aria-label="Primary navigation">
            {NAV_LINKS.map((item) => (
              <a key={item.href} href={item.href} className="vec-nav-link">
                {item.label}
              </a>
            ))}
            <span className="vec-nav-divider" aria-hidden="true" />
            <Link href="/workspace" className="vec-nav-action">
              <span>Workspace</span>
              <ArrowUpRight size={14} className="vec-arrow-icon" aria-hidden="true" />
            </Link>
          </nav>

          <button
            type="button"
            className="vec-nav-menu-btn"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="vec-mobile-overlay"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span>{menuOpen ? 'Close' : 'Menu'}</span>
            {menuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
          </button>
        </div>
      </header>

      {menuOpen && (
        <div
          id="vec-mobile-overlay"
          className="vec-mobile-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Site navigation"
        >
          <div className="vec-canvas vec-mobile-overlay-inner">
            <div className="vec-mobile-overlay-head">
              <span className="vec-brand-word">VELLANE</span>
              <button
                type="button"
                className="vec-mobile-close-btn"
                onClick={() => setMenuOpen(false)}
              >
                <span>Close</span>
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="vec-mobile-overlay-links">
              <a href="#thesis" className="vec-mobile-link" onClick={() => setMenuOpen(false)}>
                <span>01</span>
                <strong>Thesis</strong>
              </a>
              <a href="#architecture" className="vec-mobile-link" onClick={() => setMenuOpen(false)}>
                <span>02</span>
                <strong>Convergence Architecture</strong>
              </a>
              <a href="#workflows" className="vec-mobile-link" onClick={() => setMenuOpen(false)}>
                <span>03</span>
                <strong>Task Architecture</strong>
              </a>
              <a href="#evidence" className="vec-mobile-link" onClick={() => setMenuOpen(false)}>
                <span>04</span>
                <strong>Evidence Lineage</strong>
              </a>
              <a href="#protocol" className="vec-mobile-link" onClick={() => setMenuOpen(false)}>
                <span>05</span>
                <strong>Protocol Lifecycle</strong>
              </a>
              <a href="#developers" className="vec-mobile-link" onClick={() => setMenuOpen(false)}>
                <span>06</span>
                <strong>Infrastructure &amp; Replay</strong>
              </a>
            </div>

            <div className="vec-mobile-overlay-actions">
              <Link
                href="/workspace"
                className="vec-btn vec-btn-light"
                onClick={() => setMenuOpen(false)}
              >
                <span>Open pilot workspace</span>
                <ArrowUpRight size={15} className="vec-arrow-icon" aria-hidden="true" />
              </Link>
              <Link
                href="/arena"
                className="vec-btn vec-btn-ghost-dark"
                onClick={() => setMenuOpen(false)}
              >
                <span>Explore live arena</span>
                <ArrowUpRight size={15} className="vec-arrow-icon" aria-hidden="true" />
              </Link>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="vec-mobile-repo-link"
              >
                <span>GitHub repository</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
