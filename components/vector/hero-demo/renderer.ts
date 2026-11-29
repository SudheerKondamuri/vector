/**
 * A small, dependency-free renderer for the landing page's illustrative artifact.
 * The same meshes are used throughout the story. Rendering is driven by the
 * caller's scroll position; this module never starts an animation loop.
 */
export type DemoFrame = {
  progress: number;
  width: number;
  height: number;
  pixelRatio: number;
  region: { x: number; y: number; width: number; height: number };
  pointer: { x: number; y: number };
};

export type ArtifactAnchors = {
  task: { x: number; y: number };
  work: { x: number; y: number };
  evidence: { x: number; y: number };
};

export interface DemoRenderer {
  render(frame: DemoFrame): ArtifactAnchors;
  dispose(): void;
}

type V2 = [number, number];
type V3 = [number, number, number];
type Matrix = Float32Array;
type Mesh = { buffer: WebGLBuffer; count: number };
type Program = {
  program: WebGLProgram;
  position: number;
  normal: number;
  uv: number;
  uniforms: Record<string, WebGLUniformLocation | null>;
};

function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[column * 4 + row] = a[row] * b[column * 4]
        + a[4 + row] * b[column * 4 + 1]
        + a[8 + row] * b[column * 4 + 2]
        + a[12 + row] * b[column * 4 + 3];
    }
  }
  return out;
}

function normalize(v: V3): V3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function lookAt(eye: V3, target: V3): Matrix {
  const z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = normalize(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

function orthographic(width: number, height: number, near: number, far: number): Matrix {
  return new Float32Array([
    2 / width, 0, 0, 0,
    0, 2 / height, 0, 0,
    0, 0, -2 / (far - near), 0,
    0, 0, -(far + near) / (far - near), 1,
  ]);
}

function modelMatrix(position: V3, rotation = 0, tilt = 0): Matrix {
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  return new Float32Array([
    c, 0, -s, 0,
    s * st, ct, c * st, 0,
    s * ct, -st, c * ct, 0,
    position[0], position[1], position[2], 1,
  ]);
}

function pointInside(point: V2, polygon: V2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a[1] > point[1]) !== (b[1] > point[1])
      && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function edgeDistance(point: V2, polygons: V2[][]): number {
  let distance = Infinity;
  for (const polygon of polygons) {
    for (let i = 0; i < polygon.length; i += 1) {
      const a = polygon[i];
      const b = polygon[(i + 1) % polygon.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / (dx * dx + dz * dz)));
      distance = Math.min(distance, Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dz));
    }
  }
  return distance;
}

