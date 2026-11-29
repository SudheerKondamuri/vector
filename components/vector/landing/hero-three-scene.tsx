'use client';

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SOCKET_OFFSET, SOCKET_OUTLINE, insetSocketOutline } from './hero-object-shape';

export type HeroSceneFrame = { progress: number; compact: number; reducedMotion: boolean };
export type HeroSceneController = { update: (frame: HeroSceneFrame) => void };
type HeroThreeSceneProps = { onFailure?: () => void; onReady?: (controller: HeroSceneController) => void };
type Point = { x: number; y: number };

const PAPER_ATTACHED = new THREE.Vector3(2.85, 0.42, 0.24);
const PAPER_LIFTED = new THREE.Vector3(1.45, 1.65, 0.4);
const PAPER_BESIDE = new THREE.Vector3(2.1, 0.715, 0.68);
const PAPER_DEPARTED = new THREE.Vector3(4.6, 1.3, 0.2);
const AGENT_DEPARTED = new THREE.Vector3(-3.9, 2.4, -0.9);
const AGENT_ARRIVING = new THREE.Vector3(-3.25, 1.3, 0);
const easeBetween = (value: number, start: number, end: number) => {
  const amount = THREE.MathUtils.clamp((value - start) / (end - start), 0, 1);
  return amount * amount * (3 - 2 * amount);
};

const LABELS = [
  { id: 'task', text: 'Your task', point: new THREE.Vector3(-2.8, 0.66, 1.1) },
  { id: 'work', text: "Agent's work", point: new THREE.Vector3(-0.98 + SOCKET_OFFSET[0], 0.743, -0.89 - SOCKET_OFFSET[1]) },
  { id: 'evidence', text: 'Evidence attached', point: new THREE.Vector3(4.242, 0.431, 1.214) },
] as const;

const POSE_DESCRIPTIONS = [
  'Illustrative Vector task: a charcoal task boundary holds a purple agent artifact, with its pale evidence sheet attached.',
  'Illustrative committed task: the same stepped socket is empty before external agent work arrives.',
  'Illustrative external agent work: a purple artifact approaches the committed task boundary.',
  'Illustrative inspectable evidence: a pale check sheet lifts above the artifact, with two ties showing their attachment.',
  'Illustrative human review: a small brass clasp closes over the artifact while its evidence remains beside it.',
  'Illustrative resolved task record: the artifact is seated, evidence remains attached and the human review clasp is closed.',
] as const;

function canvasTexture(width: number, height = width) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas textures are unavailable.');
  return { canvas, context };
}

function engravedTextures() {
  const size = 1536;
  const color = canvasTexture(size);
  const bump = canvasTexture(size);
  const roughness = canvasTexture(size);
  let seed = 197;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (const [surface, base, variation] of [[color, 231, 32], [bump, 137, 38], [roughness, 238, 15]] as const) {
    const grain = surface.context.createImageData(size, size);
    for (let index = 0; index < grain.data.length; index += 4) {
      const shade = base + Math.floor((random() - 0.5) * variation);
      grain.data[index] = shade;
      grain.data[index + 1] = shade;
      grain.data[index + 2] = shade;
      grain.data[index + 3] = 255;
    }
    surface.context.putImageData(grain, 0, 0);
  }
  for (let speck = 0; speck < 68000; speck += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 1 + random() * 1.4;
    color.context.fillStyle = random() > 0.4 ? 'rgba(38,40,39,0.055)' : 'rgba(255,255,255,0.14)';
    color.context.fillRect(x, y, radius, radius);
  }
  const stroke = (context: CanvasRenderingContext2D, x: number, y: number, length: number, shade: string, width: number) => {
    context.strokeStyle = shade;
    context.lineWidth = width;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + length, y);
    context.stroke();
  };
  for (let row = 0; row < 151; row += 1) {
    if (random() < 0.08) continue;
    const y = row * 10.2 + random() * 2.8;
    const cuts = 4 + Math.floor(random() * 4);
    const cell = size / cuts;
    for (let cut = 0; cut < cuts; cut += 1) {
      const length = 20 + random() * 100;
      const x = cell * cut + 12 + random() * Math.max(1, cell - length - 35);
      const strength = 0.22 + random() * 0.1;
      stroke(color.context, x, y, length, `rgba(42,44,43,${strength})`, 1.95);
      stroke(color.context, x + 1, y + 1.5, length - 2, 'rgba(255,255,255,0.78)', 0.8);
      stroke(bump.context, x, y, length, '#494949', 2.1);
      stroke(bump.context, x + 1, y + 1.5, length - 2, '#bababa', 0.8);
      stroke(roughness.context, x, y, length, '#b8b8b8', 2.4);
    }
  }
  const makeTexture = (canvas: HTMLCanvasElement, isColor = false) => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(0.18, 0.18);
    texture.anisotropy = 8;
    if (isColor) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  return { color: makeTexture(color.canvas, true), bump: makeTexture(bump.canvas), roughness: makeTexture(roughness.canvas) };
}

