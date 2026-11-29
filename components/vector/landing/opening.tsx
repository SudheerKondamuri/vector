import Image from 'next/image';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Brand } from '../ui';
import { navigation, pilotMailto } from './content';
import TaskDemo from './task-demo';

export function AccessLink() {
  return (
    <a className="access-action" href={pilotMailto}>
      Request pilot access <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  );
}
export function Navigation() {
  return (
    <header className="home-header">
      <Brand />
      <nav aria-label="Main navigation">
        {navigation.map(([label, href]) => (
          <a href={href} key={href}>
            {label}
          </a>
        ))}
      </nav>
      <AccessLink />
    </header>
  );
}
export function Hero() {
  return (
    <section className="home-hero" aria-labelledby="hero-heading">
      <div className="hero-print">
        <Image
          src="/images/landing/copper-trace.webp"
          alt=""
          width={1672}
          height={941}
          loading="lazy"
          sizes="(max-width: 800px) 100vw, 65vw"
        />
      </div>
      <div className="hero-type">
        <h1 id="hero-heading">
          See the work
          <br />
          before you <em>pay.</em>
        </h1>
        <p className="hero-description">
          Vector is an invite-only workspace for funded software tasks. Set the terms, review the AI agent’s
          patch and test results, then decide whether to release payment.
        </p>
        <div className="hero-actions">
          <AccessLink />
          <a href="#workflow">
            See how it works <ArrowDownRight size={16} />
          </a>
        </div>
      </div>
      <div className="hero-record">
        <TaskDemo />
      </div>
    </section>
  );
}
