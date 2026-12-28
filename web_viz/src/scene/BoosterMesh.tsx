import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { TelemetryFrame, VehicleMeta } from '../types';
import { enuQuatToThreeInto, enuToThreeInto } from '../coords';
import { getBoosterPbrTextures, getCarbonLegPbrTextures, PbrTextureSet } from './pbrTextures';
import { ExhaustPlume } from './ExhaustPlume';

interface BoosterMeshProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  vehicle: VehicleMeta;
  showGhostEskf: boolean;
  showVectors: boolean;
}

const THROAT_GLOW_COLOR = new THREE.Color(2.4, 1.45, 0.55);
const RCS_CORE_COLOR = new THREE.Color(1.85, 2.05, 2.35);
const RCS_MIST_COLOR = new THREE.Color(0.86, 0.93, 1.0);

/**
 * Prandtl-Glauert Transonic Vapor Condensation Cone Shader (Mach 0.89..1.11 below 14 km)
 * Strictly ANGLE/D3D11 NaN-safe (guarded normalize, pow(max(x, 0.0001), y))
 */
const MACH_CONE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec3 nW = mat3(modelMatrix) * normal;
    vNormalW = length(nW) > 1e-5 ? normalize(nW) : vec3(0.0, 1.0, 0.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MACH_CONE_FRAG = /* glsl */ `
  uniform float uIntensity;
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    if (uIntensity < 0.01) discard;
    vec3 toCam = cameraPosition - vWorldPos;
    vec3 V = length(toCam) > 1e-5 ? normalize(toCam) : vec3(0.0, 1.0, 0.0);
    vec3 N = length(vNormalW) > 1e-5 ? normalize(vNormalW) : vec3(0.0, 1.0, 0.0);
    float fresnel = pow(max(abs(dot(N, V)), 0.0001), 0.75);
    float t = clamp(vUv.y, 0.0, 1.0);
    float band = smoothstep(0.0, 0.14, t) * (1.0 - smoothstep(0.45, 1.0, t));
    float turb = 0.68 + 0.32 * noise(vec2(vUv.x * 16.0, t * 8.0 + uTime * 22.0));
    float alpha = clamp(band * fresnel * turb * uIntensity * 0.58, 0.0, 0.65);
    if (alpha < 0.006) discard;
    gl_FragColor = vec4(vec3(0.92, 0.96, 1.0), alpha);
  }
`;

/**
 * Merges an array of positioned BoxGeometries into a single BufferGeometry (slashes 44 -> 4 draw calls!)
 */
function buildMergedGridFinLattice(finLen: number, finW: number, finThick: number): THREE.BufferGeometry {
  const specs: Array<{ size: [number, number, number]; pos: [number, number, number] }> = [
    { size: [finLen, finThick, 0.055], pos: [0, 0, finW * 0.5] },
    { size: [finLen, finThick, 0.055], pos: [0, 0, -finW * 0.5] },
    { size: [0.055, finThick, finW], pos: [finLen * 0.5, 0, 0] },
    { size: [0.055, finThick, finW], pos: [-finLen * 0.5, 0, 0] },
    ...([-0.3, -0.1, 0.1, 0.3] as const).map((f) => ({
      size: [0.032, finThick * 0.88, finW * 0.96] as [number, number, number],
      pos: [f * finLen, 0, 0] as [number, number, number],
    })),
    ...([-0.28, 0, 0.28] as const).map((f) => ({
      size: [finLen * 0.96, finThick * 0.88, 0.032] as [number, number, number],
      pos: [0, 0, f * finW] as [number, number, number],
    })),
  ];

  const posOut: number[] = [];
  const normOut: number[] = [];
  const idxOut: number[] = [];
  let vOffset = 0;

  for (const sp of specs) {
    const bg = new THREE.BoxGeometry(sp.size[0], sp.size[1], sp.size[2]);
    bg.translate(sp.pos[0], sp.pos[1], sp.pos[2]);
    const pAttr = bg.getAttribute('position');
    const nAttr = bg.getAttribute('normal');
    for (let i = 0; i < pAttr.count; i++) {
      posOut.push(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i));
      normOut.push(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
    }
    const idx = bg.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        idxOut.push(idx.getX(i) + vOffset);
      }
    }
    vOffset += pAttr.count;
    bg.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(posOut, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normOut, 3));
  merged.setIndex(idxOut);
  return merged;
}

/**
 * SpaceX Cold-Gas Nitrogen (N2) Supersonic RCS Plume Shader:
 * - Narrow nozzle mouth at vT = 0 -> wide turbulent Prandtl-Meyer expansion cone at vT = 1
 * - Animated outward supersonic gas streaks + Mach expansion ripples + airflow slipstream sweep-back
 * - View-angle Fresnel edge feathering (zero hard cone silhouette from any angle, zero NaN pows!)
 */