function evidenceTexture() {
  const { canvas, context } = canvasTexture(1200, 760);
  context.fillStyle = '#eae8dc';
  context.fillRect(0, 0, 1200, 760);
  context.strokeStyle = '#242628';
  context.lineWidth = 9;
  for (let row = 0; row < 4; row += 1) {
    const y = 150 + row * 145;
    context.beginPath();
    context.arc(835, y, 40, 0, Math.PI * 2);
    context.stroke();
    context.beginPath();
    context.moveTo(813, y);
    context.lineTo(830, y + 16);
    context.lineTo(859, y - 19);
    context.stroke();
    context.strokeStyle = '#55585a';
    context.lineWidth = 6.5;
    context.beginPath();
    context.moveTo(900, y - 9);
    context.lineTo(1130 - row * 12, y - 9);
    context.moveTo(900, y + 14);
    context.lineTo(1060 - row * 16, y + 14);
    context.stroke();
    context.strokeStyle = '#242628';
    context.lineWidth = 9;
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function shadowTexture() {
  const { canvas, context } = canvasTexture(256);
  const gradient = context.createRadialGradient(128, 128, 10, 128, 128, 125);
  gradient.addColorStop(0, 'rgba(33,34,35,0.32)');
  gradient.addColorStop(0.48, 'rgba(33,34,35,0.17)');
  gradient.addColorStop(1, 'rgba(33,34,35,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(canvas);
}

function outlineShape(points: ReadonlyArray<readonly [number, number]>) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], index) => index ? shape.lineTo(x, y) : shape.moveTo(x, y));
  shape.closePath();
  return shape;
}

function slabShape(withSocket: boolean) {
  const shape = outlineShape([[-2.8, -1.85], [2.8, -1.85], [2.8, 1.85], [-2.8, 1.85]]);
  if (withSocket) {
    const hole = new THREE.Path();
    [...SOCKET_OUTLINE].reverse().forEach(([x, y], index) => {
      const px = x + SOCKET_OFFSET[0];
      const py = y + SOCKET_OFFSET[1];
      if (index) hole.lineTo(px, py);
      else hole.moveTo(px, py);
    });
    hole.closePath();
    shape.holes.push(hole);
  }
  return shape;
}

function layerGeometry(shape: THREE.Shape, depth: number, bevel: number) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    steps: 1,
    curveSegments: 1,
  });
  geometry.rotateX(-Math.PI / 2);
  geometry.computeVertexNormals();
  return geometry;
}

