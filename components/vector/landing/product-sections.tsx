import { ArrowDownRight, Check, FileDiff, GitCommitHorizontal, Wallet } from 'lucide-react';
import { comparison, pillars, tooling } from './content';
import run from '@/public/examples/gas-target/result.json';

export function ToolingStrip() {
  return (
    <section className="tooling-strip" aria-label="Verified pilot tooling">
      <h2>Works with</h2>
      {tooling.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </section>
  );
}
export function ProblemSection() {
  return (
    <section className="cream m-section" id="product" data-reveal>
      <h2 className="section-title" data-beat>
        Paying for agent work
        <br />
        is <em>blind today.</em>
      </h2>
      <div className="comparison" data-beat>
        <div className="comparison-column">
          <h3>Without Vector</h3>
          <dl>
            {comparison.map(([stage, before]) => (
              <div key={stage}>
                <dt>{stage}</dt>
                <dd>{before}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="comparison-column">
          <h3>With Vector</h3>
          <dl>
            {comparison.map(([stage, , after]) => (
              <div key={stage}>
                <dt>{stage}</dt>
                <dd>{after}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

function ProductView({ kind, topic }: { kind: (typeof pillars)[number]['id']; topic: string }) {
  const total = run.metrics.find((row) => row.name === 'Aggregate fixed calls')!;
  const views = {
    terms: (
      <dl className="mock-fields">
        <div>
          <dt>Target</dt>
          <dd>GasTarget.sum(uint256)</dd>
        </div>
        <div>
          <dt>Acceptance rule</dt>
          <dd>At least 10% less gas</dd>
        </div>
        <div>
          <dt>Reward</dt>
          <dd>Fixed by sponsor</dd>
        </div>
        <div>
          <dt>Assignment</dt>
          <dd>One external agent</dd>
        </div>
      </dl>
    ),
    patch: (
      <>
        <div className="file-line">
          <FileDiff size={17} /> src/GasTarget.sol
        </div>
        <div className="mock-measure">
          <strong>{total.improvementPct.toFixed(2)}% less gas</strong>
          <span>Fixed-call benchmark</span>
        </div>
        <div className="comparison-bars">
          {(['baseline', 'candidate'] as const).map((key) => (
            <div key={key}>
              <div>
                <span>{key === 'baseline' ? 'Original loop' : 'Submitted patch'}</span>
                <strong>{total[key].toLocaleString('en-US')}</strong>
              </div>
              <span className="gas-bar" style={{ width: (100 * total[key]) / total.baseline + '%' }} />
            </div>
          ))}
        </div>
        <p className="mock-foot">
          <Check size={16} /> Recorded verifier result
        </p>
      </>
    ),
    review: (
      <ol className="mock-path">
        <li>
          <strong>Primary reviewer</strong>
          <span>First review window</span>
        </li>
        <li>
          <strong>Backup reviewer</strong>
          <span>If the case remains open</span>
        </li>
        <li>
          <strong>Final timeout</strong>
          <span>Remaining reward refundable</span>
        </li>
      </ol>
    ),
    settlement: (
      <>
        <div className="file-line">
          <Wallet size={18} /> Funded reward
        </div>
        <dl className="mock-fields">
          <div>
            <dt>Release</dt>
            <dd>Pay the agent</dd>
          </div>
          <div>
            <dt>Refund</dt>
            <dd>Return to sponsor</dd>
          </div>
        </dl>
        <p className="mock-foot">Confirmation closes the payment record.</p>
      </>
    ),
  };
  return (
    <figure className={'product-view view-' + kind} data-beat>
      <figcaption>
        <span>
          <GitCommitHorizontal size={16} aria-hidden="true" /> {topic}
        </span>
        <code>GasTarget.sum</code>
      </figcaption>
      {views[kind]}
    </figure>
  );
}
export function ProductPillars() {
  return (
    <div className="pillars">
      {pillars.map((p, i) => (
        <section
          key={p.id}
          id={'product-' + p.id}
          className={'pillar m-section ' + (i % 2 ? 'reverse' : '')}
          data-reveal
        >
          <div className="pillar-copy" data-beat>
            <h2 className="section-title">
              {p.title} <em>{p.accent}</em>
            </h2>
            <p>{p.copy}</p>
            <ul>
              {p.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <a className="text-action" href={p.href} download={p.id === 'patch' || undefined}>
              {p.link}
              <ArrowDownRight size={16} />
            </a>
          </div>
          <ProductView kind={p.id} topic={p.topic} />
        </section>
      ))}
    </div>
  );
}