function triangle(vertices: number[], a: V3, b: V3, c: V3, uvs?: [V2, V2, V2]): void {
  const normal = normalize(cross(
    [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
  ));
  [a, b, c].forEach((vertex, index) => {
    const uv = uvs?.[index] ?? [vertex[0], vertex[2]];
    vertices.push(...vertex, ...normal, ...uv);
  });
}

function quad(vertices: number[], a: V3, b: V3, c: V3, d: V3): void {
  triangle(vertices, a, b, c);
  triangle(vertices, a, c, d);
}

/** Orthogonal outlines tessellate exactly, including the shared stepped socket. */
function laminatedPlate(
  vertices: number[], outer: V2[], hole: V2[] | null, bottom: number, top: number, bevel: number,
): void {
  const polygons = hole ? [outer, hole] : [outer];
  const coordinates = (axis: 0 | 1) => [...new Set(polygons.flatMap((polygon) => polygon.flatMap((point) => [
    point[axis] - bevel, point[axis], point[axis] + bevel,
  ])))].sort((a, b) => a - b);
  const xs = coordinates(0);
  const zs = coordinates(1);
  const filled = (x: number, z: number) => pointInside([x, z], outer) && (!hole || !pointInside([x, z], hole));
  const surface = (x: number, z: number): V3 => [x, top - Math.max(0, bevel - edgeDistance([x, z], polygons)), z];
  for (let i = 0; i < xs.length - 1; i += 1) {
    for (let j = 0; j < zs.length - 1; j += 1) {
      const x0 = xs[i];
      const x1 = xs[i + 1];
      const z0 = zs[j];
      const z1 = zs[j + 1];
      if (!filled((x0 + x1) / 2, (z0 + z1) / 2)) continue;
      const a = surface(x0, z0);
      const b = surface(x0, z1);
      const c = surface(x1, z1);
      const d = surface(x1, z0);
      quad(vertices, a, b, c, d);
      const ab: V3 = [x0, bottom, z0];
      const bb: V3 = [x0, bottom, z1];
      const cb: V3 = [x1, bottom, z1];
      const db: V3 = [x1, bottom, z0];
      quad(vertices, ab, db, cb, bb);
      const epsilon = 0.0001;
      if (!filled(x0 - epsilon, (z0 + z1) / 2)) quad(vertices, ab, bb, b, a);
      if (!filled(x1 + epsilon, (z0 + z1) / 2)) quad(vertices, db, d, c, cb);
      if (!filled((x0 + x1) / 2, z0 - epsilon)) quad(vertices, ab, a, d, db);
      if (!filled((x0 + x1) / 2, z1 + epsilon)) quad(vertices, bb, cb, c, b);
    }
  }
}

const bodyOutline: V2[] = [[-4.4, -2.4], [4.4, -2.4], [4.4, 2.4], [-4.4, 2.4]];

/** The socket and contribution share this stepped boundary, including its notch. */
export const SOCKET_OUTLINE: V2[] = [
  [-0.1, -1.55], [1.35, -1.55], [1.35, -0.94], [2.14, -0.94],
  [2.14, -1.55], [3.45, -1.55], [3.45, 1.4], [0.45, 1.4],
  [0.45, 0.72], [-0.1, 0.72],
];

function insetOutline(outline: V2[], gap: number): V2[] {
  return outline.map((point, index) => {
    const previous = outline[(index + outline.length - 1) % outline.length];
    const next = outline[(index + 1) % outline.length];
    const a = normalize([point[0] - previous[0], 0, point[1] - previous[1]]);
    const b = normalize([next[0] - point[0], 0, next[1] - point[1]]);
    // Intersect the inward offsets of adjacent orthogonal edges. This also
    // preserves concave corners, unlike scaling a second copy of the outline.
    const divisor = 1 + a[0] * b[0] + a[2] * b[2];
    return [point[0] - (a[2] + b[2]) * gap / divisor,
      point[1] + (a[0] + b[0]) * gap / divisor];
  });
}

const insertOutline = insetOutline(SOCKET_OUTLINE, 0.045);

function bodyGeometry(): Float32Array {
  const vertices: number[] = [];
  laminatedPlate(vertices, bodyOutline, null, 0, 0.24, 0.025);
  for (let layer = 0; layer < 11; layer += 1) {
    const bottom = 0.25 + layer * 0.088;
    // Minute variation in the perimeter gives the charcoal its laminated edge.
    const inset = layer % 3 === 0 ? 0.014 : 0;
    const outline = bodyOutline.map(([x, z]): V2 => [x * (1 - inset / 5), z * (1 - inset / 2)]);
    laminatedPlate(vertices, outline, SOCKET_OUTLINE, bottom, bottom + 0.078, 0.012);
  }
  return new Float32Array(vertices);
}

function insertGeometry(): Float32Array {
  const vertices: number[] = [];
  for (let layer = 0; layer < 10; layer += 1) {
    const bottom = 0.28 + layer * 0.14;
    laminatedPlate(vertices, insertOutline, null, bottom, bottom + 0.13, 0.018);
  }
  return new Float32Array(vertices);
}

function paperGeometry(): Float32Array {
  const vertices: number[] = [];
  const point = (u: number, v: number): V3 => [
    (u - 0.5) * 3.1,
    0.022 * Math.sin(u * Math.PI) + 0.055 * Math.pow(v, 6),
    (v - 0.5) * 2.25,
  ];
  const steps = 20;
  for (let i = 0; i < steps; i += 1) {
    for (let j = 0; j < steps; j += 1) {
      const u0 = i / steps;
      const u1 = (i + 1) / steps;
      const v0 = j / steps;
      const v1 = (j + 1) / steps;
      const a = point(u0, v0);
      const b = point(u0, v1);
      const c = point(u1, v1);
      const d = point(u1, v0);
      triangle(vertices, a, b, c, [[u0, v0], [u0, v1], [u1, v1]]);
      triangle(vertices, a, c, d, [[u0, v0], [u1, v1], [u1, v0]]);
    }
  }
  return new Float32Array(vertices);
}

function groundGeometry(): Float32Array {
  const vertices: number[] = [];
  quad(vertices, [-20, -0.035, -20], [-20, -0.035, 20], [20, -0.035, 20], [20, -0.035, -20]);
  return new Float32Array(vertices);
}

function latchGeometry(): Float32Array {
  const vertices: number[] = [];
  laminatedPlate(vertices, [[1.96, -1.83], [2.21, -1.83], [2.21, 1.72], [1.96, 1.72]], null, 1.705, 1.805, 0.025);
  for (const z of [-1.83, 1.51]) {
    laminatedPlate(vertices, [[1.96, z], [2.21, z], [2.21, z + 0.21], [1.96, z + 0.21]], null, 1.19, 1.73, 0.018);
    laminatedPlate(vertices, [[1.78, z - 0.1], [2.39, z - 0.1], [2.39, z + 0.31], [1.78, z + 0.31]], null, 1.21, 1.25, 0.012);
  }
  return new Float32Array(vertices);
}

const vertexSource = `
attribute vec3 a_position;
attribute vec3 a_normal;
attribute vec2 a_uv;
uniform mat4 u_viewProjection;
uniform mat4 u_model;
uniform mat4 u_lightProjection;
varying vec3 v_world;
varying vec3 v_local;
varying vec3 v_normal;
varying vec2 v_uv;
varying vec4 v_shadow;
void main() {
  vec4 world = u_model * vec4(a_position, 1.0);
  v_world = world.xyz;
  v_local = a_position;
  v_normal = mat3(u_model) * a_normal;
  v_uv = a_uv;
  v_shadow = u_lightProjection * world;
  gl_Position = u_viewProjection * world;
}`;

const shadowVertexSource = `
attribute vec3 a_position;
uniform mat4 u_viewProjection;
uniform mat4 u_model;
void main() {
  gl_Position = u_viewProjection * u_model * vec4(a_position, 1.0);
}`;

const shadowFragmentSource = `
precision highp float;
uniform float u_opacity;
float bayerRank(vec2 bits) {
  return mod(2.0 * bits.x + 3.0 * bits.y, 4.0);
}
void main() {
  // Ordered coverage is fixed to shadow texels, so fading parts keep a stable
  // shadow pattern while the camera moves. Full opacity retains every texel.
  vec2 pixel = floor(gl_FragCoord.xy);
  float rank = 16.0 * bayerRank(mod(pixel, 2.0))
    + 4.0 * bayerRank(mod(floor(pixel / 2.0), 2.0))
    + bayerRank(mod(floor(pixel / 4.0), 2.0));
  if (u_opacity < (rank + 0.5) / 64.0) discard;
  vec4 encoded = fract(gl_FragCoord.z * vec4(16777216.0, 65536.0, 256.0, 1.0));
  encoded -= encoded.xxyz * vec4(0.0, 0.00390625, 0.00390625, 0.00390625);
  gl_FragColor = encoded;
}`;

function fragmentSource(derivatives: boolean): string {
  return `${derivatives ? '#extension GL_OES_standard_derivatives : enable' : ''}
precision highp float;
uniform sampler2D u_shadowMap;
uniform vec3 u_eye;
uniform float u_material;
uniform float u_opacity;
varying vec3 v_world;
varying vec3 v_local;
varying vec3 v_normal;
varying vec2 v_uv;
varying vec4 v_shadow;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0)), f.x), f.y);
}
float line(vec2 p, vec2 a, vec2 b, float width, float aa) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return 1.0 - smoothstep(width, width + aa, length(pa - ba * h));
}
float shadowDepth(vec2 uv) {
  return dot(texture2D(u_shadowMap, uv), vec4(0.000000059604645, 0.000015258789, 0.00390625, 1.0));
}
float visibility(vec3 normal) {
  vec3 p = v_shadow.xyz / v_shadow.w * 0.5 + 0.5;
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) return 1.0;
  float bias = 0.00045 + 0.0010 * (1.0 - max(dot(normal, normalize(vec3(-5.0, 12.0, 7.0))), 0.0));
  float radius = 1.35;
  float sum = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      vec2 offset = vec2(float(x), float(y)) * radius / 1024.0;
      sum += step(p.z - bias, shadowDepth(p.xy + offset));
    }
  }
  return sum / 9.0;
}
void main() {
  vec3 normal = normalize(v_normal);
  if (!gl_FrontFacing) normal = -normal;
  if (u_material > 3.5) {
    // A continuous penumbra under the slab avoids discrete shadow-map taps on
    // the large floor. Actual shadow mapping is retained between components.
    vec2 footprint = abs(v_local.xz - vec2(0.20, -0.28)) - vec2(4.34, 2.32);
    float edgeDistance = length(max(footprint, 0.0)) + min(max(footprint.x, footprint.y), 0.0) - 0.08;
    float contact = (1.0 - smoothstep(-0.15, 0.56, edgeDistance)) * 0.16;
    float broadContact = exp(-pow(v_local.x / 4.45, 2.0) - pow(v_local.z / 2.48, 2.0)) * 0.065;
    float alpha = (contact + broadContact) * u_opacity;
    gl_FragColor = vec4(vec3(0.0), alpha);
    return;
  }
  float shadow = visibility(normal);
  if (u_material < 1.5 && normal.y > 0.65) {
    vec2 grainPoint = v_local.xz * 19.0;
    vec2 bump = vec2(noise(grainPoint + vec2(0.09, 0.0)) - noise(grainPoint - vec2(0.09, 0.0)),
      noise(grainPoint + vec2(0.0, 0.09)) - noise(grainPoint - vec2(0.0, 0.09)));
    normal = normalize(normal + vec3(bump.x, 0.0, bump.y) * 0.40);
  }

  float fine = noise(v_local.xz * 155.0);
  float grain = noise(v_local.xz * 38.0);
  float broad = noise(v_local.xz * 3.0);
  vec3 base;
  if (u_material < 1.5) {
    base = u_material < 0.5 ? vec3(0.039, 0.040, 0.039) : vec3(0.157, 0.083, 0.195);
    base *= 0.65 + fine * 0.21 + grain * 0.29 + broad * 0.18;
    if (normal.y > 0.65) {
      float row = floor((v_local.z + 2.4) * 7.0);
      vec2 q = vec2((v_local.x + 4.4) * 0.43 + hash(vec2(row, 5.0)) * 3.0,
        (v_local.z + 2.4) * 7.0);
      vec2 cell = floor(q);
      vec2 f = fract(q);
      float start = 0.03 + hash(cell + 0.2) * 0.22;
      float end = 0.38 + hash(cell + 9.2) * 0.57;
      float aa = ${derivatives ? 'max(fwidth(q.y) * 0.65, 0.007)' : '0.025'};
      float stroke = (1.0 - smoothstep(0.024, 0.024 + aa, abs(f.y - 0.50)));
      stroke *= smoothstep(start, start + 0.012, f.x) * (1.0 - smoothstep(end, end + 0.012, f.x));
      stroke *= step(0.12, hash(cell + 3.0));
      stroke *= smoothstep(0.10, 0.15, fract(q.x * 10.0 + hash(cell + 8.0) * 3.0));
      float incision = (1.0 - smoothstep(0.036, 0.036 + aa, abs(f.y - 0.57))) * step(start, f.x) * step(f.x, end);
      base *= 1.0 - incision * 0.36;
      base += stroke * (u_material < 0.5 ? vec3(0.082, 0.084, 0.081) : vec3(0.085, 0.072, 0.10));
      base *= 0.68 + clamp((-v_local.x + v_local.z + 7.0) / 14.0, 0.0, 1.0) * 0.57;
      // Hairline grain runs through the plates without becoming a circuit motif.
      float fibers = pow(noise(vec2(v_local.x * 13.0, v_local.z * 230.0)), 8.0);
      base += fibers * 0.017;
    } else {
      float strata = noise(vec2(v_local.x * 27.0 + v_local.z * 17.0, v_local.y * 310.0));
      base *= 0.57 + strata * 0.31;
    }
  } else if (u_material < 2.5) {
    base = vec3(0.83, 0.815, 0.77) * (0.96 + fine * 0.055);
    vec2 uv = v_uv;
    float aa = ${derivatives ? 'max(fwidth(uv.x), fwidth(uv.y)) * 1.2' : '0.0017'};
    float print = 0.0;
    for (int row = 0; row < 3; row++) {
      float y = 0.29 + float(row) * 0.205;
      vec2 center = vec2(0.19, y);
      float ring = 1.0 - smoothstep(0.0018, 0.0018 + aa, abs(length((uv - center) * vec2(1.0, 0.633)) - 0.021));
      float tick = max(line(uv, center + vec2(-0.009, 0.0), center + vec2(-0.001, 0.01), 0.0016, aa),
        line(uv, center + vec2(-0.001, 0.01), center + vec2(0.010, -0.012), 0.0016, aa));
      print = max(print, max(ring, tick));
      print = max(print, line(uv, vec2(0.30, y), vec2(0.83 - float(row) * 0.035, y), 0.0008, aa) * 0.64);
    }
    vec2 corners = min(uv, 1.0 - uv);
    float corner = step(corners.x, 0.105) * step(corners.y, 0.105);
    float marks = max(1.0 - smoothstep(0.0016, 0.0016 + aa, abs(corners.x - 0.075)),
      1.0 - smoothstep(0.0016, 0.0016 + aa, abs(corners.y - 0.075)));
    print = max(print, corner * marks);
    base = mix(base, vec3(0.065, 0.067, 0.061), print);
  } else {
    base = vec3(0.31, 0.205, 0.091) * (0.96 + fine * 0.05);
  }

  vec3 light = normalize(vec3(-5.0, 12.0, 7.0));
  vec3 fill = normalize(vec3(6.0, 3.0, -8.0));
  vec3 view = normalize(u_eye - v_world);
  float diffuse = max(dot(normal, light), 0.0);
  float fillLight = max(dot(normal, fill), 0.0);
  float environment = 0.39 + max(normal.y, 0.0) * 0.15;
  float illumination = environment + diffuse * 0.69 * mix(0.23, 1.0, shadow) + fillLight * 0.15;
  float specular = pow(max(dot(normal, normalize(light + view)), 0.0), 28.0) * (u_material > 2.5 ? 0.07 : 0.012) * shadow;
  float edge = pow(1.0 - max(dot(normal, view), 0.0), 4.0) * 0.008;
  vec3 color = base * illumination + specular + edge;
  color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
  gl_FragColor = vec4(color * u_opacity, u_opacity);
}`;
}

function smooth(t: number): number {
  const bounded = Math.max(0, Math.min(1, t));
  return bounded * bounded * (3 - 2 * bounded);
}

function interpolate(values: number[], progress: number): number {
  const index = Math.min(values.length - 2, Math.floor(progress));
  const t = smooth(progress - index);
  return values[index] + (values[index + 1] - values[index]) * t;
}

function transform(point: V3, matrix: Matrix): V3 {
  return [
    matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12],
    matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13],
    matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14],
  ];
}