const RCS_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  uniform float uLen;
  uniform vec3 uSlipLocal;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vT;

  void main() {
    vUv = uv;
    // Cylinder built from y = 0 (tiny nozzle throat) to y = +uLen (wide outer mist flare)
    float t = clamp(position.y / max(uLen, 0.1), 0.0, 1.0);
    vT = t;

    vec3 pos = position;
    // Dynamic supersonic pressure flare + turbulent billowing expansion outward
    float flare = 1.0 + uIntensity * 0.45 * t;
    float flutter = 1.0 + sin(t * 14.0 - uTime * 36.0 + position.x * 5.0) * 0.08 * t;
    pos.xz *= flare * flutter;

    // Aerodynamic slipstream bends the soft outer cold-gas mist back along the fuselage!
    pos += uSlipLocal * (t * t) * 1.45;

    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vWorldPos = wp.xyz;
    vec3 nW = mat3(modelMatrix) * normal;
    vNormalW = length(nW) > 1e-5 ? normalize(nW) : vec3(0.0, 1.0, 0.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const RCS_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  uniform vec3 uCoreColor;
  uniform vec3 uMistColor;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vT;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    if (uIntensity < 0.01) discard;
    float t = clamp(vT, 0.0, 1.0);

    vec3 toCam = cameraPosition - vWorldPos;
    vec3 V = length(toCam) > 1e-5 ? normalize(toCam) : vec3(0.0, 1.0, 0.0);
    vec3 N = length(vNormalW) > 1e-5 ? normalize(vNormalW) : vec3(0.0, 1.0, 0.0);
    // Soft volumetric Fresnel feathering so cone edges NEVER look polygonal
    float edgeSoft = pow(max(abs(dot(N, V)), 0.0001), 1.35);

    // Fast outward-streaming supersonic nitrogen filaments & turbulent mist breakup
    vec2 flowUv1 = vec2(vUv.x * 6.0, t * 4.5 - uTime * 19.0);
    vec2 flowUv2 = vec2(vUv.x * 12.0 + 3.1, t * 9.0 - uTime * 31.0);
    float fbm = noise(flowUv1) * 0.65 + noise(flowUv2) * 0.35;

    // Bright underexpanded shock core right at thruster bell (t = 0.02..0.32)
    float shockWave = 0.78 + 0.22 * sin(t * 34.0 - uTime * 54.0);
    float coreMask = smoothstep(0.0, 0.035, t) * pow(max(1.0 - t * 2.4, 0.0001), 1.8) * shockWave;

    // Wide billowing cold-gas nitrogen mist envelope (t = 0.02..1.0)
    float mistFade = smoothstep(0.0, 0.06, t) * pow(max(1.0 - t, 0.0001), 1.65);
    float mistDensity = mistFade * (0.52 + 0.72 * fbm);

    float alpha = clamp((coreMask * 0.95 + mistDensity * 0.58) * edgeSoft * uIntensity, 0.0, 0.85);
    if (alpha < 0.006) discard;

    vec3 col = mix(uMistColor, uCoreColor, clamp(coreMask * 1.35, 0.0, 1.0));
    gl_FragColor = vec4(clamp(col, vec3(0.0), vec3(2.8)), alpha);
  }
`;

let _cachedRcsPuffTex: THREE.CanvasTexture | null = null;
function getRcsPuffTexture(): THREE.CanvasTexture {
  if (_cachedRcsPuffTex) return _cachedRcsPuffTex;
  const sz = 96;
  const canvas = document.createElement('canvas');
  canvas.width = sz;
  canvas.height = sz;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, sz, sz);

  // Layered off-center soft vapour puffs for authentic wispy cold-gas nitrogen mist
  const blobs = [
    { x: 0.5, y: 0.5, r: 0.46, a: 0.62 },
    { x: 0.38, y: 0.44, r: 0.30, a: 0.36 },
    { x: 0.62, y: 0.56, r: 0.28, a: 0.34 },
    { x: 0.54, y: 0.36, r: 0.26, a: 0.28 },
    { x: 0.42, y: 0.60, r: 0.24, a: 0.24 },
  ];
  for (const b of blobs) {
    const gx = b.x * sz;
    const gy = b.y * sz;
    const gr = b.r * sz;
    const grad = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    grad.addColorStop(0.0, `rgba(236, 246, 255, ${b.a})`);
    grad.addColorStop(0.45, `rgba(204, 224, 245, ${b.a * 0.55})`);
    grad.addColorStop(1.0, 'rgba(180, 205, 232, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(gx, gy, gr, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  _cachedRcsPuffTex = tex;
  return tex;
}

interface RcsPuffSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  baseScale: number;
  rot: number;
  rotSpeed: number;
  strength: number;
}

const RCS_PUFF_COUNT = 56;

/**
 * Real 3D Titanium Waffle Grid Fin (Merged single draw-call lattice + live cherry-red aerothermal glow!):
 * - Folds flush along fuselage during Hop ascent (gf_deploy: 0 -> 1)
 * - Driven directly by real C++ FSW aerodynamic deflection commands truth.grid_fins_deg[0..3]!
 * - Glows cherry-red -> bright orange when truth.t_fin_k > 500 K during supersonic re-entry!
 */
const TitaniumGridFin: React.FC<{
  radius: number;
  finIdx: number;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
}> = ({ radius, finIdx, frameRef }) => {
  const foldRef = useRef<THREE.Group>(null);
  const pivotRef = useRef<THREE.Group>(null);
  const latticeMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const finLen = radius * 1.15;
  const finW = radius * 0.8;
  const finThick = radius * 0.16;

  const latticeGeom = useMemo(
    () => buildMergedGridFinLattice(finLen, finW, finThick),
    [finLen, finW, finThick]
  );

  useEffect(() => () => latticeGeom.dispose(), [latticeGeom]);

  useFrame(() => {
    const f = frameRef.current;
    if (!f || !pivotRef.current || !foldRef.current) return;

    const dep = f.truth.gf_deploy ?? 1.0;
    const easeDep = dep * dep * (3 - 2 * dep);
    foldRef.current.rotation.z = -(1 - easeDep) * (Math.PI * 0.48);

    const gfArr = f.truth.grid_fins_deg;
    if (gfArr && gfArr.length === 4) {
      pivotRef.current.rotation.x = ((gfArr[finIdx] ?? 0) * Math.PI) / 180;
    } else {
      const gy = (f.truth.gimbal_y_deg * Math.PI) / 180;
      const gz = (f.truth.gimbal_z_deg * Math.PI) / 180;
      pivotRef.current.rotation.x = (finIdx % 2 === 0 ? gy : gz) * 1.2;
    }

    // Incandescent titanium glow from live C++ aero-thermal ODE (t_fin_k: 500 K -> 1200 K)
    // + CRS-16 visual amber/red warning glint on any mechanically jammed Grid Fin!
    if (latticeMatRef.current) {
      const tFinK = f.truth.t_fin_k ?? 293;
      const isJammed = ((f.truth.fin_jam_mask ?? 0) & (1 << finIdx)) !== 0;
      const glow = THREE.MathUtils.clamp((tFinK - 490) / 560, 0, 1.4);
      if (isJammed) {
        const pulse = 0.55 + 0.45 * Math.sin(performance.now() * 0.012);
        latticeMatRef.current.emissive.setRGB(
          Math.max(glow * 2.1, 1.35 * pulse),
          Math.max(Math.pow(glow, 1.7) * 0.55, 0.25 * pulse),
          0.05
        );
      } else if (glow > 0.01) {
        latticeMatRef.current.emissive.setRGB(
          glow * 2.1,
          Math.pow(glow, 1.7) * 0.55,
          Math.pow(glow, 2.6) * 0.08
        );
      } else {
        latticeMatRef.current.emissive.setRGB(0, 0, 0);
      }
    }
  });

  return (
    <group ref={foldRef}>
      <group ref={pivotRef}>
        <mesh position={[radius * 0.1, 0, 0]} castShadow>
          <cylinderGeometry args={[radius * 0.14, radius * 0.16, radius * 0.36, 12]} />
          <meshStandardMaterial color="#363c46" roughness={0.38} metalness={0.82} />
        </mesh>
        <mesh position={[radius * 0.18 + finLen * 0.5, 0, 0]} geometry={latticeGeom} castShadow>
          <meshStandardMaterial ref={latticeMatRef} color="#525a66" roughness={0.34} metalness={0.86} />
        </mesh>
      </group>
    </group>
  );
};

/**
 * Exact Falcon 9 Block 5 tapered delta fairing half-width profile along u in [0, 1]
 */
function f9LegHalfWidth(R: number, u: number): number {
  const om = 1 - u;
  return (
    R *
    (0.43 * om * om * om +
      3 * 0.375 * u * om * om +
      3 * 0.175 * u * u * om +
      0.078 * u * u * u)
  );
}

/**
 * Builds the sculpted hollow curved carbon-fiber Falcon 9 Block 5 aerodynamic leg fairing shell
 * in leg-local coordinates (ly in [0, legLen], lz in [-halfW, +halfW], +lx outward aero belly).
 */
function buildFalcon9LegFairingGeometry(R: number, legLen: number): THREE.BufferGeometry {
  const nLen = 18;
  const nArc = 10;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  const evalShell = (u: number, s: number) => {
    const hw = f9LegHalfWidth(R, u);
    const z = s * hw;
    const edgeArch = Math.max(0, 1 - s * s);
    const cylHug = (z * z) / (2 * R);
    // Sleek raised aerodynamic spine tapering smoothly toward the blunt tip; clears stowed piston inside!
    const spine = R * (0.305 - 0.145 * u);
    const outerX = spine * Math.pow(Math.max(edgeArch, 0.0001), 0.72) - cylHug * 0.88 + R * 0.025;
    const wallThick = R * (0.048 - 0.015 * u) * (0.38 + 0.62 * edgeArch);
    const innerX = outerX - wallThick;
    return { outerX, innerX, y: u * legLen, z };
  };

  // 1) Outer sleek aerodynamic carbon skin (normal faces +X / downward belly when deployed)
  const outerBase = 0;
  for (let i = 0; i <= nLen; i++) {
    const u = i / nLen;
    for (let j = 0; j <= nArc; j++) {
      const s = (j / nArc) * 2 - 1;
      const p = evalShell(u, s);
      pos.push(p.outerX, p.y, p.z);
      uv.push(j / nArc, u);
    }
  }
  const stride = nArc + 1;
  for (let i = 0; i < nLen; i++) {
    for (let j = 0; j < nArc; j++) {
      const a = outerBase + i * stride + j;
      const b = a + stride;
      const c = b + 1;
      const d = a + 1;
      idx.push(a, b, c, a, c, d);
    }
  }

  // 2) Inner concave hollow A-frame trough (normal faces -X / upward cavity when deployed)
  const innerBase = pos.length / 3;
  for (let i = 0; i <= nLen; i++) {
    const u = i / nLen;
    for (let j = 0; j <= nArc; j++) {
      const s = (j / nArc) * 2 - 1;
      const p = evalShell(u, s);
      pos.push(p.innerX, p.y, p.z);
      uv.push(j / nArc, u);
    }
  }
  for (let i = 0; i < nLen; i++) {
    for (let j = 0; j < nArc; j++) {
      const a = innerBase + i * stride + j;
      const b = a + stride;
      const c = b + 1;
      const d = a + 1;
      idx.push(a, c, b, a, d, c);
    }
  }

  // Helper to push crisp flat quad strips (edges, tip cap, base lip) with dedicated sharp normals
  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number]
  ) => {
    const v0 = pos.length / 3;
    pos.push(...p0, ...p1, ...p2, ...p3);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
  };

  // 3) Left (-Z) and Right (+Z) beveled structural side rims
  for (let i = 0; i < nLen; i++) {
    const u0 = i / nLen;
    const u1 = (i + 1) / nLen;
    const r0 = evalShell(u0, 1);
    const r1 = evalShell(u1, 1);
    pushQuad([r0.innerX, r0.y, r0.z], [r0.outerX, r0.y, r0.z], [r1.outerX, r1.y, r1.z], [r1.innerX, r1.y, r1.z]);

    const l0 = evalShell(u0, -1);
    const l1 = evalShell(u1, -1);
    pushQuad([l0.outerX, l0.y, l0.z], [l0.innerX, l0.y, l0.z], [l1.innerX, l1.y, l1.z], [l1.outerX, l1.y, l1.z]);
  }

  // 4) Tip end-cap (u = 1) and base hinge lip (u = 0)
  for (let j = 0; j < nArc; j++) {
    const s0 = (j / nArc) * 2 - 1;
    const s1 = ((j + 1) / nArc) * 2 - 1;
    const t0 = evalShell(1, s0);
    const t1 = evalShell(1, s1);
    pushQuad([t0.outerX, t0.y, t0.z], [t0.innerX, t0.y, t0.z], [t1.innerX, t1.y, t1.z], [t1.outerX, t1.y, t1.z]);

    const b0 = evalShell(0, s0);
    const b1 = evalShell(0, s1);
    pushQuad([b0.innerX, b0.y, b0.z], [b0.outerX, b0.y, b0.z], [b1.outerX, b1.y, b1.z], [b1.innerX, b1.y, b1.z]);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geom.setIndex(idx);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds the iconic Falcon 9 Block 5 clean white tapered "soot-shadow" hull panel revealed
 * behind each leg upon deployment — complete with curved Octaweb bottom arch & 2 pairs of latch ears!
 */
function buildWhiteLegShadowGeometry(R: number, legLen: number, hingeY: number): THREE.BufferGeometry {
  const nLen = 32;
  const nArc = 12;
  const rPatch = R * 1.013;
  const yTop = hingeY + legLen * 0.945;
  const yBaseEdge = Math.max(R * 0.5, hingeY + R * 0.04);

  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i <= nLen; i++) {
    const u = i / nLen;
    // Slight 0.92 inset so closed carbon fairing covers the white shadow completely when stowed
    let hw = f9LegHalfWidth(R, u) * 0.92;
    // Signature Falcon 9 Block 5 side hold-down latch ear cutouts (lower pair at u~0.46, upper pair at u~0.73)
    const earLow = Math.exp(-Math.pow((u - 0.46) / 0.038, 2)) * R * 0.115;
    const earHigh = Math.exp(-Math.pow((u - 0.73) / 0.034, 2)) * R * 0.098;
    hw += earLow + earHigh;

    for (let j = 0; j <= nArc; j++) {
      const s = (j / nArc) * 2 - 1;
      const theta = (s * hw) / R;
      // Scalloped arch cutout at bottom (u -> 0) framing the dark carbon Octaweb base dome
      const archLift = (1 - s * s) * R * 0.44 * Math.pow(1 - u, 2.2);
      const y = yBaseEdge + u * (yTop - yBaseEdge) + archLift;
      pos.push(rPatch * Math.cos(theta), y, rPatch * Math.sin(theta));
      uv.push(j / nArc, u);
    }
  }

  const stride = nArc + 1;
  for (let i = 0; i < nLen; i++) {
    for (let j = 0; j < nArc; j++) {
      const a = i * stride + j;
      const b = a + stride;
      const c = b + 1;
      const d = a + 1;
      idx.push(a, b, c, a, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geom.setIndex(idx);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds the dark carbon/titanium aerodynamic teardrop upper nose fairing hood
 * sitting above the apex of each stowed Falcon 9 leg.
 */
function buildUpperAeroHoodGeometry(R: number): THREE.BufferGeometry {
  const nH = 12;
  const nArc = 10;
  const hoodH = R * 0.42;
  const pos: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i <= nH; i++) {
    const u = i / nH; // 0 = base meeting stowed leg tip, 1 = smooth rounded aerodynamic apex on hull
    const taper = Math.pow(Math.max(0, 1 - u * u), 0.62);
    const hw = R * 0.165 * taper + R * 0.012;
    const bulge = R * 0.165 * Math.sin((1 - u) * Math.PI * 0.54);
    const y = u * hoodH;
    for (let j = 0; j <= nArc; j++) {
      const s = (j / nArc) * 2 - 1;
      const z = s * hw;
      const arch = Math.sqrt(Math.max(0, 1 - s * s));
      const cylHug = (z * z) / (2 * R);
      const x = R * 1.004 + bulge * arch - cylHug;
      pos.push(x, y, z);
    }
  }

  const stride = nArc + 1;
  for (let i = 0; i < nH; i++) {
    for (let j = 0; j < nArc; j++) {
      const a = i * stride + j;
      const b = a + stride;
      const c = b + 1;
      const d = a + 1;
      idx.push(a, b, c, a, c, d);
    }
  }

  // Close bottom opening so underside of hood never looks paper-thin from below
  const cIdx = pos.length / 3;
  pos.push(R * 1.004, 0, 0);
  for (let j = 0; j < nArc; j++) {
    idx.push(cIdx, j + 1, j);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setIndex(idx);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Authentic Falcon 9 Block 5 Articulated Carbon-Fiber A-Frame Landing Leg:
 * - Sculpted curved hollow carbon-weave aero fairing + twin converging A-frame side spars + internal ribs
 * - True 3-stage pneumatic telescoping upper strut anchored mid-way up the white hull shadow -> leg tip clevis
 * - Crisp white tapered Block 5 "soot-shadow" hull panel with latch ears & dark upper aero nose hood
 * - Exact closed-form ground contact alignment at y = legTouchdownZ + real per-leg honeycomb crush-core stroke!
 */
const ArticulatedLandingLeg: React.FC<{
  legIdx: number;
  R: number;
  isOrbital: boolean;
  legSpanRadius: number;
  legTouchdownZ: number;
  maxStrokeM: number;
  carbonTex: PbrTextureSet;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
}> = ({ legIdx, R, isOrbital, legSpanRadius, legTouchdownZ, maxStrokeM, carbonTex, frameRef }) => {
  const whiteShadowRef = useRef<THREE.Mesh>(null);
  const legGroupRef = useRef<THREE.Group>(null);
  const pistonGroupRef = useRef<THREE.Group>(null);
  const stage1Ref = useRef<THREE.Mesh>(null);
  const collar1Ref = useRef<THREE.Mesh>(null);
  const stage2Ref = useRef<THREE.Mesh>(null);
  const collar2Ref = useRef<THREE.Mesh>(null);
  const stage3Ref = useRef<THREE.Mesh>(null);
  const tipClevisRef = useRef<THREE.Mesh>(null);
  const footpadRef = useRef<THREE.Group>(null);

  // Exact 1:1 Falcon 9 Block 5 geometry matching C++ 6-DoF ground_contact.cpp (~33 deg inclined legs, ~1.9m bell clearance)
  const hingeX = R * 1.015;
  const hingeY = R * 0.46;
  const footX = Math.max(legSpanRadius, R * 3.8);
  const footY = legTouchdownZ;
  const shoeOut = R * 0.085;
  const shoeH = R * 0.085;

  const dxDep = footX - hingeX;
  const dyDep = footY - hingeY;
  const tipDist = Math.hypot(dxDep, dyDep);
  const legLen = Math.sqrt(Math.max(1.0, tipDist * tipDist - shoeOut * shoeOut));

  const stowedAngle = 0.012;
  // Closed-form exact solution so outer footpad bottom rests at y = legTouchdownZ to 0.000 m!
  const deployedAngle = Math.atan2(dxDep, dyDep) - Math.atan2(shoeOut, legLen);

  // Upper piston gimbal anchored at ~50% height along the white fuselage recess (exact ~52 deg upper strut angle!)
  const upperAnchorX = R * 1.045;
  const upperAnchorY = hingeY + legLen * 0.5;
  // Lower piston attaches near the very outer tip inside the hollow A-frame pocket
  const tipClevisLocalX = R * 0.028;
  const tipClevisLocalY = legLen * 0.92;

  const stowedClevisX = hingeX + tipClevisLocalX * Math.cos(stowedAngle) + tipClevisLocalY * Math.sin(stowedAngle);
  const stowedClevisY = hingeY - tipClevisLocalX * Math.sin(stowedAngle) + tipClevisLocalY * Math.cos(stowedAngle);
  const stowedPistonLen = Math.hypot(stowedClevisX - upperAnchorX, stowedClevisY - upperAnchorY);
  const stage1MaxLen = stowedPistonLen * 0.9;

  // Procedural Falcon 9 custom geometries (cached & cleanly disposed)
  const fairingGeom = useMemo(() => buildFalcon9LegFairingGeometry(R, legLen), [R, legLen]);
  const whiteShadowGeom = useMemo(() => buildWhiteLegShadowGeometry(R, legLen, hingeY), [R, legLen, hingeY]);
  const aeroHoodGeom = useMemo(() => buildUpperAeroHoodGeometry(R), [R]);

  useEffect(() => {
    return () => {
      fairingGeom.dispose();
      whiteShadowGeom.dispose();
      aeroHoodGeom.dispose();
    };
  }, [fairingGeom, whiteShadowGeom, aeroHoodGeom]);

  // Exact twin converging carbon-fiber A-frame structural side spars (from base hinges to tip clevis)
  const sideSpars = useMemo(() => {
    const up = new THREE.Vector3(0, 1, 0);
    return ([-1, 1] as const).map((side) => {
      const p0 = new THREE.Vector3(R * 0.015, R * 0.04, side * R * 0.385);
      const p1 = new THREE.Vector3(R * 0.045, legLen * 0.94, side * R * 0.082);
      const mid = p0.clone().add(p1).multiplyScalar(0.5);
      const diff = p1.clone().sub(p0);
      const len = diff.length();
      const quat = new THREE.Quaternion().setFromUnitVectors(up, diff.normalize());
      return { side, mid, len, quat };
    });
  }, [R, legLen]);

  // Internal transverse structural ribs inside the hollow A-frame trough
  const crossRibs = useMemo(
    () =>
      [0.11, 0.45, 0.72, 0.905].map((u) => ({
        u,
        y: legLen * u,
        w: f9LegHalfWidth(R, u) * 1.78,
        x: R * (0.048 - 0.015 * u),
      })),
    [R, legLen]
  );

  // Side hold-down aerodynamic latch wing tabs on the fairing edges
  const latchTabs = useMemo(
    () =>
      [0.46, 0.73].flatMap((u) => {
        const hw = f9LegHalfWidth(R, u);
        return ([-1, 1] as const).map((side) => ({
          key: `${u}-${side}`,
          pos: [R * 0.005, legLen * u, side * (hw + R * 0.055)] as [number, number, number],
        }));
      }),
    [R, legLen]
  );

  useFrame(() => {
    const f = frameRef.current;
    const lp = f ? THREE.MathUtils.clamp(f.truth.legs, 0, 1) : 0;
    const ease = lp * lp * (3 - 2 * lp);

    // Individual leg elastic + plastic honeycomb crush-core compression at touchdown!
    const crushPct = f?.truth.leg_crush_pct?.[legIdx] ?? 0;
    const legForceKn = f?.truth.leg_forces_kn?.[legIdx] ?? 0;
    const compressionM =
      lp > 0.85
        ? Math.min(maxStrokeM, (crushPct / 100) * maxStrokeM * 0.75 + Math.min(0.18, legForceKn / 2200))
        : 0;
    const angleCompress = (compressionM / Math.max(legLen, 1)) * 0.85;
    const deployAngle = stowedAngle + ease * (deployedAngle - stowedAngle) - angleCompress;

    if (whiteShadowRef.current) {
      // Strictly concealed behind closed aero leg fairing when stowed (zero edge slivers!)
      whiteShadowRef.current.visible = lp > 0.008;
    }

    if (legGroupRef.current) {
      legGroupRef.current.rotation.z = -deployAngle;
    }

    // Exact 3D inverse kinematics of the 3-stage telescoping pneumatic upper strut
    const cosT = Math.cos(deployAngle);
    const sinT = Math.sin(deployAngle);
    const clevisX = hingeX + tipClevisLocalX * cosT + tipClevisLocalY * sinT;
    const clevisY = hingeY - tipClevisLocalX * sinT + tipClevisLocalY * cosT;
    const dxP = clevisX - upperAnchorX;
    const dyP = clevisY - upperAnchorY;
    const pistonLen = Math.max(0.15, Math.hypot(dxP, dyP));
    const pistonAngle = Math.atan2(dxP, dyP);

    if (pistonGroupRef.current) {
      // Completely hidden inside hollow aero fairing when stowed (zero depth-buffer bleed at long distance!)
      pistonGroupRef.current.visible = lp > 0.006;
      pistonGroupRef.current.rotation.z = -pistonAngle;
    }

    const len1 = Math.min(pistonLen * 0.94, stage1MaxLen);
    const rem = Math.max(0.01, pistonLen - len1);
    const len2Exposed = rem * 0.54;
    const stage2Start = len1 * 0.82;
    const stage2End = len1 + len2Exposed;
    const stage2Len = Math.max(0.05, stage2End - stage2Start);
    const stage3Start = Math.max(len1 * 0.88, stage2End - R * 0.16);
    const stage3Len = Math.max(0.05, pistonLen - stage3Start);

    if (stage1Ref.current) {
      stage1Ref.current.scale.y = len1;
      stage1Ref.current.position.y = len1 * 0.5;
    }
    if (collar1Ref.current) {
      collar1Ref.current.position.y = len1;
    }
    if (stage2Ref.current) {
      stage2Ref.current.visible = rem > R * 0.06;
      stage2Ref.current.scale.y = stage2Len;
      stage2Ref.current.position.y = stage2Start + stage2Len * 0.5;
    }
    if (collar2Ref.current) {
      collar2Ref.current.visible = rem > R * 0.12;
      collar2Ref.current.position.y = stage2End;
    }
    if (stage3Ref.current) {
      stage3Ref.current.visible = rem > R * 0.12;
      stage3Ref.current.scale.y = stage3Len;
      stage3Ref.current.position.y = stage3Start + stage3Len * 0.5;
    }
    if (tipClevisRef.current) {
      tipClevisRef.current.position.y = pistonLen;
    }

    // Low-profile articulated Falcon 9 landing skid shoe tucked cleanly beneath the tapered leg tip
    if (footpadRef.current) {
      const tipX = hingeX + shoeOut * cosT + legLen * sinT - sinT * R * 0.085;
      const tipY = hingeY - shoeOut * sinT + legLen * cosT - cosT * R * 0.04;
      footpadRef.current.position.set(tipX, Math.max(footY, tipY) + shoeH * 0.42, 0);
      footpadRef.current.rotation.z = -(1 - ease) * 1.35;
      footpadRef.current.visible = lp > 0.14;
    }
  });

  return (
    <group>
      {/* Iconic Falcon 9 Block 5 Clean White Soot-Shadow Hull Recess (revealed when leg deploys!) */}
      <mesh ref={whiteShadowRef} geometry={whiteShadowGeom} receiveShadow visible={false}>
        <meshStandardMaterial
          color={isOrbital ? '#eaeef3' : '#dce1e8'}
          roughness={0.44}
          metalness={0.08}
        />
      </mesh>

      {/* Dark Carbon/Titanium Sculpted Rounded Upper Aerodynamic Nose Fairing Cap */}
      <mesh position={[0, hingeY + legLen * 0.935, 0]} geometry={aeroHoodGeom} castShadow receiveShadow>
        <meshStandardMaterial color="#363b44" roughness={0.46} metalness={0.52} />
      </mesh>

      {/* Twin Wide-Spaced Machined Titanium Octaweb Base Hinge Knuckles & Pivot Pins */}
      {([-1, 1] as const).map((side) => (
        <group key={side} position={[hingeX - R * 0.03, hingeY, side * R * 0.385]}>
          <mesh castShadow>
            <boxGeometry args={[R * 0.16, R * 0.22, R * 0.11]} />
            <meshStandardMaterial color="#252a33" roughness={0.42} metalness={0.78} />
          </mesh>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[R * 0.042, R * 0.042, R * 0.16, 10]} />
            <meshStandardMaterial color="#94a3b8" roughness={0.26} metalness={0.9} />
          </mesh>
        </group>
      ))}

      {/* Upper Fuselage Piston Gimbal Clevis Bracket (bolted mid-way up the white hull panel) */}
      <group position={[upperAnchorX - R * 0.03, upperAnchorY, 0]}>
        <mesh castShadow>
          <boxGeometry args={[R * 0.14, R * 0.22, R * 0.24]} />
          <meshStandardMaterial color="#1e222a" roughness={0.4} metalness={0.74} />
        </mesh>
        <mesh position={[R * 0.04, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[R * 0.055, R * 0.055, R * 0.28, 12]} />
          <meshStandardMaterial color="#9aa4b2" roughness={0.24} metalness={0.9} />
        </mesh>
      </group>

      {/* Sculpted Hollow Carbon-Fiber A-Frame Lower Leg */}
      <group ref={legGroupRef} position={[hingeX, hingeY, 0]}>
        {/* Outer Curved Tapered Carbon-Weave Aerodynamic Fairing Shell */}
        <mesh geometry={fairingGeom} castShadow receiveShadow>
          <meshStandardMaterial
            map={carbonTex.map}
            roughnessMap={carbonTex.roughnessMap}
            bumpMap={carbonTex.bumpMap}
            bumpScale={0.018}
            color="#f0f3f7"
            roughness={0.78}
            metalness={0.26}
          />
        </mesh>

        {/* Twin Converging Structural Carbon-Fiber A-Frame Side Spars (visible inside open V-yoke!) */}
        {sideSpars.map((sp) => (
          <mesh
            key={sp.side}
            position={[sp.mid.x, sp.mid.y, sp.mid.z]}
            quaternion={sp.quat}
            castShadow
          >
            <cylinderGeometry args={[R * 0.042, R * 0.058, sp.len, 8]} />
            <meshStandardMaterial color="#1a1e24" roughness={0.42} metalness={0.55} />
          </mesh>
        ))}

        {/* Internal Transverse Structural Ribs & Tip Clevis Reinforcement Bulkhead */}
        {crossRibs.map((rib) => (
          <mesh key={rib.u} position={[rib.x, rib.y, 0]} castShadow>
            <boxGeometry args={[R * 0.065, R * 0.075, rib.w]} />
            <meshStandardMaterial color="#272c35" roughness={0.45} metalness={0.68} />
          </mesh>
        ))}

        {/* 4 Side Hold-Down Aerodynamic Latch Ears (matching white hull shadow cutouts!) */}
        {latchTabs.map((lt) => (
          <mesh key={lt.key} position={lt.pos} castShadow>
            <boxGeometry args={[R * 0.055, R * 0.22, R * 0.12]} />
            <meshStandardMaterial color="#22262f" roughness={0.44} metalness={0.52} />
          </mesh>
        ))}
      </group>

      {/* Authentic 3-Stage Telescoping Pneumatic Carbon/Titanium Upper Strut */}
      <group ref={pistonGroupRef} position={[upperAnchorX, upperAnchorY, 0]}>
        {/* Stage 1: Outer Carbon-Fiber Pneumatic Barrel */}
        <mesh ref={stage1Ref} castShadow>
          <cylinderGeometry args={[R * 0.066, R * 0.074, 1, 14]} />
          <meshStandardMaterial color="#181c22" roughness={0.44} metalness={0.42} />
        </mesh>
        {/* Stage 1 Machined Titanium Collet Collar */}
        <mesh ref={collar1Ref}>
          <cylinderGeometry args={[R * 0.078, R * 0.078, R * 0.11, 14]} />
          <meshStandardMaterial color="#737d8c" roughness={0.28} metalness={0.86} />
        </mesh>

        {/* Stage 2: Mid Anodized Gunmetal Telescoping Tube */}
        <mesh ref={stage2Ref} castShadow>
          <cylinderGeometry args={[R * 0.052, R * 0.056, 1, 12]} />
          <meshStandardMaterial color="#252b34" roughness={0.38} metalness={0.68} />
        </mesh>
        {/* Stage 2 Locking Seal Collet Ring */}
        <mesh ref={collar2Ref}>
          <cylinderGeometry args={[R * 0.062, R * 0.062, R * 0.09, 12]} />
          <meshStandardMaterial color="#6e7785" roughness={0.3} metalness={0.84} />
        </mesh>

        {/* Stage 3: Inner Satin Dark Titanium-Alloy Crush-Core Piston Rod (zero bright chrome glare!) */}
        <mesh ref={stage3Ref} castShadow>
          <cylinderGeometry args={[R * 0.039, R * 0.041, 1, 12]} />
          <meshStandardMaterial color="#3c4450" roughness={0.36} metalness={0.76} />
        </mesh>

        {/* Lower Forked Tip Clevis Knuckle locking into A-frame tip pocket */}
        <mesh ref={tipClevisRef}>
          <boxGeometry args={[R * 0.11, R * 0.14, R * 0.14]} />
          <meshStandardMaterial color="#2f3642" roughness={0.4} metalness={0.78} />
        </mesh>
      </group>

      {/* Compact Integrated Falcon 9 Landing Tip Skid Shoe */}
      <group ref={footpadRef}>
        <mesh castShadow receiveShadow>
          <boxGeometry args={[R * 0.24, shoeH * 0.85, R * 0.2]} />
          <meshStandardMaterial color="#20242c" roughness={0.48} metalness={0.62} />
        </mesh>
        <mesh position={[0, -shoeH * 0.36, 0]}>
          <boxGeometry args={[R * 0.26, shoeH * 0.24, R * 0.22]} />
          <meshStandardMaterial color="#586270" roughness={0.38} metalness={0.8} />
        </mesh>
      </group>
    </group>
  );
};

/**
 * Regenerative Inconel Engine Nozzle Bell with cooling bands, live throat glow & radiative afterglow
 */
const EngineBell: React.FC<{
  radius: number;
  height: number;
  engineBit?: number;
  frameRef?: React.MutableRefObject<TelemetryFrame | null>;
}> = ({ radius, height, engineBit, frameRef }) => {
  const glowMeshRef = useRef<THREE.Mesh>(null);
  const glowMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const bellMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const heatRef = useRef(0);

  useFrame((_, rawDelta) => {
    if (engineBit === undefined || !frameRef) return;
    const dt = Math.min(rawDelta, 0.05);
    const f = frameRef.current;
    const mask = f ? (f.truth.eng_mask ?? (f.truth.throttle > 0.02 ? 1 : 0)) : 0;
    const lit = (mask & (1 << engineBit)) !== 0;
    const th = lit && f ? f.truth.throttle : 0;

    // Thermal inertia: bell heats up quickly during burn and glows cherry-orange after MECO!
    heatRef.current += (th - heatRef.current) * Math.min(1, dt * (th > heatRef.current ? 3.5 : 0.35));

    if (glowMeshRef.current && glowMatRef.current) {
      glowMeshRef.current.visible = th > 0.02;
      glowMatRef.current.opacity = 0.78 * th;
    }
    if (bellMatRef.current) {
      const h = Math.max(0, heatRef.current - 0.08);
      bellMatRef.current.emissive.setRGB(h * 1.15, h * 0.28, h * 0.04);
    }
  });

  return (
    <group>
      <mesh position={[0, -height * 0.5, 0]} castShadow>
        <cylinderGeometry args={[radius * 0.44, radius, height, 24, 1, true]} />
        <meshStandardMaterial
          ref={bellMatRef}
          color="#2e333c"
          roughness={0.32}
          metalness={0.88}
          side={THREE.DoubleSide}
        />
      </mesh>
      {[0.25, 0.58, 0.88].map((f, i) => (
        <mesh key={i} position={[0, -height * f, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[radius * (0.44 + 0.56 * f) * 1.015, radius * 0.032, 8, 22]} />
          <meshStandardMaterial color="#525a66" roughness={0.28} metalness={0.92} />
        </mesh>
      ))}
      {engineBit !== undefined && (
        <mesh ref={glowMeshRef} position={[0, -height * 0.28, 0]} visible={false}>
          <cylinderGeometry args={[radius * 0.36, radius * 0.72, height * 0.45, 18, 1, true]} />
          <meshBasicMaterial
            ref={glowMatRef}
            color={THROAT_GLOW_COLOR}
            transparent
            opacity={0}
            side={THREE.BackSide}
            toneMapped={false}
          />
        </mesh>
      )}
    </group>
  );
};

export const BoosterMesh: React.FC<BoosterMeshProps> = ({
  frameRef,
  vehicle,
  showGhostEskf,
  showVectors,
}) => {
  const H = vehicle.height_m;
  const R = vehicle.diameter_m * 0.5;
  const isOrbital = vehicle.height_m > 25;
  const hasGridFins = vehicle.has_grid_fins ?? isOrbital;

  const pbr = useMemo(() => getBoosterPbrTextures(isOrbital), [isOrbital]);
  const carbonLegTex = useMemo(() => getCarbonLegPbrTextures(), []);

  const rootVisRef = useRef<THREE.Group>(null);
  const trueGroupRef = useRef<THREE.Group>(null);
  const cgShiftRef = useRef<THREE.Group>(null);
  const gimbalGroupRef = useRef<THREE.Group>(null);
  const fuselageMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const octawebMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const machConeRef = useRef<THREE.Mesh>(null);
  const machConeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: MACH_CONE_VERT,
        fragmentShader: MACH_CONE_FRAG,
        uniforms: { uIntensity: { value: 0 }, uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    []
  );

  // Kinematically anchored TVC hydraulic actuators
  const strut0Ref = useRef<THREE.Mesh>(null);
  const strut1Ref = useRef<THREE.Mesh>(null);

  // SpaceX Cold-Gas Nitrogen RCS Volumetric Supersonic Plumes + Expanding Vapour Puff Pool
  const rcsRoll0Ref = useRef<THREE.Mesh>(null);
  const rcsRoll1Ref = useRef<THREE.Mesh>(null);
  const rcsPitchRef = useRef<THREE.Mesh>(null);
  const rcsYawRef = useRef<THREE.Mesh>(null);
  const rcsPuffMeshRef = useRef<THREE.InstancedMesh>(null);
  const rcsEnvRef = useRef({ roll: 0, rollSign: 1, pitch: 0, pitchSign: 1, yaw: 0, yawSign: 1, spawnAcc: 0, rng: 1337 });

  // Open flaring cylinder anchored with tiny nozzle throat at y = 0 and wide expansion flare at y = +len
  const rcsRollGeom = useMemo(() => {
    const len = R * 3.8;
    const g = new THREE.CylinderGeometry(R * 0.72, R * 0.045, len, 20, 14, true);
    g.translate(0, len * 0.5, 0);
    return g;
  }, [R]);
  const rcsAttGeom = useMemo(() => {
    const len = R * 4.9;
    const g = new THREE.CylinderGeometry(R * 0.92, R * 0.05, len, 22, 16, true);
    g.translate(0, len * 0.5, 0);
    return g;
  }, [R]);

  const makeRcsMat = (len: number) =>
    new THREE.ShaderMaterial({
      vertexShader: RCS_VERT,
      fragmentShader: RCS_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uLen: { value: len },
        uSlipLocal: { value: new THREE.Vector3(0, 0, 0) },
        uCoreColor: { value: RCS_CORE_COLOR },
        uMistColor: { value: RCS_MIST_COLOR },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

  const rcsRoll0Mat = useMemo(() => makeRcsMat(R * 3.8), [R]);
  const rcsRoll1Mat = useMemo(() => makeRcsMat(R * 3.8), [R]);
  const rcsPitchMat = useMemo(() => makeRcsMat(R * 4.9), [R]);
  const rcsYawMat = useMemo(() => makeRcsMat(R * 4.9), [R]);
  const rcsPuffTex = useMemo(() => getRcsPuffTexture(), []);
  const rcsPuffSlots = useMemo<RcsPuffSlot[]>(
    () =>
      Array.from({ length: RCS_PUFF_COUNT }, () => ({
        active: false,
        age: 0,
        life: 0.55,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        baseScale: 0.8,
        rot: 0,
        rotSpeed: 0,
        strength: 1,
      })),
    []
  );
  const rcsPuffNextIdx = useRef(0);

  const estGroupRef = useRef<THREE.Group>(null);
  const estCgShiftRef = useRef<THREE.Group>(null);
  const ellipsoidRef = useRef<THREE.Mesh>(null);
  const eskfLineGeom = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    return g;
  }, []);
  const eskfLineMat = useMemo(() => new THREE.LineBasicMaterial({ color: '#60a5fa' }), []);
  const eskfLineObj = useMemo(() => new THREE.Line(eskfLineGeom, eskfLineMat), [eskfLineGeom, eskfLineMat]);

  const vecGroupRef = useRef<THREE.Group>(null);
  const windArrow = useMemo(
    () => new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, H * 0.25, 0), 10, 0x3b82f6, 4.5, 2.2),
    [H]
  );
  const aeroArrow = useMemo(
    () => new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 10, 0xf59e0b, 4.2, 2.0),
    []
  );
  const velArrow = useMemo(
    () => new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 0), 10, 0x22d3ee, 4.5, 2.0),
    []
  );
  const thrustArrow = useMemo(
    () => new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -H * 0.35, 0), 10, 0xef4444, 5.0, 2.4),
    [H]
  );

  useEffect(() => {
    return () => {
      rcsRollGeom.dispose();
      rcsAttGeom.dispose();
      rcsRoll0Mat.dispose();
      rcsRoll1Mat.dispose();
      rcsPitchMat.dispose();
      rcsYawMat.dispose();
      machConeMat.dispose();
      eskfLineGeom.dispose();
      eskfLineMat.dispose();
    };
  }, [rcsRollGeom, rcsAttGeom, rcsRoll0Mat, rcsRoll1Mat, rcsPitchMat, rcsYawMat, machConeMat, eskfLineGeom, eskfLineMat]);

  // Zero-allocation scratch objects for 60-144 FPS useFrame
  const _truePos = useMemo(() => new THREE.Vector3(), []);
  const _trueQuat = useMemo(() => new THREE.Quaternion(), []);
  const _invTrueQuat = useMemo(() => new THREE.Quaternion(), []);
  const _estPos = useMemo(() => new THREE.Vector3(), []);
  const _estQuat = useMemo(() => new THREE.Quaternion(), []);
  const _vecTmp = useMemo(() => new THREE.Vector3(), []);
  const _lugA = useMemo(() => new THREE.Vector3(), []);
  const _lugB = useMemo(() => new THREE.Vector3(), []);
  const _mid = useMemo(() => new THREE.Vector3(), []);
  const _dir = useMemo(() => new THREE.Vector3(), []);
  const _up = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  const _qNoz = useMemo(() => new THREE.Quaternion(), []);
  const _eulNoz = useMemo(() => new THREE.Euler(), []);
  const _puffDummy = useMemo(() => new THREE.Object3D(), []);
  const _puffQuat = useMemo(() => new THREE.Quaternion(), []);
  const _puffRotQ = useMemo(() => new THREE.Quaternion(), []);
  const _puffColor = useMemo(() => new THREE.Color(), []);
  const _zAxis = useMemo(() => new THREE.Vector3(0, 0, 1), []);
  const _jetDirTmp = useMemo(() => new THREE.Vector3(), []);
  const _slipBodyTmp = useMemo(() => new THREE.Vector3(), []);
  const _slipLocalTmp = useMemo(() => new THREE.Vector3(), []);
  const _jetQuatTmp = useMemo(() => new THREE.Quaternion(), []);

  const maxBellClearance = Math.max(0.55, Math.abs(vehicle.leg_touchdown_z_m) * 0.48);
  const mainNozzleR = isOrbital ? R * 0.28 : R * 0.42;
  const mainNozzleH = Math.min(isOrbital ? R * 0.6 : R * 0.72, maxBellClearance);
  const outerNozzleH = Math.min(R * 0.5, maxBellClearance * 0.88);
  const outerRingR = R * 0.65;

  useFrame(({ clock, camera }, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const elapsed = clock.getElapsedTime();
    const f = frameRef.current;
    if (!rootVisRef.current) return;
    rootVisRef.current.visible = f !== null;
    if (!f) return;

    enuToThreeInto(f.truth.pos, _truePos);
    enuQuatToThreeInto(f.truth.quat, _trueQuat);
    const cgZ = f.truth.cg_z;

    if (trueGroupRef.current) {
      trueGroupRef.current.position.copy(_truePos);
      trueGroupRef.current.quaternion.copy(_trueQuat);
    }
    if (cgShiftRef.current) {
      cgShiftRef.current.position.y = -cgZ;
    }

    // Subtle X-ray translucency when Ghost ESKF is enabled so 20 cm 3-sigma ellipsoid stays visible!
    if (fuselageMatRef.current) {
      const wantXray = showGhostEskf;
      if (fuselageMatRef.current.transparent !== wantXray) {
        fuselageMatRef.current.transparent = wantXray;
        fuselageMatRef.current.opacity = wantXray ? 0.55 : 1.0;
        fuselageMatRef.current.needsUpdate = true;
      }
    }

    // Windward octaweb re-entry compression plasma glow + < 30 m AGL deck flame recirculation glow!
    if (octawebMatRef.current) {
      const heatKw = f.truth.heat_kw ?? 0;
      const recircKw = f.truth.recirc_kw ?? 0;
      const aeroGlow = f.truth.mach > 1.05 ? THREE.MathUtils.clamp((heatKw - 6) / 28, 0, 1.2) : 0;
      const deckGlow = THREE.MathUtils.clamp(recircKw / 140, 0, 0.95);
      const totalGlow = Math.max(aeroGlow, deckGlow);
      octawebMatRef.current.emissive.setRGB(totalGlow * 1.45, totalGlow * 0.48, totalGlow * 0.10);
    }

    // Prandtl-Glauert transonic condensation vapor cone around interstage (Mach 0.89..1.11, AGL < 14 km)
    if (machConeRef.current) {
      const m = f.truth.mach;
      const transonic = Math.exp(-Math.pow((m - 1.0) / 0.068, 2));
      const humidMask = THREE.MathUtils.clamp(1 - f.truth.agl / 14500, 0, 1);
      const coneIntensity = transonic * humidMask;
      machConeRef.current.visible = coneIntensity > 0.03;
      machConeMat.uniforms.uIntensity.value = coneIntensity;
      machConeMat.uniforms.uTime.value = elapsed;
    }

    const gimbalYRad = (f.truth.gimbal_y_deg * Math.PI) / 180;
    const gimbalZRad = (f.truth.gimbal_z_deg * Math.PI) / 180;
    const visRotX = gimbalZRad * 1.45;
    const visRotZ = -gimbalYRad * 1.45;
    if (gimbalGroupRef.current) {
      gimbalGroupRef.current.rotation.set(visRotX, 0, visRotZ);
    }

    // Kinematically exact TVC actuator struts connecting fixed skirt lug to moving nozzle collar
    _eulNoz.set(visRotX, 0, visRotZ);
    _qNoz.setFromEuler(_eulNoz);
    const updateStrut = (mesh: THREE.Mesh | null, ax: number, az: number) => {
      if (!mesh) return;
      _lugA.set(ax * mainNozzleR * 1.55, 0.08, az * mainNozzleR * 1.55);
      _lugB.set(ax * mainNozzleR * 0.72, -mainNozzleH * 0.44, az * mainNozzleR * 0.72).applyQuaternion(_qNoz);
      _mid.copy(_lugA).add(_lugB).multiplyScalar(0.5);
      _dir.copy(_lugB).sub(_lugA);
      const len = Math.max(0.05, _dir.length());
      mesh.position.copy(_mid);
      mesh.scale.set(1, len, 1);
      mesh.quaternion.setFromUnitVectors(_up, _dir.divideScalar(len));
    };
    updateStrut(strut0Ref.current, 1, 0);
    updateStrut(strut1Ref.current, 0, 1);

    // ===================== SPACEX COLD-GAS NITROGEN RCS ANIMATION =====================
    // Strictly safed OFF on ground / touchdown / abort (SIL integrity!)
    const mode = f.fsw.mode;
    const rcsAllowed =
      f.truth.agl > 3.5 &&
      mode !== 'TOUCHDOWN_SHUTDOWN' &&
      mode !== 'LANDED' &&
      mode !== 'ABORT' &&
      mode !== 'PREFLIGHT';

    const env = rcsEnvRef.current;
    let rollTarget = 0;
    let pitchTarget = 0;
    let yawTarget = 0;

    if (rcsAllowed) {
      const rcsRoll = f.truth.rcs_nm ?? 0;
      const rcsX = f.truth.rcs_xy_nm?.[0] ?? 0;
      const rcsY = f.truth.rcs_xy_nm?.[1] ?? 0;

      // Primary physical C++ RCS torque channels
      if (Math.abs(rcsRoll) > 90) {
        rollTarget = THREE.MathUtils.clamp(Math.abs(rcsRoll) / 3800, 0.28, 1.0);
        env.rollSign = rcsRoll >= 0 ? 1 : -1;
      }
      if (Math.abs(rcsY) > 350) {
        pitchTarget = THREE.MathUtils.clamp(Math.abs(rcsY) / 28000, 0.32, 1.0);
        env.pitchSign = rcsY > 0 ? -1 : 1;
      }
      if (Math.abs(rcsX) > 350) {
        yawTarget = THREE.MathUtils.clamp(Math.abs(rcsX) / 28000, 0.32, 1.0);
        env.yawSign = rcsX > 0 ? 1 : -1;
      }

      // Authentic Falcon-9 short pulsed N2 cold-gas attitude-trim puffs during high-rate descent slews
      const omX = f.truth.omega?.[0] ?? 0;
      const omY = f.truth.omega?.[1] ?? 0;
      const omZ = f.truth.omega?.[2] ?? 0;
      const pulseA = Math.sin(elapsed * 15.0) > 0.28 ? 1.0 : 0.0;
      const pulseB = Math.sin(elapsed * 12.5 + 1.9) > 0.35 ? 1.0 : 0.0;
      if (pitchTarget < 0.05 && Math.abs(omY) > 0.048 && pulseA > 0.5) {
        pitchTarget = THREE.MathUtils.clamp((Math.abs(omY) - 0.04) * 2.8, 0.24, 0.62);
        env.pitchSign = omY > 0 ? 1 : -1;
      }
      if (yawTarget < 0.05 && Math.abs(omX) > 0.048 && pulseB > 0.5) {
        yawTarget = THREE.MathUtils.clamp((Math.abs(omX) - 0.04) * 2.8, 0.24, 0.62);
        env.yawSign = omX > 0 ? -1 : 1;
      }
      if (rollTarget < 0.05 && Math.abs(omZ) > 0.025 && pulseA > 0.5) {
        rollTarget = THREE.MathUtils.clamp(Math.abs(omZ) * 8.0, 0.22, 0.52);
        env.rollSign = omZ > 0 ? -1 : 1;
      }
    }

    // Crisp solenoid valve attack (fast open, organic ~0.11s nitrogen trail decay)
    const smoothEnv = (cur: number, tgt: number) =>
      cur + (tgt - cur) * Math.min(1, dt * (tgt > cur ? 28.0 : 10.5));
    env.roll = smoothEnv(env.roll, rollTarget);
    env.pitch = smoothEnv(env.pitch, pitchTarget);
    env.yaw = smoothEnv(env.yaw, yawTarget);

    // Compute booster-body relative airflow slipstream vector (-vel_body) to curve N2 plumes realistically
    _invTrueQuat.copy(_trueQuat).invert();
    enuToThreeInto(f.truth.vel, _slipBodyTmp);
    _slipBodyTmp.applyQuaternion(_invTrueQuat).multiplyScalar(-1);
    const airSpeed = _slipBodyTmp.length();
    const slipBendMag = THREE.MathUtils.clamp(airSpeed / 115.0, 0, 1.35) * R * 1.15;
    if (airSpeed > 1.0) {
      _slipBodyTmp.divideScalar(airSpeed).multiplyScalar(slipBendMag);
    } else {
      _slipBodyTmp.set(0, 0, 0);
    }

    const updateJet = (
      mesh: THREE.Mesh | null,
      mat: THREE.ShaderMaterial,
      intensity: number,
      ox: number,
      oz: number,
      dx: number,
      dz: number
    ) => {
      mat.uniforms.uTime.value = elapsed;
      mat.uniforms.uIntensity.value = intensity;
      if (!mesh) return;
      const active = intensity > 0.015;
      mesh.visible = active;
      if (!active) return;
      mesh.position.set(ox, 0, oz);
      _jetDirTmp.set(dx, 0, dz).normalize();
      _jetQuatTmp.setFromUnitVectors(_up, _jetDirTmp);
      mesh.quaternion.copy(_jetQuatTmp);
      const lenScale = 0.65 + 0.55 * intensity;
      mesh.scale.set(0.75 + 0.35 * intensity, lenScale, 0.75 + 0.35 * intensity);
      // Transform body slipstream vector into jet-local coordinates
      _slipLocalTmp.copy(_slipBodyTmp).applyQuaternion(_jetQuatTmp.invert());
      mat.uniforms.uSlipLocal.value.copy(_slipLocalTmp);
    };

    const podOff = R * 1.09;
    updateJet(rcsRoll0Ref.current, rcsRoll0Mat, env.roll, podOff, env.rollSign * R * 0.14, 0, env.rollSign);
    updateJet(rcsRoll1Ref.current, rcsRoll1Mat, env.roll, -podOff, -env.rollSign * R * 0.14, 0, -env.rollSign);
    updateJet(rcsPitchRef.current, rcsPitchMat, env.pitch, env.pitchSign * podOff, 0, env.pitchSign, 0);
    updateJet(rcsYawRef.current, rcsYawMat, env.yaw, 0, env.yawSign * podOff, 0, env.yawSign);

    // Spawn expanding billowing cold-gas nitrogen vapour puffs from every firing thruster
    const rand = () => {
      env.rng = (env.rng * 1664525 + 1013904223) >>> 0;
      return env.rng / 4294967296;
    };
    const spawnPuff = (ox: number, oz: number, dx: number, dz: number, strength: number) => {
      const slot = rcsPuffSlots[rcsPuffNextIdx.current % RCS_PUFF_COUNT];
      rcsPuffNextIdx.current++;
      slot.active = true;
      slot.age = 0;
      slot.life = 0.38 + rand() * 0.34;
      slot.pos.set(ox + dx * R * 0.25, (rand() - 0.5) * 0.25, oz + dz * R * 0.25);
      const jetSpd = (18.0 + rand() * 11.0) * (0.65 + 0.45 * strength);
      const spread = 0.22;
      slot.vel.set(
        dx * jetSpd + (rand() - 0.5) * jetSpd * spread,
        (rand() - 0.5) * jetSpd * spread,
        dz * jetSpd + (rand() - 0.5) * jetSpd * spread
      );
      slot.baseScale = R * (0.42 + rand() * 0.28) * (0.7 + 0.4 * strength);
      slot.rot = rand() * Math.PI * 2;
      slot.rotSpeed = (rand() - 0.5) * 3.2;
      slot.strength = strength;
    };

    const totalRcs = env.roll + env.pitch + env.yaw;
    if (totalRcs > 0.08) {
      env.spawnAcc += dt * (46 + 38 * Math.min(1.8, totalRcs));
      while (env.spawnAcc >= 1.0) {
        env.spawnAcc -= 1.0;
        if (env.roll > 0.08) {
          spawnPuff(podOff, env.rollSign * R * 0.14, 0, env.rollSign, env.roll);
          spawnPuff(-podOff, -env.rollSign * R * 0.14, 0, -env.rollSign, env.roll);
        }
        if (env.pitch > 0.08) {
          spawnPuff(env.pitchSign * podOff, 0, env.pitchSign, 0, env.pitch);
        }
        if (env.yaw > 0.08) {
          spawnPuff(0, env.yawSign * podOff, 0, env.yawSign, env.yaw);
        }
      }
    }

    // Integrate & billboard all 56 cold-gas nitrogen vapour puffs in 1 single InstancedMesh draw call
    const puffMesh = rcsPuffMeshRef.current;
    if (puffMesh) {
      // Billboard orientation in booster-body space so clouds always face the camera cleanly
      _puffQuat.copy(_invTrueQuat).multiply(camera.quaternion);
      const dragFactor = Math.exp(-dt * 4.4);
      const slipDriftX = _slipBodyTmp.x * 3.4;
      const slipDriftY = _slipBodyTmp.y * 3.4;
      const slipDriftZ = _slipBodyTmp.z * 3.4;

      for (let i = 0; i < RCS_PUFF_COUNT; i++) {
        const s = rcsPuffSlots[i];
        if (!s.active) {
          _puffDummy.scale.set(0, 0, 0);
          _puffDummy.position.set(0, 0, 0);
          _puffDummy.updateMatrix();
          puffMesh.setMatrixAt(i, _puffDummy.matrix);
          continue;
        }
        s.age += dt;
        if (s.age >= s.life) {
          s.active = false;
          _puffDummy.scale.set(0, 0, 0);
          _puffDummy.updateMatrix();
          puffMesh.setMatrixAt(i, _puffDummy.matrix);
          continue;
        }
        const u = s.age / s.life;
        s.vel.multiplyScalar(dragFactor);
        s.pos.x += (s.vel.x + slipDriftX) * dt;
        s.pos.y += (s.vel.y + slipDriftY) * dt;
        s.pos.z += (s.vel.z + slipDriftZ) * dt;
        s.rot += s.rotSpeed * dt;

        // Billow smoothly from compact puff -> wide soft dissipating nitrogen cloud
        const grow = 0.55 + 3.4 * Math.pow(u, 0.65);
        const fade = Math.sin(Math.min(1, u * 4.2) * (Math.PI * 0.5)) * Math.pow(Math.max(1 - u, 0.0001), 1.55);
        const sc = s.baseScale * grow * Math.max(0.05, fade > 0.01 ? 1 : 0);

        _puffDummy.position.copy(s.pos);
        _puffRotQ.setFromAxisAngle(_zAxis, s.rot);
        _puffDummy.quaternion.copy(_puffQuat).multiply(_puffRotQ);
        _puffDummy.scale.set(sc, sc, 1);
        _puffDummy.updateMatrix();
        puffMesh.setMatrixAt(i, _puffDummy.matrix);

        const shade = Math.max(0.02, fade * (0.75 + 0.25 * s.strength));
        _puffColor.setRGB(0.86 * shade, 0.93 * shade, 1.0 * shade);
        puffMesh.setColorAt(i, _puffColor);
      }
      puffMesh.instanceMatrix.needsUpdate = true;
      if (puffMesh.instanceColor) puffMesh.instanceColor.needsUpdate = true;
    }

    // Ghost ESKF estimate & 3-sigma covariance ellipsoid + error connector vector
    if (showGhostEskf && estGroupRef.current) {
      enuToThreeInto(f.fsw.pos, _estPos);
      enuQuatToThreeInto(f.fsw.quat, _estQuat);
      estGroupRef.current.position.copy(_estPos);
      estGroupRef.current.quaternion.copy(_estQuat);
      if (estCgShiftRef.current) estCgShiftRef.current.position.y = -cgZ;
      if (ellipsoidRef.current) {
        ellipsoidRef.current.scale.set(
          Math.max(1.2, 3 * f.fsw.pos_std[0]),
          Math.max(1.2, 3 * f.fsw.pos_std[2]),
          Math.max(1.2, 3 * f.fsw.pos_std[1])
        );
      }
      const attr = eskfLineGeom.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      arr[0] = _truePos.x;
      arr[1] = _truePos.y;
      arr[2] = _truePos.z;
      arr[3] = _estPos.x;
      arr[4] = _estPos.y;
      arr[5] = _estPos.z;
      attr.needsUpdate = true;
    }

    // 4-Vector 3D Engineering Overlay (Wind, Aero, Velocity, Thrust)
    if (showVectors && vecGroupRef.current) {
      vecGroupRef.current.position.copy(_truePos);

      enuToThreeInto(f.truth.wind, _vecTmp);
      const wLen = _vecTmp.length();
      windArrow.visible = wLen > 0.2;
      if (windArrow.visible) {
        windArrow.setDirection(_vecTmp.divideScalar(wLen));
        windArrow.setLength(Math.min(48, wLen * 2.4), 4.5, 2.2);
      }

      enuToThreeInto(f.truth.f_aero, _vecTmp);
      const aLen = _vecTmp.length();
      aeroArrow.visible = aLen > 500;
      if (aeroArrow.visible) {
        aeroArrow.setDirection(_vecTmp.divideScalar(aLen));
        aeroArrow.setLength(Math.min(48, (aLen / (vehicle.dry_mass_kg * 9.81)) * 55), 4.2, 2.0);
      }

      enuToThreeInto(f.truth.vel, _vecTmp);
      const vLen = _vecTmp.length();
      velArrow.visible = vLen > 0.5;
      if (velArrow.visible) {
        velArrow.setDirection(_vecTmp.divideScalar(vLen));
        velArrow.setLength(Math.min(54, vLen * 0.42 + 6), 4.5, 2.0);
      }

      enuToThreeInto(f.truth.f_thrust, _vecTmp);
      const tLen = _vecTmp.length();
      thrustArrow.visible = tLen > 1000;
      if (thrustArrow.visible) {
        thrustArrow.setDirection(_vecTmp.divideScalar(tLen));
        thrustArrow.setLength(Math.min(58, (tLen / Math.max(1, vehicle.max_thrust_vac_n)) * 34 + 6), 5.0, 2.4);
      }
    }
  });

  return (
    <group ref={rootVisRef} visible={false}>
      {/* ===================== TRUE 6-DoF HIGH-FIDELITY BOOSTER ===================== */}
      <group ref={trueGroupRef}>
        <group ref={cgShiftRef}>
          {/* Main Al-Li Painted + Soot-Weathered Fuselage */}
          <mesh position={[0, H * 0.44, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[R, R, H * 0.88, 40]} />
            <meshStandardMaterial
              ref={fuselageMatRef}
              map={pbr.map}
              roughnessMap={pbr.roughnessMap}
              bumpMap={pbr.bumpMap}
              bumpScale={0.03}
              roughness={0.85}
              metalness={0.18}
            />
          </mesh>

          {/* Cable Raceway & COPV Fuel Feed Conduit (45° lane cleanly between landing legs!) */}
          <group rotation={[0, Math.PI / 4, 0]}>
            <mesh position={[R * 0.995, H * 0.45, 0]} castShadow>
              <boxGeometry args={[R * 0.075, H * 0.82, R * 0.13]} />
              <meshStandardMaterial color="#cfd5de" roughness={0.48} metalness={0.25} />
            </mesh>
          </group>

          {/* Upper Carbon-Composite Interstage */}
          <mesh position={[0, H * 0.94, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[R * 0.992, R * 1.006, H * 0.12, 36]} />
            <meshStandardMaterial color="#12151a" roughness={0.52} metalness={0.34} />
          </mesh>
          <mesh position={[0, H * 0.998, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[R * 0.985, R * 0.035, 8, 36]} />
            <meshStandardMaterial color="#64748b" roughness={0.3} metalness={0.85} />
          </mesh>

          {/* Octaweb Carbon Thermal Shield & Baseplate Skirt (glows during supersonic re-entry!) */}
          <mesh position={[0, R * 0.34, 0]} castShadow>
            <cylinderGeometry args={[R * 1.012, R * 0.955, R * 0.68, 40]} />
            <meshStandardMaterial ref={octawebMatRef} color="#171a20" roughness={0.62} metalness={0.52} />
          </mesh>
          <mesh position={[0, 0.02, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <circleGeometry args={[R * 0.95, 36]} />
            <meshStandardMaterial color="#0e1014" roughness={0.75} metalness={0.45} side={THREE.DoubleSide} />
          </mesh>

          {/* Prandtl-Glauert Transonic Mach Vapor Cone (Mach ~1.0 crossing) */}
          <mesh ref={machConeRef} position={[0, H * 0.78, 0]} visible={false} material={machConeMat}>
            <cylinderGeometry args={[R * 4.4, R * 1.02, H * 0.24, 32, 1, true]} />
          </mesh>

          {/* 4 Active Titanium Lattice Grid Fins (only on grid-fin equipped vehicles) */}
          {hasGridFins &&
            [0, 1, 2, 3].map((idx) => {
              // Fin 0 (+X), Fin 1 (-X), Fin 2 (+Y -> -Z 3js), Fin 3 (-Y -> +Z 3js)
              const angles = [0, Math.PI, Math.PI / 2, -Math.PI / 2];
              return (
                <group key={idx} rotation={[0, angles[idx], 0]} position={[0, H * 0.875, 0]}>
                  <group position={[R * 0.98, 0, 0]}>
                    <TitaniumGridFin radius={R} finIdx={idx} frameRef={frameRef} />
                  </group>
                </group>
              );
            })}

          {/* SpaceX Cold-Gas Nitrogen RCS Thruster Pods, Supersonic Expansion Plumes & Billowing N2 Vapour Puffs */}
          <group position={[0, H * 0.93, 0]}>
            {/* 4 Interstage Cold-Gas Thruster Pods with Mini Nozzle Bells */}
            {[0, Math.PI / 2, Math.PI, -Math.PI / 2].map((ang, i) => (
              <group
                key={i}
                position={[Math.cos(ang) * R * 1.02, 0, Math.sin(ang) * R * 1.02]}
                rotation={[0, -ang, 0]}
              >
                <mesh castShadow>
                  <boxGeometry args={[R * 0.15, R * 0.24, R * 0.26]} />
                  <meshStandardMaterial color="#2c323c" roughness={0.38} metalness={0.78} />
                </mesh>
                {/* Outward Pitch/Yaw Mini Nozzle Bell */}
                <mesh position={[R * 0.09, 0, 0]} rotation={[0, 0, -Math.PI / 2]}>
                  <cylinderGeometry args={[R * 0.028, R * 0.052, R * 0.1, 10]} />
                  <meshStandardMaterial color="#525b68" roughness={0.28} metalness={0.9} />
                </mesh>
                {/* Tangential Roll Thruster Bells on +X/-X Pods */}
                {(i === 0 || i === 2) && (
                  <>
                    <mesh position={[R * 0.04, 0, R * 0.14]} rotation={[Math.PI / 2, 0, 0]}>
                      <cylinderGeometry args={[R * 0.022, R * 0.042, R * 0.08, 8]} />
                      <meshStandardMaterial color="#525b68" roughness={0.28} metalness={0.9} />
                    </mesh>
                    <mesh position={[R * 0.04, 0, -R * 0.14]} rotation={[-Math.PI / 2, 0, 0]}>
                      <cylinderGeometry args={[R * 0.022, R * 0.042, R * 0.08, 8]} />
                      <meshStandardMaterial color="#525b68" roughness={0.28} metalness={0.9} />
                    </mesh>
                  </>
                )}
              </group>
            ))}

            {/* 4 Volumetric Supersonic N2 Expansion Plumes (throat at pod -> wide billowing cone outward) */}
            <mesh ref={rcsRoll0Ref} visible={false} geometry={rcsRollGeom} material={rcsRoll0Mat} />
            <mesh ref={rcsRoll1Ref} visible={false} geometry={rcsRollGeom} material={rcsRoll1Mat} />
            <mesh ref={rcsPitchRef} visible={false} geometry={rcsAttGeom} material={rcsPitchMat} />
            <mesh ref={rcsYawRef} visible={false} geometry={rcsAttGeom} material={rcsYawMat} />

            {/* 56 Expanding Billowing Cold-Gas Nitrogen Vapour Puffs (1 draw call!) */}
            <instancedMesh
              ref={rcsPuffMeshRef}
              args={[undefined, undefined, RCS_PUFF_COUNT]}
              frustumCulled={false}
            >
              <planeGeometry args={[1, 1]} />
              <meshBasicMaterial
                map={rcsPuffTex}
                transparent
                opacity={0.44}
                depthWrite={false}
                blending={THREE.AdditiveBlending}
                toneMapped={false}
              />
            </instancedMesh>
          </group>

          {/* 4 Authentic Falcon 9 Block 5 Articulated A-Frame Carbon Landing Legs */}
          {[0, 1, 2, 3].map((idx) => {
            // Match C++ foot_stations order: 0 (+X), 1 (-X), 2 (+Y -> -Z 3js), 3 (-Y -> +Z 3js)
            const legAngles = [0, Math.PI, Math.PI / 2, -Math.PI / 2];
            return (
              <group key={idx} rotation={[0, legAngles[idx], 0]}>
                <ArticulatedLandingLeg
                  legIdx={idx}
                  R={R}
                  isOrbital={isOrbital}
                  legSpanRadius={vehicle.leg_span_radius_m}
                  legTouchdownZ={vehicle.leg_touchdown_z_m}
                  maxStrokeM={vehicle.leg_max_stroke_m ?? 0.85}
                  carbonTex={carbonLegTex}
                  frameRef={frameRef}
                />
              </group>
            );
          })}

          {/* Orbital Booster: 8 Peripheral Octaweb Engine Bells (bits 1 & 5 active in 1-3-1 Landing Burn!) */}
          {isOrbital &&
            Array.from({ length: 8 }).map((_, idx) => {
              const ang = (idx * Math.PI) / 4;
              const isOuterLanding = idx === 0 || idx === 4; // +X (bit 1) and -X (bit 5)
              const engineBit = idx === 0 ? 1 : idx === 4 ? 5 : undefined;
              return (
                <group key={idx} position={[Math.cos(ang) * outerRingR, 0.05, Math.sin(ang) * outerRingR]}>
                  <EngineBell radius={R * 0.22} height={outerNozzleH} engineBit={engineBit} frameRef={frameRef} />
                  {isOuterLanding && engineBit !== undefined && (
                    <ExhaustPlume
                      frameRef={frameRef}
                      nozzleRadius={R * 0.22}
                      boosterHeight={H}
                      engineBit={engineBit}
                      emitLight={false}
                    />
                  )}
                </group>
              );
            })}

          {/* Central Articulating TVC Engine Bell + Kinematically Anchored Actuators + GLSL Mach Plume */}
          <group position={[0, 0.04, 0]}>
            <mesh ref={strut0Ref}>
              <cylinderGeometry args={[0.042, 0.042, 1, 8]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.2} metalness={0.94} />
            </mesh>
            <mesh ref={strut1Ref}>
              <cylinderGeometry args={[0.042, 0.042, 1, 8]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.2} metalness={0.94} />
            </mesh>

            <group ref={gimbalGroupRef}>
              <EngineBell radius={mainNozzleR} height={mainNozzleH} engineBit={0} frameRef={frameRef} />
              <ExhaustPlume frameRef={frameRef} nozzleRadius={mainNozzleR} boosterHeight={H} engineBit={0} emitLight />
            </group>
          </group>
        </group>
      </group>

      {/* ===================== ENGINEERING OVERLAY: GHOST ESKF & 3-SIGMA ELLIPSOID ===================== */}
      {showGhostEskf && (
        <>
          <group ref={estGroupRef}>
            <group ref={estCgShiftRef}>
              <mesh position={[0, H * 0.5, 0]}>
                <cylinderGeometry args={[R * 1.08, R * 1.08, H, 16]} />
                <meshBasicMaterial color="#3b82f6" wireframe transparent opacity={0.38} depthWrite={false} />
              </mesh>
            </group>
            <mesh ref={ellipsoidRef}>
              <sphereGeometry args={[1, 18, 14]} />
              <meshBasicMaterial color="#60a5fa" transparent opacity={0.24} wireframe />
            </mesh>
          </group>
          <primitive object={eskfLineObj} frustumCulled={false} />
        </>
      )}

      {/* ===================== ENGINEERING OVERLAY: 4-VECTOR FORCE / VELOCITY / WIND ===================== */}
      {showVectors && (
        <group ref={vecGroupRef}>
          <primitive object={windArrow} />
          <primitive object={aeroArrow} />
          <primitive object={velArrow} />
          <primitive object={thrustArrow} />
        </group>
      )}
    </group>
  );
};
