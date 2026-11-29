/**
 * A small, dependency-free renderer for the landing page's illustrative artifact.
 * The same meshes are used throughout the story. Rendering is driven by the
 * caller's scroll position; this module never starts an animation loop.
 */
export type ArtifactFrame = {
  progress: number;
  width: number;
  height: number;
  pixelRatio: number;
};

export interface ArtifactRenderer {
  render(frame: ArtifactFrame): void;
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

const identity = (): Matrix => new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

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

const bodyOutline: V2[] = [
  [-4.65, -1.64], [-4.30, -1.64], [-4.30, -1.89], [-3.50, -1.89],
  [-3.50, -2.08], [3.82, -2.08], [3.82, -1.89], [4.58, -1.89],
  [4.58, 1.88], [-4.65, 1.88],
];

// A single definition preserves the same boundary at every point in the story.
const socketOutline: V2[] = [
  [0.32, 0.12], [2.78, 0.12], [2.78, 1.48], [0.13, 1.48],
  [0.13, 0.69], [0.32, 0.69],
];
const insertOutline: V2[] = [
  [0.355, 0.155], [2.745, 0.155], [2.745, 1.445], [0.165, 1.445],
  [0.165, 0.725], [0.355, 0.725],
];

function bodyGeometry(): Float32Array {
  const vertices: number[] = [];
  laminatedPlate(vertices, bodyOutline, null, 0, 0.16, 0.018);
  for (let layer = 0; layer < 8; layer += 1) {
    const bottom = 0.165 + layer * 0.074;
    // Minute variation in the perimeter gives the charcoal its laminated edge.
    const inset = layer % 3 === 0 ? 0.009 : 0;
    const outline = bodyOutline.map(([x, z]): V2 => [x * (1 - inset / 5), z * (1 - inset / 2)]);
    laminatedPlate(vertices, outline, socketOutline, bottom, bottom + 0.069, 0.009);
  }
  return new Float32Array(vertices);
}

function insertGeometry(): Float32Array {
  const vertices: number[] = [];
  for (let layer = 0; layer < 6; layer += 1) {
    const bottom = 0.19 + layer * 0.087;
    laminatedPlate(vertices, insertOutline, null, bottom, bottom + 0.083, 0.009);
  }
  return new Float32Array(vertices);
}

function paperGeometry(): Float32Array {
  const vertices: number[] = [];
  const point = (u: number, v: number): V3 => [
    (u - 0.5) * 3.35,
    0.018 * Math.sin(u * Math.PI) + 0.045 * Math.pow(v, 6),
    (v - 0.5) * 2.12,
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

function threadGeometry(): Float32Array {
  const vertices: number[] = [];
  const sides = 6;
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    const b = ((i + 1) / sides) * Math.PI * 2;
    quad(vertices,
      [Math.cos(a) * 0.005, 0, Math.sin(a) * 0.005],
      [Math.cos(b) * 0.005, 0, Math.sin(b) * 0.005],
      [Math.cos(b) * 0.005, 1, Math.sin(b) * 0.005],
      [Math.cos(a) * 0.005, 1, Math.sin(a) * 0.005]);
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
uniform float u_dark;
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
  float radius = u_material > 3.5 ? 3.8 : 1.6;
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
  float shadow = visibility(normal);
  if (u_material > 3.5) {
    float contact = exp(-pow(v_world.x / 4.5, 4.0) - pow(v_world.z / 1.8, 4.0)) * 0.14;
    float alpha = max((1.0 - shadow) * 0.24, contact) * u_opacity;
    gl_FragColor = vec4(vec3(0.0), alpha);
    return;
  }

  float fine = noise(v_local.xz * 190.0);
  float grain = noise(v_local.xz * 38.0);
  float broad = noise(v_local.xz * 3.0);
  vec3 base;
  if (u_material < 1.5) {
    base = u_material < 0.5 ? vec3(0.043, 0.043, 0.039) : vec3(0.125, 0.061, 0.163);
    base *= 0.84 + fine * 0.22 + grain * 0.18 + broad * 0.09;
    if (normal.y > 0.65) {
      vec2 q = (v_local.xz + vec2(4.7, 2.1)) * vec2(0.64, 9.4);
      vec2 cell = floor(q);
      vec2 f = fract(q);
      float start = 0.07 + floor(hash(cell + 0.2) * 3.0) * 0.085;
      float end = 0.62 + hash(cell + 9.2) * 0.32;
      float aa = ${derivatives ? 'max(fwidth(q.y) * 0.65, 0.007)' : '0.025'};
      float stroke = (1.0 - smoothstep(0.019, 0.019 + aa, abs(f.y - 0.5)));
      stroke *= smoothstep(start, start + 0.012, f.x) * (1.0 - smoothstep(end, end + 0.012, f.x));
      stroke *= smoothstep(0.08, 0.14, fract(q.x * 43.0 + cell.y * 0.27));
      stroke *= step(0.13, hash(cell + 3.0));
      float incision = (1.0 - smoothstep(0.024, 0.024 + aa, abs(f.y - 0.56))) * step(start, f.x) * step(f.x, end);
      base *= 1.0 - incision * 0.26;
      base += stroke * (u_material < 0.5 ? vec3(0.095, 0.091, 0.079) : vec3(0.15, 0.12, 0.17));
      // Hairline grain runs through the plates without becoming a circuit motif.
      float fibers = pow(noise(vec2(v_local.x * 13.0, v_local.z * 230.0)), 8.0);
      base += fibers * 0.037;
    } else {
      float strata = noise(vec2(v_local.x * 27.0 + v_local.z * 17.0, v_local.y * 310.0));
      base *= 0.65 + strata * 0.43;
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
    base = mix(base, vec3(0.17, 0.095, 0.21), print);
  } else {
    base = vec3(0.59, 0.55, 0.49);
  }

  vec3 light = normalize(vec3(-5.0, 12.0, 7.0));
  vec3 fill = normalize(vec3(6.0, 3.0, -8.0));
  vec3 view = normalize(u_eye - v_world);
  float diffuse = max(dot(normal, light), 0.0);
  float fillLight = max(dot(normal, fill), 0.0);
  float environment = 0.39 + max(normal.y, 0.0) * 0.15;
  float illumination = environment + diffuse * mix(0.65, 0.78, u_dark) * mix(0.23, 1.0, shadow) + fillLight * 0.23;
  float specular = pow(max(dot(normal, normalize(light + view)), 0.0), 28.0) * 0.025 * shadow;
  float edge = pow(1.0 - max(dot(normal, view), 0.0), 4.0) * 0.022;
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

export function createArtifactRenderer(canvas: HTMLCanvasElement): ArtifactRenderer | null {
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
      'u_viewProjection', 'u_model', 'u_lightProjection', 'u_shadowMap', 'u_eye', 'u_material', 'u_opacity', 'u_dark',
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
    const thread = mesh(threadGeometry());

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
    const fixedBody = identity();
    const eye: V3 = [-8, 14, 16];
    const camera = lookAt(eye, [0, 0.4, 0]);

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

    return {
      dispose,
      render({ progress: rawProgress, width, height, pixelRatio }: ArtifactFrame) {
        if (disposed || gl.isContextLost() || width <= 0 || height <= 0) return;
        const progress = Math.max(0, Math.min(4, Number.isFinite(rawProgress) ? rawProgress : 0));
        const dpr = Math.max(1, Math.min(1.75, pixelRatio || 1));
        const resolution = Math.min(dpr, 2800 / width, 2000 / height);
        const renderWidth = Math.max(1, Math.round(width * resolution));
        const renderHeight = Math.max(1, Math.round(height * resolution));
        if (canvas.width !== renderWidth || canvas.height !== renderHeight) {
          canvas.width = renderWidth;
          canvas.height = renderHeight;
        }
        const mobile = width < 720;
        const centerX = mobile ? 0.60 : interpolate([0.59, 0.74, 0.31, 0.67, 0.68], progress);
        const centerY = mobile ? 0.75 : interpolate([0.60, 0.62, 0.62, 0.66, 0.67], progress);
        const coverage = mobile ? 1.36 : interpolate([1.08, 0.88, 0.86, 0.91, 0.98], progress);
        const worldWidth = 10.15 / coverage;
        const projection = orthographic(worldWidth, worldWidth * height / width, 0.1, 60);
        projection[12] = centerX * 2 - 1;
        projection[13] = 1 - centerY * 2;
        const viewProjection = multiply(projection, camera);
        const insertModel = modelMatrix([
          interpolate([0, 0.2, -3.7, 0, 0], progress),
          interpolate([0, 1.7, 0.7, 0, 0], progress),
          interpolate([0, -0.6, 1.7, 0, 0], progress),
        ], interpolate([0, 0, -0.08, 0, 0], progress));
        const paperOpacity = interpolate([1, 0, 0, 1, 1], progress);
        const insertOpacity = interpolate([1, 0, 1, 1, 1], progress);
        const paperPosition: V3 = [
          interpolate([3.30, 3.5, 3.5, 1.46, 3.30], progress),
          interpolate([0.86, 2.7, 2.7, 2.55, 0.86], progress),
          interpolate([-0.12, -0.4, -0.4, 0.79, -0.12], progress),
        ];
        const paperModel = modelMatrix(paperPosition,
          interpolate([-0.035, -0.035, -0.035, 0.02, -0.035], progress),
          interpolate([0.018, 0.018, 0.018, -0.025, 0.018], progress));
        const dark = smooth((progress - 2.35) / 0.5) * (1 - smooth((progress - 3.2) / 0.6));

        // A real shadow pass keeps contact and occlusion consistent as parts move.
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
        draw(depthProgram, body, fixedBody);
        if (insertOpacity > 0.005) draw(depthProgram, insert, insertModel, 1, insertOpacity);
        if (paperOpacity > 0.005) draw(depthProgram, paper, paperModel, 2, paperOpacity);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, renderWidth, renderHeight);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(materialProgram.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
        gl.uniform1i(materialProgram.uniforms.u_shadowMap, 0);
        gl.uniformMatrix4fv(materialProgram.uniforms.u_viewProjection, false, viewProjection);
        gl.uniformMatrix4fv(materialProgram.uniforms.u_lightProjection, false, lightProjection);
        gl.uniform3f(materialProgram.uniforms.u_eye, ...eye);
        gl.uniform1f(materialProgram.uniforms.u_dark, dark);
        draw(materialProgram, ground, fixedBody, 4);
        draw(materialProgram, body, fixedBody, 0);
        if (insertOpacity > 0.005) draw(materialProgram, insert, insertModel, 1, insertOpacity);

        const threadOpacity = smooth(1 - Math.abs(progress - 3)) * 0.64;
        if (threadOpacity > 0.005) {
          // Fine witness lines retain the relationship between evidence and work.
          for (const x of [0.48, 2.43]) {
            const threadModel = modelMatrix([x, 0.72, 0.98]);
            threadModel[5] = Math.max(0.01, paperPosition[1] - 0.72);
            draw(materialProgram, thread, threadModel, 3, threadOpacity);
          }
        }
        if (paperOpacity > 0.005) draw(materialProgram, paper, paperModel, 2, paperOpacity);
        gl.flush();
      },
    };
  } catch {
    dispose();
    return null;
  }
}