function pose(progress: number) {
  return {
    insert: modelMatrix([
      interpolate([0, -1.0, -4.5, 0, 0, 0], progress),
      interpolate([0, 1.4, 1.1, 0, 0, 0], progress),
      interpolate([0, 0, 0.3, 0, 0, 0], progress),
    ], interpolate([0, -0.06, -0.10, 0, 0, 0], progress)),
    paper: modelMatrix([
      interpolate([3.55, 3.55, 3.55, 1.3, -2.3, 3.55], progress),
      interpolate([1.73, 2.0, 2.0, 3.35, 1.27, 1.73], progress),
      interpolate([-0.1, -0.1, -0.1, 0.15, -0.1, -0.1], progress),
    ], interpolate([-0.035, -0.035, -0.035, 0.035, -0.055, -0.035], progress),
    interpolate([0.012, 0.012, 0.012, -0.025, 0.012, 0.012], progress)),
    latch: modelMatrix([0, interpolate([1.5, 1.5, 1.5, 1.5, 0, 0], progress), 0]),
    insertOpacity: interpolate([1, 0, 1, 1, 1, 1], progress),
    paperOpacity: interpolate([1, 0, 0, 1, 1, 1], progress),
    latchOpacity: interpolate([0, 0, 0, 0, 1, 1], progress),
  };
}

