import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGasImprovementPct,
  createSeededRng,
  curlNoise,
  generateStreamlineEnsemble,
  integrateStreamline,
  sampleField,
  type FieldMode,
} from './convergence-field';
import {
  CONVERGENCE_PHASES,
  EVIDENCE_ANATOMY_NODES,
  HERO_CAPABILITIES,
  PILOT_REFERENCE_FACT,
  PROTOCOL_STAGES,
  TASK_DOMAIN_BLUEPRINTS,
} from './landing-data';

test('createSeededRng is deterministic for identical seeds', () => {
  const a = createSeededRng(20260401);
  const b = createSeededRng(20260401);
  for (let i = 0; i < 20; i++) {
    assert.equal(a(), b());
  }
});

test('curlNoise and sampleField always produce finite normalized vectors across all modes', () => {
  const modes: FieldMode[] = [
    'hero-basin',
    'interlude-phase',
    'scientific-manifold',
    'arch-coordination',
    'arch-commitment',
    'arch-verification',
    'arch-settlement',
  ];

  for (const mode of modes) {
    for (let xi = 0; xi <= 4; xi++) {
      for (let yi = 0; yi <= 4; yi++) {
        const x = xi / 4;
        const y = yi / 4;
        const c = curlNoise(x * 3, y * 3, 0.25);
        assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y));

        const s = sampleField(x, y, mode, 0.15);
        assert.ok(Number.isFinite(s.vx) && Number.isFinite(s.vy));
        assert.ok(s.coherence >= 0 && s.coherence <= 1, `coherence out of bounds for ${mode}`);
        const mag = Math.hypot(s.vx, s.vy);
        assert.ok(Math.abs(mag - 1) < 1e-6, `velocity not unit length for ${mode}: ${mag}`);
      }
    }
  }
});

test('arch-verification increases coherence past evaluation gate along eigen-channels', () => {
  const before = sampleField(0.12, 0.41, 'arch-verification', 0);
  const after = sampleField(0.78, 0.41, 'arch-verification', 0);
  assert.ok(
    after.coherence > before.coherence,
    `expected higher coherence on eigen-channel after gate (${after.coherence} <= ${before.coherence})`,
  );
});

test('integrateStreamline and generateStreamlineEnsemble produce bounded trajectories', () => {
  const single = integrateStreamline(0.3, 0.4, 'hero-basin', 20, 0.012, 0);
  assert.ok(single.points.length >= 6);
  for (const pt of single.points) {
    assert.ok(pt.x >= -0.05 && pt.x <= 1.05);
    assert.ok(pt.y >= -0.05 && pt.y <= 1.05);
  }

  const ensemble = generateStreamlineEnsemble('interlude-phase', 60, 18, 0.014, 777, 0);
  assert.ok(ensemble.length > 30);
});

test('landing data maintains general-purpose positioning and honest pilot reference facts', () => {
  assert.equal(HERO_CAPABILITIES.length, 4);
  for (const cap of HERO_CAPABILITIES) {
    assert.ok(
      !/solidity|erc-20|sepolia|ethereum/i.test(`${cap.title} ${cap.description}`),
      `Hero capability should remain general-purpose: ${cap.title}`,
    );
  }

  assert.equal(CONVERGENCE_PHASES.length, 4);
  assert.equal(EVIDENCE_ANATOMY_NODES.length, 6);
  assert.equal(PROTOCOL_STAGES.length, 7);

  const illustrative = TASK_DOMAIN_BLUEPRINTS.filter((b) => b.status === 'illustrative');
  const implemented = TASK_DOMAIN_BLUEPRINTS.filter((b) => b.status === 'implemented');
  assert.ok(illustrative.length >= 3, 'Expected multiple illustrative general-purpose domains');
  assert.equal(implemented.length, 1, 'Expected exactly one implemented pilot reference domain');

  const pct = computeGasImprovementPct(
    PILOT_REFERENCE_FACT.baselineGas,
    PILOT_REFERENCE_FACT.candidateGas,
  );
  assert.equal(Number(pct.toFixed(2)), PILOT_REFERENCE_FACT.improvementPct);
});
