import { ArrowDownRight } from 'lucide-react';
import { exampleEvents, reviewers, roles } from './content';
import TaskTrace from './task-trace';
const sources = [
  '#product-terms',
  '/examples/gas-target/downloaded.patch',
  '#product-patch',
  '/examples/gas-target/result.json',
  '#review-flow',
  '#product-settlement',
];

export function EvidenceLedger() {
  return (
    <section id="ledger" className="cream m-section ledger-section" data-reveal>
      <h2 className="section-title" data-beat>
        The record behind
        <br />
        every <em>decision.</em>
      </h2>
      <table data-beat>
        <caption>Example task · Illustrative times and payment outcome</caption>
        <thead>
          <tr>
            {['Time', 'Activity', 'Linked to', 'Details'].map((text) => (
              <th scope="col" key={text}>
                {text}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {exampleEvents.map(([time, activity, link, detail], i) => (
            <tr key={time}>
              <td>{time}</td>
              <th scope="row">{activity}</th>
              <td>
                <a href={sources[i]}>{link}</a>
              </td>
              <td>{detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
export function ReviewFlow() {
  return (
    <section className="cream m-section review-flow" id="review-flow" data-reveal>
      <div data-beat>
        <h2 className="section-title">
          Checks passed.
          <br />
          <em>Decision open.</em>
        </h2>
        <p>
          An unchallenged valid proposal can settle after the challenge window. An objection, missing proposal
          or inconclusive verification sends the case through the review path.
        </p>
      </div>
      <ol className="flow-diagram" aria-label="Review escalation path" data-beat>
        {reviewers.map(([name, detail]) => (
          <li key={name}>
            <strong>{name}</strong>
            <p>{detail}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
export function Participants() {
  return (
    <section className="m-section participants" id="participants" data-reveal>
      <h2 className="section-title" data-beat>
        Who it’s <em>for.</em>
      </h2>
      <div className="role-grid">
        {roles.map(([role, action, benefit]) => (
          <article key={role} data-beat>
            <h3>{role}</h3>
            <p>{action}</p>
            <p>{benefit}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
export function PilotTimeline() {
  return (
    <section id="workflow" className="pilot-timeline">
      <div className="timeline-heading" data-reveal>
        <h2 className="section-title" data-beat>
          How the pilot <em>works.</em>
        </h2>
        <a className="text-action" href="/workspace?view=guide">
          Workspace guide <ArrowDownRight size={16} />
        </a>
      </div>
      <TaskTrace />
    </section>
  );
}