function corners(minimum: V3, maximum: V3): V3[] {
  return [minimum[0], maximum[0]].flatMap((x) =>
    [minimum[1], maximum[1]].flatMap((y) =>
      [minimum[2], maximum[2]].map((z): V3 => [x, y, z])));
}

export function createDemoRenderer(canvas: HTMLCanvasElement): DemoRenderer | null {
  const gl = canvas.getContext('webgl', {
    alpha: true, antialias: true, premultipliedAlpha: true,
    preserveDrawingBuffer: false, powerPreference: 'low-power',
  });
  if (!gl) return null;

  const buffers: WebGLBuffer[] = [];
  const programs: WebGLProgram[] = [];
  const shaders: WebGLShader[] = [];
  let shadowTexture: WebGLTexture | null = null;
  let shadowFramebuffer: WebGLFramebuffer | null = null;
  let shadowDepthBuffer: WebGLRenderbuffer | null = null;
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    buffers.forEach((buffer) => gl.deleteBuffer(buffer));
    programs.forEach((program) => gl.deleteProgram(program));
    shaders.forEach((shader) => gl.deleteShader(shader));
    if (shadowTexture) gl.deleteTexture(shadowTexture);
    if (shadowFramebuffer) gl.deleteFramebuffer(shadowFramebuffer);
    if (shadowDepthBuffer) gl.deleteRenderbuffer(shadowDepthBuffer);
  };

  try {
    const compile = (source: string, type: number): WebGLShader => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Shader allocation failed');
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Shader compilation failed');
      return shader;
    };
    const program = (vertex: string, fragment: string, uniformNames: string[]): Program => {
      const result = gl.createProgram();
      if (!result) throw new Error('Program allocation failed');
      programs.push(result);
      gl.attachShader(result, compile(vertex, gl.VERTEX_SHADER));
      gl.attachShader(result, compile(fragment, gl.FRAGMENT_SHADER));
      gl.linkProgram(result);
      if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error('Program linking failed');
      return {
        program: result,
        position: gl.getAttribLocation(result, 'a_position'),
        normal: gl.getAttribLocation(result, 'a_normal'),
        uv: gl.getAttribLocation(result, 'a_uv'),
        uniforms: Object.fromEntries(uniformNames.map((name) => [name, gl.getUniformLocation(result, name)])),
      };
    };
    const materialProgram = program(vertexSource, fragmentSource(Boolean(gl.getExtension('OES_standard_derivatives'))), [
      'u_viewProjection', 'u_model', 'u_lightProjection', 'u_shadowMap', 'u_eye', 'u_material', 'u_opacity',
    ]);
    const depthProgram = program(shadowVertexSource, shadowFragmentSource, ['u_viewProjection', 'u_model', 'u_opacity']);
    const mesh = (data: Float32Array): Mesh => {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('Mesh allocation failed');
      buffers.push(buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return { buffer, count: data.length / 8 };
    };
    const body = mesh(bodyGeometry());
    const insert = mesh(insertGeometry());
    const paper = mesh(paperGeometry());
    const ground = mesh(groundGeometry());
    const latch = mesh(latchGeometry());

    shadowTexture = gl.createTexture();
    shadowFramebuffer = gl.createFramebuffer();
    shadowDepthBuffer = gl.createRenderbuffer();
    if (!shadowTexture || !shadowFramebuffer || !shadowDepthBuffer) throw new Error('Shadow allocation failed');
    gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindRenderbuffer(gl.RENDERBUFFER, shadowDepthBuffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, 1024, 1024);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFramebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shadowTexture, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, shadowDepthBuffer);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Shadow framebuffer unavailable');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const lightProjection = multiply(orthographic(19, 19, 0.1, 36), lookAt([-5, 12, 7], [0, 0, 0]));
    const eye: V3 = [-7.8, 10.8, 14];
    const camera = lookAt(eye, [0, 0.6, 0]);

    const draw = (active: Program, geometry: Mesh, model: Matrix, material = 0, opacity = 1) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry.buffer);
      gl.enableVertexAttribArray(active.position);
      gl.vertexAttribPointer(active.position, 3, gl.FLOAT, false, 32, 0);
      if (active.normal >= 0) {
        gl.enableVertexAttribArray(active.normal);
        gl.vertexAttribPointer(active.normal, 3, gl.FLOAT, false, 32, 12);
      }
      if (active.uv >= 0) {
        gl.enableVertexAttribArray(active.uv);
        gl.vertexAttribPointer(active.uv, 2, gl.FLOAT, false, 32, 24);
      }
      gl.uniformMatrix4fv(active.uniforms.u_model, false, model);
      gl.uniform1f(active.uniforms.u_opacity, opacity);
      if ('u_material' in active.uniforms) {
        gl.uniform1f(active.uniforms.u_material, material);
      }
      gl.drawArrays(gl.TRIANGLES, 0, geometry.count);
    };

    // Fit all six poses to one stable camera window. This leaves breathing room
    // without rescaling the slab as the contribution and sheet move around it.
    const bodyCorners = corners([-4.4, -0.18, -2.4], [4.4, 1.22, 2.4]);
    const workCorners = corners([-0.1, 0.28, -1.55], [3.45, 1.67, 1.4]);
    const paperCorners = corners([-1.55, 0, -1.125], [1.55, 0.08, 1.125]);
    const fitPoints: V3[] = bodyCorners.map((point) => transform(point, camera));
    for (let step = 0; step <= 20; step += 1) {
      const state = pose(step / 4);
      if (state.insertOpacity > 0.005) {
        for (const point of workCorners) fitPoints.push(transform(transform(point, state.insert), camera));
      }
      if (state.paperOpacity > 0.005) {
        for (const point of paperCorners) fitPoints.push(transform(transform(point, state.paper), camera));
      }
    }
    const left = Math.min(...fitPoints.map((point) => point[0])) - 0.45;
    const right = Math.max(...fitPoints.map((point) => point[0])) + 0.45;
    const bottom = Math.min(...fitPoints.map((point) => point[1])) - 0.46;
    const top = Math.max(...fitPoints.map((point) => point[1])) + 0.35;
    let anchors: ArtifactAnchors = { task: { x: 0, y: 0 }, work: { x: 0, y: 0 }, evidence: { x: 0, y: 0 } };

    return {
      dispose,
      render({ progress: rawProgress, width, height, pixelRatio, region, pointer }: DemoFrame) {
        if (disposed || gl.isContextLost() || width <= 0 || height <= 0) return anchors;
        const progress = Math.max(0, Math.min(5, Number.isFinite(rawProgress) ? rawProgress : 0));
        const dpr = Math.max(1, Math.min(1.75, pixelRatio || 1));
        const resolution = Math.min(dpr, 2800 / width, 2000 / height);
        const renderWidth = Math.max(1, Math.round(width * resolution));
        const renderHeight = Math.max(1, Math.round(height * resolution));
        if (canvas.width !== renderWidth || canvas.height !== renderHeight) {
          canvas.width = renderWidth;
          canvas.height = renderHeight;
        }
        const pixelsPerUnit = Math.max(1, Math.min(region.width / (right - left), region.height / (top - bottom))) * 0.94;
        const projection = orthographic(width / pixelsPerUnit, height / pixelsPerUnit, 0.1, 60);
        projection[12] = ((region.x + region.width / 2) / width * 2 - 1) - (left + right) * pixelsPerUnit / width;
        projection[13] = 1 - (region.y + region.height / 2) / height * 2 - (bottom + top) * pixelsPerUnit / height;
        const viewProjection = multiply(projection, camera);
        // The controller supplies an already-smoothed, hero-only pointer value.
        const bodyModel = modelMatrix([0, 0, 0], Math.max(-1, Math.min(1, pointer.x)) * 0.025,
          Math.max(-1, Math.min(1, pointer.y)) * 0.013);
        const state = pose(progress);
        const insertModel = multiply(bodyModel, state.insert);
        const paperModel = multiply(bodyModel, state.paper);
        const latchModel = multiply(bodyModel, state.latch);
        const project = (point: V3, model: Matrix) => {
          const result = transform(transform(point, model), viewProjection);
          return { x: (result[0] + 1) * width / 2, y: (1 - result[1]) * height / 2 };
        };
        anchors = {
          task: project([-2.95, 1.22, 0.6], bodyModel),
          work: project([1.52, 1.67, 0.62], insertModel),
          evidence: project([0.15, 0.05, 0.1], paperModel),
        };

        gl.disable(gl.SCISSOR_TEST);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.BLEND);
        gl.depthMask(true);
        gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFramebuffer);
        gl.viewport(0, 0, 1024, 1024);
        gl.clearColor(1, 1, 1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(depthProgram.program);
        gl.uniformMatrix4fv(depthProgram.uniforms.u_viewProjection, false, lightProjection);
        draw(depthProgram, body, bodyModel);
        if (state.insertOpacity > 0.005) draw(depthProgram, insert, insertModel, 1, state.insertOpacity);
        if (state.paperOpacity > 0.005) draw(depthProgram, paper, paperModel, 2, state.paperOpacity);
        if (state.latchOpacity > 0.005) draw(depthProgram, latch, latchModel, 3, state.latchOpacity);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, renderWidth, renderHeight);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        // Draw only the reserved illustration area. Clear the whole canvas
        // above so a changed region can never leave a previous pose behind.
        const clipLeft = Math.max(0, Math.floor((region.x - 24) * resolution));
        const clipBottom = Math.max(0, Math.floor((height - region.y - region.height - 24) * resolution));
        const clipRight = Math.min(renderWidth, Math.ceil((region.x + region.width + 24) * resolution));
        const clipTop = Math.min(renderHeight, Math.ceil((height - region.y + 24) * resolution));
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(clipLeft, clipBottom, Math.max(1, clipRight - clipLeft), Math.max(1, clipTop - clipBottom));
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(materialProgram.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
        gl.uniform1i(materialProgram.uniforms.u_shadowMap, 0);
        gl.uniformMatrix4fv(materialProgram.uniforms.u_viewProjection, false, viewProjection);
        gl.uniformMatrix4fv(materialProgram.uniforms.u_lightProjection, false, lightProjection);
        gl.uniform3f(materialProgram.uniforms.u_eye, ...eye);
        draw(materialProgram, ground, bodyModel, 4);
        draw(materialProgram, body, bodyModel, 0);
        if (state.insertOpacity > 0.005) draw(materialProgram, insert, insertModel, 1, state.insertOpacity);
        if (state.paperOpacity > 0.005) draw(materialProgram, paper, paperModel, 2, state.paperOpacity);
        if (state.latchOpacity > 0.005) draw(materialProgram, latch, latchModel, 3, state.latchOpacity);
        gl.flush();
        return anchors;
      },
    };
  } catch {
    dispose();
    return null;
  }
}
