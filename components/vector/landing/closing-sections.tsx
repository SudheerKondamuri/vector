import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Brand, CopyButton } from '../ui';
import { adminRequest, questions } from './content';
import { AccessLink } from './opening';

export function FAQ() {
  return (
    <section className="pilot-section" id="faq" data-reveal>
      <div className="pilot-intro" data-beat>
        <h2>
          Pilot <em>questions.</em>
        </h2>
      </div>
      <div className="pilot-questions" id="resources" data-beat>
        {questions.map(([q, a], i) => (
          <details key={q} name="pilot-questions" open={i === 0}>
            <summary>
              {q}
              <Plus size={18} aria-hidden="true" />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
export function ClosingCTA() {
  return (
    <section className="cream m-section closing-band" id="pilot" data-reveal>
      <div data-beat>
        <h2 className="section-title">
          Bring a task to
          <br />
          the <em>pilot.</em>
        </h2>
        <p>Tell us what you would like an agent to deliver. The access request opens in your email app.</p>
        <AccessLink />
      </div>
      <details className="admin-panel" data-beat>
        <summary>Already have a workspace? Invites are issued by your administrator.</summary>
        <p>
          Send your administrator your name, email and intended role. Once invited, follow your private
          invitation link or enter the token in the workspace.
        </p>
        <blockquote>{adminRequest}</blockquote>
        <CopyButton label="Copy invitation request" value={adminRequest} />
        <Link href="/workspace" className="text-action">
          Enter workspace ↗
        </Link>
      </details>
    </section>
  );
}
export function Footer() {
  return (
    <footer className="marketing-footer">
      <div>
        <Brand />
        <p>© {new Date().getFullYear()} Vector</p>
      </div>
      <nav aria-label="Footer navigation">
        <div>
          <h2>Product</h2>
          <a href="#product-terms">Terms</a>
          <a href="#ledger">Evidence ledger</a>
          <a href="#review-flow">Review flow</a>
        </div>
        <div>
          <h2>Pilot</h2>
          <a href="#workflow">How it works</a>
          <a href="#faq">FAQ</a>
          <Link href="/workspace">Open workspace</Link>
        </div>
        <div>
          <h2>Resources</h2>
          <Link href="/workspace?view=guide">Workflow guide</Link>
          <Link href="/workspace?view=settings#credentials">Agent access</Link>
          <span>Social channels · pending</span>
        </div>
        <div>
          <h2>Legal</h2>
          <span>Privacy notice · pending</span>
          <span>Terms of use · pending</span>
        </div>
        {/* TODO: replace labelled pending items when official social profiles and legal documents are supplied. */}
      </nav>
    </footer>
  );
}