export default function HeroThreeScene({ onFailure, onReady }: HeroThreeSceneProps) {
  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const leaderRefs = useRef<Array<SVGPolylineElement | null>>([]);
  const dotRefs = useRef<Array<SVGCircleElement | null>>([]);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return;
    let renderer: THREE.WebGLRenderer | undefined;
    let frame = 0;
    let disposed = false;
    let cleanup = () => {};
    const fail = () => {
      if (!disposed) onFailure?.();
    };

    try {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      let sceneFrame: HeroSceneFrame = { progress: 0, compact: 0, reducedMotion: reducedMotion.matches };
      let announcedReady = false;
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
      const webgl = renderer;
      webgl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      webgl.setClearColor(0xefeee8, 0);
      webgl.outputColorSpace = THREE.SRGBColorSpace;
      webgl.toneMapping = THREE.ACESFilmicToneMapping;
      webgl.toneMappingExposure = 1;
      webgl.shadowMap.enabled = true;
      webgl.shadowMap.type = THREE.VSMShadowMap;
      webgl.shadowMap.autoUpdate = false;
      webgl.shadowMap.needsUpdate = true;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
      const room = new RoomEnvironment();
      const pmrem = new THREE.PMREMGenerator(webgl);
      const environment = pmrem.fromScene(room, 0.04);
      scene.environment = environment.texture;
      scene.environmentIntensity = 0.3;
      room.dispose();
      pmrem.dispose();

      const engraving = engravedTextures();
      const paperTexture = evidenceTexture();
      const blobTexture = shadowTexture();
      const charcoal = new THREE.MeshStandardMaterial({
        color: '#343536', roughness: 0.88, metalness: 0.07,
        map: engraving.color, bumpMap: engraving.bump, bumpScale: 0.024, roughnessMap: engraving.roughness,
      });
      const charcoalEdge = charcoal.clone();
      charcoalEdge.color.set('#404244');
      const purple = new THREE.MeshStandardMaterial({
        color: '#7c608b', roughness: 0.86, metalness: 0.05,
        map: engraving.color, bumpMap: engraving.bump, bumpScale: 0.019, roughnessMap: engraving.roughness,
        transparent: true,
      });
      const purpleEdge = purple.clone();
      purpleEdge.color.set('#6c507b');
      const paperMaterial = new THREE.MeshStandardMaterial({ color: '#eceadd', roughness: 0.9, metalness: 0, transparent: true });
      const paperTop = new THREE.MeshStandardMaterial({ map: paperTexture, roughness: 0.94, metalness: 0, transparent: true });

      const artifact = new THREE.Group();
      scene.add(artifact);
      const baseGeometry = layerGeometry(slabShape(false), 0.053, 0.006);
      const socketGeometry = layerGeometry(slabShape(true), 0.053, 0.006);
      for (let index = 0; index < 9; index += 1) {
        const slab = new THREE.Mesh(index < 3 ? baseGeometry : socketGeometry, [charcoal, charcoalEdge]);
        slab.position.y = 0.045 + index * 0.071;
        slab.castShadow = slab.receiveShadow = true;
        artifact.add(slab);
      }
      const rimShape = outlineShape(insetSocketOutline(-0.016).map(([x, y]): [number, number] => [x + SOCKET_OFFSET[0], y + SOCKET_OFFSET[1]]));
      const rimHole = new THREE.Path();
      [...SOCKET_OUTLINE].reverse().forEach(([x, y], index) => {
        if (index) rimHole.lineTo(x + SOCKET_OFFSET[0], y + SOCKET_OFFSET[1]);
        else rimHole.moveTo(x + SOCKET_OFFSET[0], y + SOCKET_OFFSET[1]);
      });
      rimHole.closePath();
      rimShape.holes.push(rimHole);
      const rimGeometry = new THREE.ShapeGeometry(rimShape);
      rimGeometry.rotateX(-Math.PI / 2);
      const rimMaterial = new THREE.MeshStandardMaterial({ color: '#505256', roughness: 0.84, metalness: 0.1 });
      const rim = new THREE.Mesh(rimGeometry, rimMaterial);
      rim.position.y = 0.673;
      artifact.add(rim);
      const agentGeometry = layerGeometry(outlineShape(insetSocketOutline(0.06).map(([x, y]): [number, number] => [x + SOCKET_OFFSET[0], y + SOCKET_OFFSET[1]])), 0.054, 0.006);
      const agent = new THREE.Group();
      artifact.add(agent);
      for (let index = 0; index < 7; index += 1) {
        const layer = new THREE.Mesh(agentGeometry, [purple, purpleEdge]);
        layer.position.y = 0.255 + index * 0.071;
        layer.castShadow = layer.receiveShadow = true;
        agent.add(layer);
      }

      const paperGeometry = new THREE.BoxGeometry(2.85, 0.018, 1.85);
      const paper = new THREE.Mesh(paperGeometry, [paperMaterial, paperMaterial, paperTop, paperMaterial, paperMaterial, paperMaterial]);
      paper.position.copy(PAPER_ATTACHED);
      paper.rotation.y = -0.035;
      paper.castShadow = true;
      paper.receiveShadow = false;
      artifact.add(paper);

      const brass = new THREE.MeshStandardMaterial({ color: '#9c7944', roughness: 0.48, metalness: 0.58, transparent: true });
      const clasp = new THREE.Group();
      clasp.position.set(0.95, 0.672, 0.46);
      artifact.add(clasp);
      const postGeometry = new THREE.BoxGeometry(0.075, 0.1, 0.17);
      for (const x of [-0.245, 0.245]) {
        const post = new THREE.Mesh(postGeometry, brass);
        post.position.set(x, 0.05, 0);
        post.castShadow = true;
        clasp.add(post);
      }
      const claspHinge = new THREE.Group();
      claspHinge.position.y = 0.103;
      clasp.add(claspHinge);
      const pinGeometry = new THREE.CylinderGeometry(0.043, 0.043, 0.56, 20);
      const pin = new THREE.Mesh(pinGeometry, brass);
      pin.rotation.z = Math.PI / 2;
      claspHinge.add(pin);
      const latchGeometry = new THREE.BoxGeometry(0.38, 0.055, 0.47);
      const latch = new THREE.Mesh(latchGeometry, brass);
      latch.position.z = -0.205;
      latch.castShadow = latch.receiveShadow = true;
      claspHinge.add(latch);

      const tieMaterial = new THREE.LineDashedMaterial({ color: '#868b8e', transparent: true, opacity: 0, dashSize: 0.065, gapSize: 0.075 });
      const ties = [0, 1].map(() => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
        const tie = new THREE.Line(geometry, tieMaterial);
        tie.frustumCulled = false;
        scene.add(tie);
        return tie;
      });

      const key = new THREE.SpotLight('#fffaf4', 250, 40, Math.PI * 0.24, 0.65, 2);
      key.position.set(-6.5, 5.8, 7);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.near = 0.5;
      key.shadow.camera.far = 24;
      key.shadow.normalBias = 0.02;
      key.shadow.bias = -0.00015;
      key.shadow.radius = 6;
      key.shadow.blurSamples = 12;
      scene.add(key, key.target, new THREE.HemisphereLight('#e7e8ea', '#adb0b4', 1.25));
      const blobGeometry = new THREE.PlaneGeometry(8, 5.9);
      const blobMaterial = new THREE.MeshBasicMaterial({ map: blobTexture, transparent: true, depthWrite: false, opacity: 0.82 });
      const blob = new THREE.Mesh(blobGeometry, blobMaterial);
      blob.rotation.x = -Math.PI / 2;
      blob.position.set(0.2, 0.002, 0.18);
      scene.add(blob);

      const bounds = new THREE.Box3().setFromObject(artifact);
      const assembledCenter = bounds.getCenter(new THREE.Vector3());
      paper.position.copy(PAPER_LIFTED);
      paper.rotation.set(0.03, -0.1, -0.06);
      const liftedBounds = new THREE.Box3().setFromObject(paper);
      paper.position.copy(PAPER_ATTACHED);
      paper.rotation.set(0, -0.035, 0);
      clasp.visible = false;
      const corners: THREE.Vector3[] = [];
      for (const envelope of [bounds, liftedBounds]) {
        for (const x of [envelope.min.x, envelope.max.x]) {
          for (const y of [envelope.min.y, envelope.max.y]) {
            for (const z of [envelope.min.z, envelope.max.z]) corners.push(new THREE.Vector3(x, y, z));
          }
        }
      }
      const assembledCorners = corners.slice(0, 8);
      const center = assembledCenter;
      const direction = new THREE.Vector3(7, 8.6, 11).normalize();
      const baseCamera = new THREE.Vector3();
      const projected = new THREE.Vector3();
      const pointer = new THREE.Vector2();
      const targetPointer = new THREE.Vector2();
      const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
      let width = 1;
      let height = 1;
      let mobile = false;
      let rectLeft = 0;
      let rectTop = 0;
      let labelWidths = [70, 91, 121];
      let lastProgress = Number.NaN;
      let lastCompact = Number.NaN;
      let framingDirty = true;
      const anchor = new THREE.Vector3();
      const tieStart = new THREE.Vector3();
      const tieEnd = new THREE.Vector3();

      const setOpacity = (materials: THREE.Material[], opacity: number) => {
        materials.forEach((material) => { material.opacity = opacity; });
      };

      const updateModel = (progress: number) => {
        let agentOpacity = 1;
        let paperOpacity = 1;
        agent.rotation.set(0, 0, 0);
        if (progress <= 1) {
          const departure = easeBetween(progress, 0.18, 0.96);
          agent.position.copy(AGENT_DEPARTED).multiplyScalar(departure);
          agent.rotation.y = -0.16 * departure;
          agent.rotation.z = -0.06 * departure;
          agentOpacity = 1 - easeBetween(progress, 0.52, 0.98);
        } else if (progress < 2) {
          const arrival = easeBetween(progress, 1, 2);
          agent.position.copy(AGENT_DEPARTED).lerp(AGENT_ARRIVING, arrival);
          agent.rotation.y = -0.16;
          agent.rotation.z = -0.06;
          agentOpacity = easeBetween(progress, 1.14, 1.76);
        } else {
          const seating = easeBetween(progress, 2, 2.65);
          agent.position.copy(AGENT_ARRIVING).multiplyScalar(1 - seating);
          agent.rotation.y = -0.16 * (1 - seating);
          agent.rotation.z = -0.06 * (1 - seating);
        }
        agent.visible = agentOpacity > 0.001;
        setOpacity([purple, purpleEdge], agentOpacity);

        if (progress <= 1) {
          const departure = easeBetween(progress, 0.12, 0.86);
          paper.position.copy(PAPER_ATTACHED).lerp(PAPER_DEPARTED, departure);
          paper.rotation.set(0, -0.035, -0.07 * departure);
          paperOpacity = 1 - departure;
        } else if (progress < 2.65) {
          paper.position.copy(PAPER_ATTACHED);
          paper.rotation.set(0, -0.035, 0);
          paperOpacity = 0;
        } else if (progress <= 3) {
          const lift = easeBetween(progress, 2.65, 3);
          paper.position.copy(PAPER_ATTACHED).lerp(PAPER_LIFTED, lift);
          paper.rotation.set(0.03 * lift, THREE.MathUtils.lerp(-0.035, -0.1, lift), -0.06 * lift);
          paperOpacity = easeBetween(progress, 2.65, 2.92);
        } else if (progress <= 4) {
          const returnToWork = easeBetween(progress, 3.15, 3.95);
          paper.position.copy(PAPER_LIFTED).lerp(PAPER_BESIDE, returnToWork);
          paper.rotation.set(0.03 * (1 - returnToWork), THREE.MathUtils.lerp(-0.1, -0.035, returnToWork), -0.06 * (1 - returnToWork));
        } else {
          paper.position.copy(PAPER_BESIDE).lerp(PAPER_ATTACHED, easeBetween(progress, 4.15, 4.95));
          paper.rotation.set(0, -0.035, 0);
        }
        paper.visible = paperOpacity > 0.001;
        setOpacity([paperMaterial, paperTop], paperOpacity);

        const decision = easeBetween(progress, 3.25, 3.7);
        clasp.visible = decision > 0.001;
        brass.opacity = decision;
        claspHinge.rotation.x = 0.95 * (1 - easeBetween(progress, 3.48, 4));
        artifact.updateMatrixWorld(true);
        tieMaterial.opacity = 0.5 * easeBetween(progress, 2.72, 3) * (1 - easeBetween(progress, 3.12, 3.75));
        ties.forEach((tie, index) => {
          tie.visible = tieMaterial.opacity > 0.001;
          tieStart.set(index ? 1.22 : -1.42, 0.745, 0.14);
          agent.localToWorld(tieStart);
          tieEnd.set(index ? 1.1 : -1.1, 0.012, -0.65);
          paper.localToWorld(tieEnd);
          const positions = tie.geometry.getAttribute('position') as THREE.BufferAttribute;
          positions.setXYZ(0, tieStart.x, tieStart.y, tieStart.z);
          positions.setXYZ(1, tieEnd.x, tieEnd.y, tieEnd.z);
          positions.needsUpdate = true;
          tie.computeLineDistances();
        });
        webgl.shadowMap.needsUpdate = true;
      };

      const screenPoint = (point: THREE.Vector3): Point => {
        projected.copy(point).project(camera);
        return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2 };
      };
      const projectedBounds = (points: readonly THREE.Vector3[] = corners) => {
        let left = width;
        let right = 0;
        let top = height;
        let bottom = 0;
        points.forEach((corner) => {
          const point = screenPoint(corner);
          left = Math.min(left, point.x);
          right = Math.max(right, point.x);
          top = Math.min(top, point.y);
          bottom = Math.max(bottom, point.y);
        });
        return { left, right, top, bottom };
      };

      const updateFraming = () => {
        const amount = THREE.MathUtils.clamp(sceneFrame.compact, 0, 1);
        const hero = mobile
          ? { x: 0.05, y: 0.18, width: 0.9, height: 0.62 }
          : { x: 0.08, y: 0.18, width: 0.84, height: 0.65 };
        const compact = mobile
          ? { x: 0.04, y: 0.1, width: 0.92, height: 0.45 }
          : { x: 0.46, y: 0.17, width: 0.5, height: 0.59 };
        const region = {
          x: THREE.MathUtils.lerp(hero.x, compact.x, amount) * width,
          y: THREE.MathUtils.lerp(hero.y, compact.y, amount) * height,
          width: THREE.MathUtils.lerp(hero.width, compact.width, amount) * width,
          height: THREE.MathUtils.lerp(hero.height, compact.height, amount) * height,
        };
        camera.aspect = width / height;
        camera.setViewOffset(width, height, width / 2 - region.x - region.width / 2, height / 2 - region.y - region.height / 2, width, height);
        direction.set(mobile ? 11 : 7, mobile ? 13 : 8.6, mobile ? 7 : 11).normalize();
        let distance = 18;
        for (let iteration = 0; iteration < 6; iteration += 1) {
          camera.position.copy(center).addScaledVector(direction, distance);
          camera.lookAt(center);
          camera.updateMatrixWorld();
          const box = projectedBounds();
          distance *= Math.max((box.right - box.left) / region.width, (box.bottom - box.top) / region.height);
        }
        baseCamera.copy(center).addScaledVector(direction, distance * 1.025);
        framingDirty = false;
        lastCompact = sceneFrame.compact;
      };

      const render = () => {
        frame = 0;
        if (disposed) return;
        const progress = THREE.MathUtils.clamp(sceneFrame.progress, 0, 5);
        if (progress !== lastProgress) {
          updateModel(progress);
          lastProgress = progress;
        }
        if (framingDirty || sceneFrame.compact !== lastCompact) updateFraming();
        if (sceneFrame.reducedMotion) pointer.set(0, 0);
        else pointer.lerp(targetPointer, 0.16);
        camera.position.copy(baseCamera);
        if (finePointer.matches && !sceneFrame.reducedMotion && progress < 0.55) {
          camera.position.x += pointer.x * 0.07;
          camera.position.y += pointer.y * 0.045;
        }
        camera.lookAt(center);
        camera.updateMatrixWorld();
        try {
          webgl.render(scene, camera);
        } catch {
          fail();
          return;
        }
        const object = projectedBounds(assembledCorners);
        const calloutOpacity = 1 - easeBetween(progress, 0, 0.55);
        root.style.setProperty('--hero-callout-opacity', String(calloutOpacity));
        LABELS.forEach((label, index) => {
          const element = labelRefs.current[index];
          const line = leaderRefs.current[index];
          const dot = dotRefs.current[index];
          if (!element || !line || !dot) return;
          if (index === 2) anchor.set(1.425, 0.011, 0.925);
          else anchor.copy(label.point);
          if (index === 1) agent.localToWorld(anchor);
          else if (index === 2) paper.localToWorld(anchor);
          else artifact.localToWorld(anchor);
          const point = screenPoint(anchor);
          const labelWidth = labelWidths[index];
          let x = index === 0 ? object.left - labelWidth - (mobile ? 4 : 24) : index === 1 ? point.x - labelWidth / 2 : object.right - labelWidth + (mobile ? 0 : 32);
          x = Math.max(20, Math.min(width - labelWidth - 20, x));
          const y = index === 0 ? Math.max(35, point.y - (mobile ? 98 : 28)) : index === 1 ? Math.max(35, object.top - (mobile ? 60 : 52)) : Math.min(height - 48, point.y + (mobile ? 74 : 62));
          element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
          element.style.opacity = String(calloutOpacity);
          const end = { x: x + labelWidth / 2, y: index === 2 ? y - 9 : y + 27 };
          const elbow = index === 0
            ? { x: Math.min(point.x - 19, end.x), y: point.y - (mobile ? 20 : 3) }
            : index === 1
              ? { x: point.x, y: end.y + 15 }
              : { x: Math.max(point.x + 17, end.x), y: end.y - 19 };
          line.setAttribute('points', `${point.x},${point.y} ${elbow.x},${elbow.y} ${end.x},${end.y}`);
          line.style.opacity = String(calloutOpacity);
          dot.style.opacity = String(calloutOpacity);
          dot.setAttribute('cx', String(point.x));
          dot.setAttribute('cy', String(point.y));
        });
        root.dataset.threeReady = 'true';
        root.dataset.threeMode = 'webgl';
        root.dataset.scenePose = String(Math.round(progress));
        root.setAttribute('aria-label', POSE_DESCRIPTIONS[Math.round(progress)]);
        if (!sceneFrame.reducedMotion && pointer.distanceTo(targetPointer) > 0.001) frame = window.requestAnimationFrame(render);
        if (!announcedReady) {
          announcedReady = true;
          onReady?.(controller);
        }
      };
      const requestRender = () => {
        if (!frame && !disposed) frame = window.requestAnimationFrame(render);
      };
      const controller: HeroSceneController = {
        update: (nextFrame) => {
          sceneFrame = {
            progress: THREE.MathUtils.clamp(nextFrame.progress, 0, 5),
            compact: THREE.MathUtils.clamp(nextFrame.compact, 0, 1),
            reducedMotion: nextFrame.reducedMotion,
          };
          if (sceneFrame.reducedMotion || sceneFrame.progress >= 0.55) {
            pointer.set(0, 0);
            targetPointer.set(0, 0);
          }
          requestRender();
        },
      };
      const resize = () => {
        const rect = root.getBoundingClientRect();
        width = Math.max(1, rect.width);
        height = Math.max(1, rect.height);
        rectLeft = rect.left;
        rectTop = rect.top;
        mobile = width < 720;
        labelWidths = labelRefs.current.map((element, index) => element?.offsetWidth || labelWidths[index]);
        webgl.setSize(width, height, false);
        framingDirty = true;
        pointer.set(0, 0);
        targetPointer.set(0, 0);
        requestRender();
      };
      const onPointerMove = (event: PointerEvent) => {
        if (!finePointer.matches || sceneFrame.reducedMotion || sceneFrame.progress >= 0.55 || event.pointerType === 'touch') return;
        targetPointer.set(((event.clientX - rectLeft) / width - 0.5) * 2, ((event.clientY - rectTop) / height - 0.5) * 2);
        requestRender();
      };
      const onPointerLeave = () => {
        targetPointer.set(0, 0);
        requestRender();
      };
      const onContextLost = (event: Event) => {
        event.preventDefault();
        fail();
      };
      const onMotionChange = () => {
        sceneFrame.reducedMotion = reducedMotion.matches;
        targetPointer.set(0, 0);
        requestRender();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(root);
      root.addEventListener('pointermove', onPointerMove);
      root.addEventListener('pointerleave', onPointerLeave);
      canvas.addEventListener('webglcontextlost', onContextLost);
      reducedMotion.addEventListener('change', onMotionChange);
      document.fonts.ready.then(() => { if (!disposed) resize(); });
      resize();

      cleanup = () => {
        observer.disconnect();
        root.removeEventListener('pointermove', onPointerMove);
        root.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        reducedMotion.removeEventListener('change', onMotionChange);
        const geometries = new Set<THREE.BufferGeometry>();
        const materials = new Set<THREE.Material>();
        scene.traverse((object) => {
          if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
            geometries.add(object.geometry);
            (Array.isArray(object.material) ? object.material : [object.material]).forEach((material) => materials.add(material));
          }
        });
        geometries.forEach((geometry) => geometry.dispose());
        materials.forEach((material) => material.dispose());
        engraving.color.dispose();
        engraving.bump.dispose();
        engraving.roughness.dispose();
        paperTexture.dispose();
        blobTexture.dispose();
        environment.dispose();
        key.shadow.dispose();
      };
    } catch {
      fail();
    }

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
      cleanup();
      renderer?.dispose();
    };
  }, [onFailure, onReady]);

  return (
    <figure ref={rootRef} className="landing-three-scene" role="img" aria-label="Illustrative Vector task: a charcoal task boundary holds a purple agent artifact, with its pale evidence sheet attached.">
      <canvas ref={canvasRef} className="landing-three-canvas" aria-hidden="true" />
      <svg className="landing-three-leaders" width="100%" height="100%" aria-hidden="true">
        {LABELS.map((label, index) => (
          <g key={label.id} className={`landing-three-leader landing-three-leader--${label.id}`}>
            <polyline ref={(node) => { leaderRefs.current[index] = node; }} fill="none" vectorEffect="non-scaling-stroke" />
            <circle ref={(node) => { dotRefs.current[index] = node; }} r="3" />
          </g>
        ))}
      </svg>
      {LABELS.map((label, index) => (
        <span key={label.id} ref={(node) => { labelRefs.current[index] = node; }} className={`landing-three-label landing-three-label--${label.id}`} aria-hidden="true">{label.text}</span>
      ))}
    </figure>
  );
}
