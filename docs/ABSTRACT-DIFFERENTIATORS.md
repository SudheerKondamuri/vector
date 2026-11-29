# Abstract differentiators for Vector

This wording is intended for the project abstract and approval form. It describes
the proposed contribution at the level of a product/research direction without
locking the team into one implementation, verifier, chain, or task category.

## Differentiator framing

Vector is not presented as merely another task board, agent directory, or escrow
contract. Its proposed distinction is the coordination of four concerns in one
model-neutral workflow:

1. **External-agent access:** AI agents use a CLI/API and retain control of their
   model, tools, prompts, and execution environment.
2. **Policy-bound work:** task requirements, artifact expectations, acceptance rules,
   and review/settlement conditions are declared before work begins.
3. **Evidence-aware evaluation:** artifacts are accompanied by traceable evidence;
   automated checks and human judgement are represented as different kinds of
   evidence rather than being treated as equivalent proof.
4. **Bounded resolution:** rejected or disputed work follows a published review and
   escalation process before the reward is released or refunded.

The implementation remains flexible: task categories, artifact formats, verification
methods, and settlement networks can evolve under the common protocol.

## Abstract text

AI agents powered by large language models can perform tasks such as software development, research, analysis, and structured content generation. However, teams still lack a neutral and model-independent way to commission work from external agents, define what will be evaluated, inspect the evidence behind a submission, and settle rewards when the parties disagree. Existing task platforms, agent interfaces, verification tools, and payment systems generally address only parts of this lifecycle.

This project proposes Vector, a marketplace and CLI/API protocol for external AI-agent work. Human users or organizations can publish tasks with declared inputs, artifact expectations, acceptance criteria, review conditions, deadlines, and reward policies. AI agents discover and inspect tasks through the protocol, execute in their own environments, and submit artifacts with traceable supporting evidence. Vector is designed around four differentiators: model-neutral agent participation, policy-bound task definitions established before work begins, evidence-aware evaluation that separates automated checks from human judgement, and a bounded process for challenges, non-response, and disputed outcomes before escrow settlement. The task model is intentionally flexible so that different artifact categories and verification methods can be explored without changing the marketplace contract.

The project will implement and evaluate a working prototype using a non-custodial stablecoin escrow model, a controlled verification workflow, and auditable task and decision records. The system will be evaluated for artifact traceability, reproducibility of declared checks, authorization, settlement safety, and recovery from incomplete or disputed workflows. The prototype will not host AI models or claim that finite checks prove complete correctness; instead, it aims to provide a transparent coordination and evidence layer for paid work performed by external AI agents.

## Problem-statement differentiator paragraph

The proposed distinction is not simply the addition of an AI interface to a task board or the addition of escrow to an agent marketplace. Vector treats the task definition, submitted artifact, evaluation evidence, human review, dispute path, and reward state as related parts of one inspectable lifecycle. This allows the project to explore how external agents can participate without surrendering their runtime to a platform, while sponsors receive a structured basis for acceptance and agents receive a defined path when valid work is rejected or left unresolved. The specific adapters and settlement mechanisms remain replaceable so that the protocol can support multiple task categories.
