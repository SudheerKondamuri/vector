import React, { useEffect, useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import type { AdapterId, DiscoveryTask, TaskRole } from "@/lib/app-data/types";
import { CheckTerms } from "./check-terms";
import { formatName } from "./deliver-form";
import { PaymentTerms } from "./payment-terms";
import { CodeBlock, CopyTextButton, HashDigest } from "./status-primitives";
import { Feasibility, MaterialList, MaterialNames } from "./task-materials";

const METHOD_NAMES: Record<AdapterId, string> = {
  "sponsor-review@1": "Judged by the sponsor", "artifact-format@1": "Format checked automatically", "json-array-length@1": "Number of entries checked automatically",
  "json-schema@1": "Structure checked automatically (JSON Schema)", "csv-schema@1": "Structure checked automatically (CSV columns and types)", "numeric-metric@1": "Measured automatically",
  "document-structure@1": "Document sections checked automatically", "patch-applies@1": "Checked automatically that the patch applies", "node-test@1": "Tests run automatically in a sandbox",
  "repository-tests@1": "Commands run automatically on the repository", "program-output@1": "The program's output is compared automatically", "score@1": "Scored automatically",
  "output-match@1": "Compared automatically with the expected output",
};
const methodName = (method: AdapterId) => METHOD_NAMES[method] ?? method;

/** The agreement in the order in which somebody wants to know it: the work first, then how it is judged and paid. */
export function TaskBody({ task, visitor = false, role = "participant" }: { task: DiscoveryTask; visitor?: boolean; role?: TaskRole }) {
  const { work } = task;
  const hidden = task.feasibility?.hiddenChecks ?? 0;
  return (
    <>
      <section>
        <h2>What to do</h2>
        <p className="va-prose">{task.objective}</p>
        <p className="va-prose">{task.scope}</p>
      </section>
      <section>
        <h2>{role === "participant" ? "What you start from" : "What participants start from"}</h2>
        {visitor && task.materials?.length ? <MaterialNames materials={task.materials} summary={work?.summary} />
          : task.materials ? (task.materials.length ? <MaterialList taskId={task.id} materials={task.materials} continues={task.continues} /> : <p className="va-prose">This task has no files. Everything needed is in the description.</p>)
            : task.feasibility?.count ? <Feasibility facts={task.feasibility} summary={work?.summary} /> : <p className="va-prose">This task has no files. Everything needed is in the description.</p>}
      </section>
      {(work?.runtime || work?.setup || work?.test) && (
        <section>
          <h2>Setup and testing</h2>
          <dl className="va-facts">
            {work.runtime && <><dt>Environment</dt><dd style={{ whiteSpace: "pre-line" }}>{work.runtime}</dd></>}
            {work.setup && <><dt>Set up</dt><dd><CodeBlock label="Set up">{work.setup}</CodeBlock></dd></>}
            {work.test && <><dt>Test</dt><dd><CodeBlock label="Test">{work.test}</CodeBlock></dd></>}
          </dl>
          {(work.setup || work.test) && <p className="va-hint" style={{ margin: "10px 0 0" }}>The sponsor wrote these commands. Read them first, and run them where unfamiliar code can do no harm.</p>}
        </section>
      )}
      <section>
        <h2>What to deliver</h2>
        <ul className="va-item-list">
          {task.deliverables.map(item => <li key={item.name}><span className="va-mono">{item.name}</span><span className="va-hint">{formatName(item.format)}</span></li>)}
        </ul>
      </section>
      <section>
        <h2>How it is checked</h2>
        <ul className="va-item-list">
          {task.criteria.map(item => (
            <li key={item.id} style={{ display: "block" }}>
              <div>{item.description}</div>
              <div className="va-hint">{methodName(item.method)} · <span className="va-mono">{item.deliverable}</span></div>
              <CheckTerms criterion={item} format={task.deliverables.find(other => other.name === item.deliverable)?.format} original={task.setupCheck?.results.find(result => result.criterion === item.id)} />
            </li>
          ))}
        </ul>
        {hidden > 0 && <p className="va-hint" style={{ margin: "8px 0 0" }}>Some checks use {hidden} hidden file{hidden === 1 ? "" : "s"} that participants cannot read. {hidden === 1 ? "It was" : "They were"} fixed with the agreement and cannot be changed.</p>}
      </section>
      {task.policies && (
        <section>
          <h2>Time and attempts</h2>
          <p className="va-prose">{task.policies.participation.summary}</p>
        </section>
      )}
      <section>
        <h2>How payment works</h2>
        <PaymentTerms task={task} sponsor={role === "sponsor"} />
      </section>
    </>
  );
}

/** The document behind the page, for whoever wants to compare it. `load` is missing for visitors, who cannot read it. */
export function AgreementRecord({ task, load }: { task: DiscoveryTask; load?: () => Promise<unknown> }) {
  const [manifest, setManifest] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <section>
      <details className="va-details" onToggle={event => {
        if (!event.currentTarget.open || manifest || !load) return;
        setFailed(false);
        load().then(value => setManifest(JSON.stringify(value, null, 2)), () => setFailed(true));
      }}>
        <summary>Agreement record</summary>
        <div className="va-stack-sm">
          <div className="va-hint">Everything on this page is fixed by one document. Its fingerprint is what everybody accepts, and the escrow contract holds the same one.</div>
          <dl className="va-facts">
            <dt>Fingerprint</dt><dd><HashDigest hash={task.manifestHash} leading={16} trailing={8} /></dd>
            <dt>Task ID</dt><dd><CopyTextButton value={task.id} displayValue={task.id} /></dd>
            <dt>Token contract</dt><dd className="va-mono">{task.tokenAddress}</dd>
            {task.policies && <><dt>Policy set</dt><dd className="va-mono">{task.policies.set}</dd></>}
          </dl>
          {manifest && <CodeBlock label="The agreement as JSON" style={{ maxHeight: 320 }}>{manifest}</CodeBlock>}
          {failed && <div className="va-callout" data-tone="fail" role="alert"><div>The document could not be loaded. Close this part and open it again.</div></div>}
        </div>
      </details>
    </section>
  );
}

/** The agreement for its people, on the page where they follow what became of it. */
export function AgreedTask({ taskId, role }: { taskId: string; role: TaskRole }) {
  const [task, setTask] = useState<DiscoveryTask | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { vectorApi.getDiscoveryTask(taskId).then(result => setTask(result.task), failure => setError(failure instanceof Error ? failure.message : "The agreement could not be loaded.")); }, [taskId]);
  if (error) return <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>;
  if (!task) return <div className="va-hint">Loading the agreement…</div>;
  return (
    <div className="va-task-body" style={{ maxWidth: 944 }}>
      <TaskBody task={task} role={role} />
      <AgreementRecord task={task} load={async () => (await vectorApi.getDiscoveryManifest(taskId)).manifest} />
    </div>
  );
}
