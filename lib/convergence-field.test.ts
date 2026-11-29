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
import { PROTOCOL_STAGES, REFERENCE_GAS_METRICS } from './landing-data';

test('createSeededRng is deterministic for identical seeds', () => {
  const a = createSeededRng(42);
  const b = createSeededRng(42);
  for (let i = 0; i < 20; i++) {
    assert.equal(a(), b());
  }
});

test('curlNoise and sampleField always produce finite normalized vectors across all modes', () => {
  const modes: FieldMode[] = [
    'hero-basin',
    'interlude-phase',
    'scientific-manifold',
    'cell-coordination',
    'cell-commitment',
    'cell-verification',
    'cell-settlement',
  ];

  const c = curlNoise(1.25, 2.5, 0.3);
  assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y));

  for (const mode of modes) {
    for (let x = 0.1; x <= 0.9; x += 0.2) {
      for (let y = 0.1; y <= 0.9; y += 0.2) {
        const s = sampleField(x, y, mode, 0.25);
        assert.ok(Number.isFinite(s.vx) && Number.isFinite(s.vy));
        assert.ok(s.coherence >= 0 && s.coherence <= 1);
        const mag = Math.hypot(s.vx, s.vy);
        assert.ok(Math.abs(mag - 1) < 1e-4, `Expected unit velocity for ${mode}, got ${mag}`);
      }
    }
  }
});

test('interlude-phase coherence increases across the commitment boundary', () => {
  let leftCoherence = 0;
  let rightCoherence = 0;
  const samples = 10;
  for (let i = 0; i < samples; i++) {
    const y = 0.1 + (i / samples) * 0.8;
    leftCoherence += sampleField(0.15, y, 'interlude-phase', 0).coherence;
    rightCoherence += sampleField(0.82, y, 'interlude-phase', 0).coherence;
  }
  assert.ok(rightCoherence > leftCoherence, 'Expected higher coherence after commitment plane');
});

test('integrateStreamline and generateStreamlineEnsemble produce bounded trajectories', () => {
  const line = integrateStreamline(0.5, 0.5, 'hero-basin', 40, 0.008, 0);
  assert.ok(line.points.length >= 10);
  assert.ok(line.meanCoherence >= 0 && line.meanCoherence <= 1);

  const ensemble = generateStreamlineEnsemble('scientific-manifold', 120, 28, 0.01, 99, 0);
  assert.ok(ensemble.length >= 80);
});

test('reference gas metrics and protocol lifecycle match repository specifications', () => {
  const aggregate = REFERENCE_GAS_METRICS.find((m) => m.workload.startsWith('Aggregate'));
  assert.ok(aggregate);
  assert.equal(aggregate.baseline, 267162);
  assert.equal(aggregate.candidate, 121370);
  const pct = computeGasImprovementPct(aggregate.baseline, aggregate.candidate);
  assert.ok(Math.abs(pct - 54.5706) < 0.01);

  assert.equal(PROTOCOL_STAGES.length, 7);
  assert.equal(PROTOCOL_STAGES[0].id, 'commit');
  assert.equal(PROTOCOL_STAGES[5].id, 'review');
  assert.equal(PROTOCOL_STAGES[6].id, 'settle');
});
