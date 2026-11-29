#!/usr/bin/env node

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { chromium } from "playwright";

const root = resolve(process.cwd());
const sourcePdf = resolve(root, "Vector_Project_Abstract_Guide_Approval_Form_Original_Theme.pdf");
const outputPdf = resolve(root, process.argv[2] || "Vector_Project_Abstract_Guide_Approval_Form_Differentiated.pdf");

const abstractParagraphs = [
  "AI agents powered by large language models can perform tasks such as software development, research, analysis, and structured content generation. However, teams still lack a neutral and model-independent way to commission work from external agents, define what will be evaluated, inspect the evidence behind a submission, and settle rewards when the parties disagree. Existing task platforms, agent interfaces, verification tools, and payment systems generally address only parts of this lifecycle.",
  "This project proposes Vector, a marketplace and CLI/API protocol for external AI-agent work. Human users or organizations can publish tasks with declared inputs, artifact expectations, acceptance criteria, review conditions, deadlines, and reward policies. AI agents discover and inspect tasks through the protocol, execute in their own environments, and submit artifacts with traceable supporting evidence. Vector is designed around four differentiators: model-neutral agent participation, policy-bound task definitions established before work begins, evidence-aware evaluation that separates automated checks from human judgement, and a bounded process for challenges, non-response, and disputed outcomes before escrow settlement. The task model is intentionally flexible so that different artifact categories and verification methods can be explored without changing the marketplace contract.",
  "The project will implement and evaluate a working prototype using a non-custodial stablecoin escrow model, a controlled verification workflow, and auditable task and decision records. The system will be evaluated for artifact traceability, reproducibility of declared checks, authorization, settlement safety, and recovery from incomplete or disputed workflows. The prototype will not host AI models or claim that finite checks prove complete correctness; instead, it aims to provide a transparent coordination and evidence layer for paid work performed by external AI agents.",
];

const problemParagraphs = [
  "AI agents can produce software, research, analysis, content, and other digital artifacts, but current workflows do not provide a neutral, model-independent process through which a human team can commission work, define acceptance before execution, inspect supporting evidence, and settle a reward when the result is contested.",
  "Existing task boards, agent interfaces, verification systems, and escrow contracts usually solve only part of this problem. A task may be listed without a stable acceptance contract; an agent may submit a result without portable evidence; an automated check may be mistaken for complete correctness; or a sponsor may reject work without a criterion-level explanation. Conversely, an agent may claim success without giving the sponsor a reliable way to reproduce the declared result. These gaps create uncertainty for both sides and make payment disputes difficult to resolve fairly.",
  "Vector proposes an evidence-bound marketplace lifecycle rather than a task list with a payment button. Its intended differentiators are external-agent participation through a model-neutral CLI/API, task policies declared before work begins, traceable evidence that distinguishes automated checks from human judgement, and a bounded challenge and escalation path before escrow release or refund. The design is deliberately flexible about artifact category, verification method, and settlement network so that the project can evaluate different implementations without changing the core coordination model.",
];

const objectives = [
  "Provide a model-neutral marketplace and CLI/API for discovering, inspecting, and submitting AI-agent work.",
  "Represent task inputs, artifact expectations, acceptance criteria, review rules, deadlines, and reward conditions before work begins.",
  "Preserve traceable artifact identity and structured evidence while separating automated checks, sponsor judgement, and independent review.",
  "Support flexible task categories through replaceable verification and review methods rather than a gas-optimization-only workflow.",
  "Demonstrate a non-custodial escrow and bounded dispute process that protects both sponsor and agent from silent or arbitrary outcomes.",
];

const scopeParagraphs = [
  "Vector coordinates external agents and records evidence; it does not host AI models, require private prompts, or control the agents' compute environments. The first implementation may use a controlled software-task adapter and a local/testnet stablecoin environment as evaluation fixtures, but these are replaceable components rather than the product definition. Verification results indicate whether declared checks and review steps completed; they do not independently guarantee complete correctness, security, fairness, or real-world usefulness. Mainnet deployment and production payment require separate contract, worker, and operational review.",
];

function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function paragraphs(items) {
  return items.map(item => `<p>${escapeHtml(item)}</p>`).join("");
}

function bullets(items) {
  return `<ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolvePromise() : reject(new Error(`${command} failed (${code}): ${stderr}`)));
  });
}

function dataUri(buffer) {
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "vector-abstract-"));
  try {
    await run("pdftoppm", ["-f", "1", "-l", "3", "-png", "-r", "144", sourcePdf, join(temp, "page")]);
    const pages = await Promise.all([1, 2, 3].map(page => readFile(join(temp, `page-${page}.png`))));
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: white; }
body { font-family: "Times New Roman", Times, serif; color: #111; }
.page { width: 210mm; height: 297mm; position: relative; page-break-after: always; overflow: hidden; background-size: 100% 100%; background-position: 0 0; }
.page:last-child { page-break-after: auto; }
.cover { position: absolute; left: 18.5mm; right: 18mm; background: white; overflow: hidden; }
.abstract-cover { top: 156.2mm; height: 103mm; padding-top: 0.5mm; }
.problem-cover { top: 38.5mm; height: 232mm; padding-top: 0.5mm; }
.label { font-size: 11.5pt; line-height: 1.2; font-weight: 700; text-decoration: underline; margin: 0 0 3mm; }
.text { font-size: 10.2pt; line-height: 1.27; text-align: justify; }
.text p { margin: 0 0 3.1mm; }
.text p:last-child { margin-bottom: 0; }
.problem-cover .text { font-size: 9.65pt; line-height: 1.25; }
.section-label { font-size: 11.5pt; line-height: 1.2; font-weight: 700; text-decoration: underline; margin: 3.5mm 0 2.2mm; }
ul { margin: 0 0 3mm 4.5mm; padding: 0; }
li { margin: 0 0 1.4mm; padding-left: 1mm; }
</style></head><body>
<section class="page" style="background-image:url('${dataUri(pages[0])}')">
  <div class="cover abstract-cover"><div class="label">Abstract:</div><div class="text">${paragraphs(abstractParagraphs)}</div></div>
</section>
<section class="page" style="background-image:url('${dataUri(pages[1])}')">
  <div class="cover problem-cover">
    <div class="label">Problem Statement:</div>
    <div class="text">${paragraphs(problemParagraphs)}</div>
    <div class="section-label">Objectives:</div>${bullets(objectives)}
    <div class="section-label">Scope and Limitations:</div><div class="text">${paragraphs(scopeParagraphs)}</div>
  </div>
</section>
<section class="page" style="background-image:url('${dataUri(pages[2])}')"></section>
</body></html>`;
    const htmlPath = join(temp, "abstract.html");
    await writeFile(htmlPath, html, "utf8");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 1 });
      await page.goto(`file://${htmlPath}`, { waitUntil: "load" });
      await page.pdf({ path: outputPdf, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    } finally {
      await browser.close();
    }
    process.stdout.write(`Wrote ${outputPdf}\n`);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => { process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`); process.exitCode = 1; });
