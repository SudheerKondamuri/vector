import { ArrowDownToLine, ArrowUpRight, Check, CirclePause, GitPullRequest, ListChecks, ScanLine } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import result from '@/public/examples/gas-target/result.json';
import { getReferenceBundle, sha256 } from '@/lib/pilot-verifier/reference';

const examplePath = '/examples/gas-target';
const formatGas = new Intl.NumberFormat('en-US');
const stages = [
  { id: 'terms', label: 'Terms', state: 'Committed', icon: ListChecks },
  { id: 'submission', label: 'Submission', state: 'Patch received', icon: GitPullRequest },
  { id: 'checks', label: 'Checks', state: 'Passed', icon: ScanLine },
  { id: 'decision', label: 'Decision', state: 'Awaiting review', icon: CirclePause },
] as const;

type Stage = typeof stages[number]['id'];

function Download({ file, children }: { file: string; children: ReactNode }) {
  return <a className="record-download" download href={examplePath + '/' + file}>{children}<ArrowDownToLine size={16} aria-hidden="true" /></a>;
}

function Excerpt({ title, description, children, link }: { title: ReactNode; description: string; children: ReactNode; link?: ReactNode }) {
  return <div className="record-spread">
    <div className="record-intro">
      <h2>{title}</h2>
      <p>{description}</p>
      {link}
    </div>
    <div className="record-reading">{children}</div>
  </div>;
}

export default function TaskTrace() {
  const { patch, path } = getReferenceBundle();
  const aggregate = result.metrics.find(metric => metric.name === 'Aggregate fixed calls');
  if (!aggregate || result.outcome !== 'passed' || result.artifactHash !== sha256(patch)) {
    throw new Error('Landing example must match the recorded passing run of the pinned patch.');
  }
  const excerpts: Record<Stage, ReactNode> = {
    terms: <Excerpt title={<>Set the terms.</>} description="In this reference task, the sponsor asks for a cheaper Solidity loop. The target, allowed edit and acceptance checks are fixed before the agent starts.">
      <dl className="record-list">
        <div><dt>Target</dt><dd><code>GasTarget.sum(uint256)</code></dd></div>
        <div><dt>Allowed edit</dt><dd>The sum loop in <code>{path}</code></dd></div>
        <div><dt>Acceptance</dt><dd>Save at least 10% gas across the fixed calls. Preserve the interface, input bound and tested outputs.</dd></div>
      </dl>
    </Excerpt>,
    submission: <Excerpt title={<>Inspect the patch.</>} description="The external agent submits a patch from its own environment. Here the edit moves the arithmetic into an unchecked block inside the bounded loop."
      link={<Download file="downloaded.patch">Download the patch</Download>}>
      <figure className="patch-view"><figcaption>{path}</figcaption><pre aria-label="Changes to the sum loop"><code>{patch.split('\n').filter(line => /^[+-](?![+-])/.test(line)).map((line, i) => <span key={i} className={line.startsWith('+') ? 'diff-add' : 'diff-remove'}>{line.slice(0, 1)} {line.slice(1).replace(/^ {8}/, '')}{'\n'}</span>)}</code></pre></figure>
    </Excerpt>,
    checks: <Excerpt title={<>Less gas.<br /><em>Same outputs.</em></>} description="Vector ran the original loop and the patch against the same fixed calls. Both produced the expected results, including the cases that must revert."
      link={<Download file="result.json">Download the recorded run</Download>}>
      <figure className="gas-figure">
        <figcaption>Execution gas across fixed calls</figcaption>
        {(['baseline', 'candidate'] as const).map(key => <div className={'gas-sample gas-' + key} key={key}>
          <div><span>{key === 'baseline' ? 'Original loop' : 'Submitted patch'}</span><strong>{formatGas.format(aggregate[key])}</strong></div>
          <span className="gas-bar" style={{ width: 100 * aggregate[key] / aggregate.baseline + '%' }} />
        </div>)}
        <p><Check size={16} aria-hidden="true" /><strong>{aggregate.improvementPct.toFixed(2)}% less gas</strong><span>10% required</span></p>
      </figure>
      <details className="record-replay"><summary>Reproduce this run</summary>
        <p>From the Vector checkout, run the bundled verifier against the same patch and 10% threshold.</p>
        <code>npm run verify:reference</code>
      </details>
    </Excerpt>,
    decision: <Excerpt title={<>Checks passed.<br /><em>Decision open.</em></>} description="This example stops at review. The sponsor can propose an outcome against the committed criteria. An unchallenged valid proposal can settle after the challenge window closes."
      link={<a className="record-download" href="/workspace?view=guide">Read the review policy<ArrowUpRight size={16} aria-hidden="true" /></a>}>
      <ol className="review-sequence">
        <li><strong>Primary reviewer</strong><span>Resolves an escalated case using the committed evidence.</span></li>
        <li><strong>Backup reviewer</strong><span>Takes over if the primary window expires unresolved.</span></li>
        <li><strong>Final timeout</strong><span>The remaining reward can be returned to the sponsor.</span></li>
      </ol>
    </Excerpt>,
  };

  return <section className="task-trace" aria-label="Explore the reference task">
    <fieldset className="trace-grid" id="evidence">
      <legend className="trace-sr">Choose a stage to inspect its evidence</legend>
      <div className="trace-caption"><span>Example task <b>/</b> <code>GasTarget.sum</code></span><span>Select a stage ↓</span></div>
      {stages.map(({ id, label, state, icon: Icon }) => <Fragment key={id}>
        <input className="trace-radio" type="radio" name="trace-stage" value={id} id={'trace-' + id} aria-controls={'record-' + id} defaultChecked={id === 'checks'} />
        <label className={'trace-stop stop-' + id} id={'label-' + id} htmlFor={'trace-' + id}>
          <span className="signal" aria-hidden="true"><i /></span>
          <span className="stop-copy"><strong>{label}</strong><small>{state}</small></span>
          <Icon className="stop-icon" size={17} strokeWidth={1.5} aria-hidden="true" />
        </label>
        <div className="trace-record" id={'record-' + id} role="region" aria-labelledby={'label-' + id}>{excerpts[id]}</div>
      </Fragment>)}
    </fieldset>
  </section>;
}
