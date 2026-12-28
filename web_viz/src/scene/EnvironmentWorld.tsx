import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Environment, Grid, Lightformer, Line, Text } from '@react-three/drei';
import * as THREE from 'three';
import { LandingSite, MonteCarloData, QualityPreset, SkyPreset, TelemetryFrame, Vec3Tuple } from '../types';
import { enuToThree, enuToThreeInto } from '../coords';
import {
  getAsdsDeckPbrTextures,
  getConcreteApronPbrTextures,
  getLz1PadPbrTextures,
} from './pbrTextures';

interface EnvironmentWorldProps {
  site: LandingSite;
  sky: SkyPreset;
  quality: QualityPreset;
  shadowsEnabled: boolean;
  targetPad: Vec3Tuple;
  isHopMission: boolean;
  seaState: number;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  showEngineering: boolean;
  showMcBundle: boolean;
  mcData: MonteCarloData | null;
}

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = position;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunColor;
  uniform float uSunGlow;
  uniform float uStratosphere;
  uniform float uHorizonDip;
  varying vec3 vWorldDir;

  void main() {
    vec3 dir = length(vWorldDir) > 1e-5 ? normalize(vWorldDir) : vec3(0.0, 1.0, 0.0);
    vec3 sunD = length(uSunDir) > 1e-5 ? normalize(uSunDir) : vec3(0.0, 1.0, 0.0);

    float strat = clamp(uStratosphere, 0.0, 1.0);
    float space = clamp(uStratosphere - 1.0, 0.0, 1.0);
    float glowEff = uSunGlow * (1.0 - 0.88 * space);

    // Real-life crisp sky gradient anchored to the true geometric curved-Earth horizon dip!
    vec3 zenith = mix(mix(uZenithColor, vec3(0.008, 0.014, 0.032), strat * 0.78), vec3(0.001, 0.002, 0.006), space);
    vec3 limbCol = mix(mix(uHorizonColor, vec3(0.14, 0.30, 0.54), strat * 0.65), vec3(0.12, 0.32, 0.68), space);

    float relY = max(0.0, dir.y - uHorizonDip);
    float elev = clamp(relY / max(0.2, 1.0 - uHorizonDip), 0.0, 1.0);
    // Crisp thin atmospheric airglow right above the real curved Earth edge, pure dark space above!
    vec3 col = mix(limbCol, zenith, pow(elev, mix(0.42, 0.11, space)));
    col += vec3(0.05, 0.16, 0.38) * exp(-relY * mix(18.0, 42.0, space)) * max(strat * 0.45, space);

    float sunDot = clamp(dot(dir, sunD), 0.0, 1.0);
    // Keep atmospheric scatter strictly below Bloom threshold (1.12) so Bloom NEVER blurs the horizon!
    float mie = pow(max(sunDot, 0.0001), 14.0) * 0.24 * glowEff
              + pow(max(sunDot, 0.0001), 160.0) * 0.62 * glowEff;
    float horizonGlow = exp(-relY * 14.0) * (0.16 + 0.55 * pow(max(sunDot, 0.0001), 4.0)) * glowEff;
    col = clamp(col + uSunColor * (mie + horizonGlow * 0.32), vec3(0.0), vec3(0.96));

    // Only the tight solar disk itself exceeds 1.0 for realistic crisp sun glare
    float sunDisk = smoothstep(0.99945, 0.99985, sunDot) * 2.4 * max(glowEff, 0.40);
    col += uSunColor * sunDisk;

    gl_FragColor = vec4(clamp(col, vec3(0.0), vec3(4.0)), 1.0);
  }
`;

const OCEAN_VERT = /* glsl */ `
  uniform float uTime;
  uniform vec2 uBargeCenter;
  varying vec3 vWorldPos;
  varying vec3 vEarthNormal;
  varying float vWaveH;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    // Distance outside ASDS barge hull (92m x 54m): flatten wave height cleanly around barge so waves NEVER clip or glitch into the platform!
    vec2 bEdge = abs(wp.xz - uBargeCenter) - vec2(48.0, 29.0);
    float bDist = length(max(bEdge, 0.0));
    float bargeMask = smoothstep(0.0, 24.0, bDist);

    float dCam = length(wp.xz - cameraPosition.xz);
    float atten = 1.0 / (1.0 + dCam * 0.00045);
    float w1 = sin(wp.x * 0.038 + uTime * 0.92) * cos(wp.z * 0.032 + uTime * 0.76) * 0.24;
    float w2 = sin((wp.x * 0.075 - wp.z * 0.058) + uTime * 1.38) * 0.12;
    float h = (w1 + w2) * atten * bargeMask;
    wp.y += h;
    vWaveH = h;
    vWorldPos = wp.xyz;
    vEarthNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const OCEAN_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uWaterDeep;
  uniform vec3 uWaterShallow;
  uniform vec3 uHorizonColor;
  uniform float uSunGlow;
  uniform float uStratosphere;
  uniform vec3 uPlumePos;
  uniform float uPlumeIntensity;
  varying vec3 vWorldPos;
  varying vec3 vEarthNormal;
  varying float vWaveH;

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
    vec2 p = vWorldPos.xz;
    vec3 toCam = cameraPosition - vWorldPos;
    float dist = max(length(toCam), 1.0);
    float horizDist = length(vWorldPos.xz - cameraPosition.xz);
    vec3 Ne = normalize(vEarthNormal);

    // Distance-damped water micro-normals (prevents distant Moire aliasing at high altitude)
    float detailFade = 1.0 - smoothstep(1400.0, 22000.0, horizDist);
    float eps = 0.75;
    float n0 = noise(p * 0.13 + vec2(uTime * 0.36, uTime * 0.24)) * 0.58
             + noise(p * 0.32 - vec2(uTime * 0.54, -uTime * 0.40)) * 0.28;
    float nx = noise((p + vec2(eps, 0.0)) * 0.13 + vec2(uTime * 0.36, uTime * 0.24)) * 0.58
             + noise((p + vec2(eps, 0.0)) * 0.32 - vec2(uTime * 0.54, -uTime * 0.40)) * 0.28;
    float nz = noise((p + vec2(0.0, eps)) * 0.13 + vec2(uTime * 0.36, uTime * 0.24)) * 0.58
             + noise((p + vec2(0.0, eps)) * 0.32 - vec2(uTime * 0.54, -uTime * 0.40)) * 0.28;

    float normalStrength = 0.72 * detailFade;
    vec3 N = normalize(Ne + vec3((n0 - nx) * normalStrength, 0.0, (n0 - nz) * normalStrength));
    vec3 V = toCam / dist;
    vec3 L = length(uSunDir) > 1e-5 ? normalize(uSunDir) : vec3(0.0, 1.0, 0.0);

    float ndotv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndotv, 0.0001), 4.0);
    vec3 baseWater = mix(uWaterDeep, uWaterShallow, clamp(fresnel * 0.68 + vWaveH * 0.18 + 0.16, 0.0, 1.0));

    vec3 hRaw = L + V;
    vec3 H = length(hRaw) > 1e-5 ? normalize(hRaw) : vec3(0.0, 1.0, 0.0);
    float ndoth = clamp(dot(N, H), 0.0, 1.0);
    float spec = pow(max(ndoth, 0.0001), 130.0) * 0.92 + pow(max(ndoth, 0.0001), 22.0) * 0.14;
    vec3 col = clamp(baseWater + uSunColor * spec, vec3(0.0), vec3(1.02));

    // ZERO horizon fog wall! Curved Earth drops cleanly over the real razor-sharp sea horizon.
    float grazing = pow(max(1.0 - clamp(dot(Ne, V), 0.0, 1.0), 0.0), 8.0);
    vec3 limbTint = mix(uHorizonColor, vec3(0.14, 0.34, 0.68), clamp(uStratosphere * 0.5, 0.0, 1.0));
    col = mix(col, clamp(limbTint, vec3(0.0), vec3(0.88)), grazing * 0.22);

    // Real-time rocket exhaust orange reflection across ocean waves (zero foam / zero whitecaps)
    if (uPlumeIntensity > 0.02) {
      vec3 toPlume = uPlumePos - vWorldPos;
      float pDist = max(length(toPlume), 1.0);
      vec3 Lp = toPlume / pDist;
      vec3 hpRaw = Lp + V;
      vec3 Hp = length(hpRaw) > 1e-5 ? normalize(hpRaw) : vec3(0.0, 1.0, 0.0);
      float pSpec = pow(max(clamp(dot(N, Hp), 0.0, 1.0), 0.0001), 34.0);
      float pAtten = uPlumeIntensity / (1.0 + pDist * pDist * 0.00018);
      col += vec3(1.85, 0.78, 0.22) * (pSpec * 1.35 + 0.16) * pAtten;
    }

    gl_FragColor = vec4(clamp(col, vec3(0.0), vec3(4.0)), 1.0);
  }
`;

/**
 * Real 4-Scale Concentric Satellite Curved-Earth Cape Canaveral & Florida Space Coast Shader
 * (Centered on SpaceX LZ-1, LC-13, 28.48573°N 80.54298°W — ZERO Horizon Blur / ZERO Fog Wall!):
 * - Layer 1: 3.6 km x 3.6 km   (1.76 m/px)  LZ-1, LZ-2, LC-14, Atlantic beach
 * - Layer 2: 28 km x 28 km     (13.7 m/px)  Cape Canaveral peninsula, Skid Strip, Port Canaveral, Banana River
 * - Layer 3: 220 km x 220 km   (107 m/px)   Florida Space Coast (Daytona -> Melbourne -> Orlando)
 * - Layer 4: 1,450 km x 1,450 km (708 m/px) All of Florida, Bahamas, Cuba, Georgia & deep Atlantic Ocean!
 * - Rendered on a true spherical WGS-84 curved Earth disc (R = 6,371 km, radius 1,150 km) so the horizon
 *   is 100% razor-sharp and physically curved at EVERY altitude from 0 m to 80 km — just like real life!
 */
const CAPE_CANAVERAL_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vEarthNormal;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vEarthNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CAPE_CANAVERAL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uWaterDeep;
  uniform vec3 uWaterShallow;
  uniform vec3 uHorizonColor;
  uniform float uSunGlow;
  uniform float uStratosphere;
  uniform float uAmbientLight;
  uniform vec3 uSatTint;
  uniform float uSatLoaded;
  uniform sampler2D uSatDetail;
  uniform sampler2D uSatMid;
  uniform sampler2D uSatOrbital;
  uniform sampler2D uSatFlorida;
  uniform vec2 uPadCenter;
  uniform vec3 uPlumePos;
  uniform float uPlumeIntensity;
  varying vec3 vWorldPos;
  varying vec3 vEarthNormal;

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
    vec2 p = vWorldPos.xz;
    vec3 toCam = cameraPosition - vWorldPos;
    float dist = max(length(toCam), 1.0);
    float horizDist = length(p - cameraPosition.xz);
    vec3 V = toCam / dist;
    vec3 L = length(uSunDir) > 1e-5 ? normalize(uSunDir) : vec3(0.0, 1.0, 0.0);
    vec3 Ne = normalize(vEarthNormal);

    // World offset relative to exact SpaceX LZ-1 center (+X East, -Z North -> Three.js p.y = Z South)
    vec2 rel = p - uPadCenter;
    float boxDist = max(abs(rel.x), abs(rel.y));

    // Exact metric UV projection onto all 4 concentric real satellite textures
    vec2 uvDetail  = vec2(0.5 + rel.x / 3600.0,    0.5 - rel.y / 3600.0);
    vec2 uvMid     = vec2(0.5 + rel.x / 28000.0,   0.5 - rel.y / 28000.0);
    vec2 uvOrbital = vec2(0.5 + rel.x / 220000.0,  0.5 - rel.y / 220000.0);
    vec2 uvFlorida = vec2(0.5 + rel.x / 1450000.0, 0.5 - rel.y / 1450000.0);

    vec3 sDetail  = texture2D(uSatDetail,  clamp(uvDetail,  vec2(0.002), vec2(0.998))).rgb;
    vec3 sMid     = texture2D(uSatMid,     clamp(uvMid,     vec2(0.002), vec2(0.998))).rgb;
    vec3 sOrbital = texture2D(uSatOrbital, clamp(uvOrbital, vec2(0.002), vec2(0.998))).rgb;
    vec3 sFlorida = texture2D(uSatFlorida, clamp(uvFlorida, vec2(0.002), vec2(0.998))).rgb;

    // Seamless 4-layer concentric blend: 1.76 m/px -> 13.7 m/px -> 107 m/px -> 708 m/px (Florida + Bahamas!)
    float wMid = smoothstep(1320.0, 1740.0, boxDist);
    float wOrb = smoothstep(10400.0, 13600.0, boxDist);
    float wFla = smoothstep(86000.0, 108000.0, boxDist);
    vec3 satSrgb = mix(mix(mix(sDetail, sMid, wMid), sOrbital, wOrb), sFlorida, wFla);

    // Beyond the 1,450 km Florida satellite box (725 km radius), smoothly extend into deep Atlantic / continental US
    float outMask = smoothstep(660000.0, 720000.0, boxDist);
    float isNorthWestLand = smoothstep(80000.0, 260000.0, -rel.y) * smoothstep(-40000.0, 180000.0, -rel.x);
    vec3 farFallbackSrgb = mix(vec3(0.032, 0.088, 0.138), vec3(0.095, 0.145, 0.082), isNorthWestLand);
    satSrgb = mix(satSrgb, farFallbackSrgb, outMask);
    satSrgb = mix(farFallbackSrgb, satSrgb, uSatLoaded);

    // Decode sRGB satellite orthophoto into physically linear space
    vec3 satLin = pow(max(satSrgb, vec3(0.0)), vec3(2.15));

    // Subtle sub-meter surface grain ONLY up close (< 450 m) so terrain stays crisp right beside LZ-1
    float nearFade = 1.0 - smoothstep(120.0, 650.0, horizDist);
    float micro = noise(p * 0.14) * 0.6 + noise(p * 0.42) * 0.4;
    satLin *= (1.0 + (micro - 0.5) * 0.16 * nearFade);

    // Detect real water pixels (Atlantic Ocean, Banana River, Indian River, Gulf) for subtle live solar shimmer
    float lumS = dot(satSrgb, vec3(0.299, 0.587, 0.114));
    float blueDom = (satSrgb.b - max(satSrgb.r * 1.12, satSrgb.g * 0.88));
    float waterDetect = smoothstep(0.015, 0.075, blueDom) * (1.0 - smoothstep(0.32, 0.46, lumS));

    vec3 col = satLin * uSatTint;

    if (waterDetect > 0.02) {
      float detailFade = 1.0 - smoothstep(2500.0, 32000.0, horizDist);
      float epsW = 1.2;
      float w0 = noise(p * 0.08 + vec2(uTime * 0.30, uTime * 0.18));
      float wx = noise((p + vec2(epsW, 0.0)) * 0.08 + vec2(uTime * 0.30, uTime * 0.18));
      float wz = noise((p + vec2(0.0, epsW)) * 0.08 + vec2(uTime * 0.30, uTime * 0.18));
      vec3 nW = normalize(Ne + vec3((w0 - wx) * 0.42 * detailFade, 0.0, (w0 - wz) * 0.42 * detailFade));
      vec3 hRaw = L + V;
      vec3 H = length(hRaw) > 1e-5 ? normalize(hRaw) : vec3(0.0, 1.0, 0.0);
      float specW = pow(max(clamp(dot(nW, H), 0.0, 1.0), 0.0001), 95.0) * 0.65 * uSunGlow;
      float fres = pow(max(1.0 - clamp(dot(nW, V), 0.0, 1.0), 0.0001), 4.5) * 0.12;
      col += (uSunColor * specW + uWaterShallow * fres) * waterDetect;
    }

    // Clamp non-plume surface below Bloom threshold (1.12) -> ZERO horizon glow/blur!
    col = clamp(col, vec3(0.0), vec3(1.02));

    // ZERO horizon fog wall! Only a razor-thin real-life Rayleigh limb air tint right at the curved tangent edge
    float grazing = pow(max(1.0 - clamp(dot(Ne, V), 0.0, 1.0), 0.0), 8.0);
    vec3 limbTint = mix(uHorizonColor, vec3(0.16, 0.38, 0.72), clamp(uStratosphere * 0.55, 0.0, 1.0));
    col = mix(col, clamp(limbTint, vec3(0.0), vec3(0.88)), grazing * 0.18);

    // Real-time rocket exhaust orange illumination across LZ-1 terrain & surrounding concrete apron
    if (uPlumeIntensity > 0.02) {
      vec3 toPlume = uPlumePos - vWorldPos;
      float pDist = max(length(toPlume), 1.0);
      float pAtten = uPlumeIntensity / (1.0 + pDist * pDist * 0.00022);
      col += vec3(1.75, 0.74, 0.22) * 0.45 * pAtten;
    }

    gl_FragColor = vec4(clamp(col, vec3(0.0), vec3(4.0)), 1.0);
  }
`;

function getSkyConfig(sky: SkyPreset) {
  if (sky === 'night') {
    return {
      sunDir: new THREE.Vector3(-0.35, 0.28, -0.88).normalize(),
      sunPos: [-350, 280, -880] as [number, number, number],
      sunIntensity: 0.45,
      sunColor: '#9ab4e8',
      hemiSky: '#1c2842',
      hemiGround: '#07090d',
      hemiIntensity: 0.38,
      zenith: new THREE.Color('#04060c'),
      horizon: new THREE.Color('#0c1220'),
      sunShaderCol: new THREE.Color('#6a8bc4'),
      sunGlow: 0.22,
      waterDeep: new THREE.Color('#03070e'),
      waterShallow: new THREE.Color('#0b1829'),
      outerGround: new THREE.Color('#0b1119'),
      fog: '#0c1220',
      floodlightIntensity: 1900,
    };
  }
  if (sky === 'day') {
    return {
      sunDir: new THREE.Vector3(0.45, 0.62, 0.64).normalize(),
      sunPos: [450, 620, 640] as [number, number, number],
      sunIntensity: 2.35,
      sunColor: '#fff8ec',
      hemiSky: '#90c2f8',
      hemiGround: '#1f2937',
      hemiIntensity: 0.72,
      zenith: new THREE.Color('#133b72'),
      horizon: new THREE.Color('#7ca8cf'),
      sunShaderCol: new THREE.Color('#fff1d6'),
      sunGlow: 0.78,
      waterDeep: new THREE.Color('#092038'),
      waterShallow: new THREE.Color('#1d4b6e'),
      outerGround: new THREE.Color('#28382c'),
      fog: '#7ca8cf',
      floodlightIntensity: 0,
    };
  }
  return {
    sunDir: new THREE.Vector3(-0.68, 0.145, -0.72).normalize(),
    sunPos: [-680, 145, -720] as [number, number, number],
    sunIntensity: 2.15,
    sunColor: '#ffbe82',
    hemiSky: '#6b8ab8',
    hemiGround: '#1e222b',
    hemiIntensity: 0.78,
    zenith: new THREE.Color('#0b1326'),
    horizon: new THREE.Color('#4a3533'),
    sunShaderCol: new THREE.Color('#ff8e47'),
    sunGlow: 1.15,
    waterDeep: new THREE.Color('#06101c'),
    waterShallow: new THREE.Color('#1e2d3f'),
    outerGround: new THREE.Color('#1b221e'),
    fog: '#4a3533',
    floodlightIntensity: 1100,
  };
}

const FLOOD_ON_COLOR = new THREE.Color(2.4, 2.2, 1.8);
const FLOOD_OFF_COLOR = new THREE.Color('#64748b');

const SkyIBL: React.FC<{
  sky: SkyPreset;
  quality: QualityPreset;
  hemiSky: string;
  sunColor: string;
  sunPos: [number, number, number];
}> = React.memo(({ sky, quality, hemiSky, sunColor, sunPos }) => (
  <Environment resolution={quality === 'performance' ? 64 : 128}>
    <Lightformer
      form="ring"
      intensity={sky === 'night' ? 0.5 : 1.6}
      color={hemiSky}
      position={[0, 12, 0]}
      rotation={[Math.PI / 2, 0, 0]}
      scale={24}
    />
    <Lightformer
      form="circle"
      intensity={sky === 'night' ? 0.8 : 4.2}
      color={sunColor}
      position={sunPos}
      scale={12}
    />
    <Lightformer
      form="rect"
      intensity={sky === 'night' ? 0.55 : 1.35}
      color="#cbd5e1"
      position={[180, 110, 220]}
      rotation={[0, Math.PI * 0.75, 0]}
      scale={[24, 16, 1]}
    />
    <Lightformer
      form="rect"
      intensity={0.45}
      color="#334155"
      position={[0, -6, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      scale={[30, 30, 1]}
    />
  </Environment>
));

/**
 * Upper-Hemisphere-Only Star Dome (centered on camera, strictly above y >= +0.06*R so ZERO stars ever appear below the horizon!)
 */
const UpperHemisphereStars: React.FC<{
  sky: SkyPreset;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
}> = React.memo(({ sky, frameRef }) => {
  const ptsRef = useRef<THREE.Points>(null);
  const matRef = useRef<THREE.PointsMaterial>(null);
  const { camera } = useThree();

  const geom = useMemo(() => {
    const count = 2000;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const R = 1450000;
    let s = 421337;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < count; i++) {
      const u = rand();
      const v = rand();
      const theta = u * Math.PI * 2;
      // Extend stars down to -10 deg so at 70 km altitude stars shine right down to the curved Earth limb!
      // (The opaque curved Earth disc naturally occludes stars below the horizon!)
      const sinElev = -0.17 + v * 1.17;
      const cosElev = Math.sqrt(Math.max(0, 1 - sinElev * sinElev));
      pos[i * 3] = Math.cos(theta) * cosElev * R;
      pos[i * 3 + 1] = sinElev * R;
      pos[i * 3 + 2] = Math.sin(theta) * cosElev * R;
      const b = (0.45 + 0.55 * rand()) * Math.min(1, (sinElev + 0.17) / 0.12);
      col[i * 3] = b * (0.9 + 0.1 * rand());
      col[i * 3 + 1] = b * (0.92 + 0.08 * rand());
      col[i * 3 + 2] = b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }, []);

  useEffect(() => () => geom.dispose(), [geom]);

  useFrame(() => {
    if (ptsRef.current) {
      ptsRef.current.position.copy(camera.position);
      const agl = frameRef.current ? frameRef.current.truth.agl : 0;
      const op =
        sky === 'day'
          ? THREE.MathUtils.clamp((agl - 7500) / 7500, 0, 0.85)
          : THREE.MathUtils.clamp(0.75 + (agl / 18000) * 0.2, 0.75, 0.95);
      ptsRef.current.visible = op > 0.02;
      if (matRef.current) matRef.current.opacity = op;
    }
  });

  return (
    <points ref={ptsRef} geometry={geom} frustumCulled={false}>
      <pointsMaterial
        ref={matRef}
        size={1.6}
        sizeAttenuation={false}
        vertexColors
        transparent
        opacity={sky === 'day' ? 0 : 0.85}
        depthWrite={false}
      />
    </points>
  );
});

/**
 * Instanced Monte-Carlo Touchdown Pins (100 draw calls -> 1 draw call!)
 */
const McTouchdownPins: React.FC<{ mcData: MonteCarloData }> = React.memo(({ mcData }) => {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const runs = mcData.runs;

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    const okCol = new THREE.Color('#10b981');
    const failCol = new THREE.Color('#ef4444');
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      dummy.position.set(r.outcome.landing_xy_m[0], 0.36, -r.outcome.landing_xy_m[1]);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, r.outcome.success ? okCol : failCol);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [runs]);

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, runs.length]}>
      <sphereGeometry args={[0.38, 8, 8]} />
      <meshBasicMaterial />
    </instancedMesh>
  );
});

interface CapeSatelliteTextures {
  detail: THREE.Texture;
  mid: THREE.Texture;
  orbital: THREE.Texture;
  florida: THREE.Texture;
  loadedCount: number;
}

let cachedCapeSat: CapeSatelliteTextures | null = null;
let fallbackSatTex: THREE.DataTexture | null = null;
let cachedCurvedEarthGeo: THREE.BufferGeometry | null = null;

/**
 * Builds a true spherical WGS-84 curved Earth disc (R = 6,371 km, radius = 1,150 km):
 * - Strictly flat inside r <= 600 m so LZ-1 concrete pad, lightning towers & ASDS barge sit 100% flush!
 * - Smoothly drops by sqrt(R^2 - d^2) - R outward so the planet curves naturally over the real
 *   geometric horizon at EVERY altitude from 0 m to 85 km — ZERO fog wall, ZERO square edges!
 */
function getCurvedEarthGeometry(): THREE.BufferGeometry {
  if (cachedCurvedEarthGeo) return cachedCurvedEarthGeo;
  const R_E = 6371000.0;
  const maxR = 1150000.0;
  const flatR = 600.0;
  const rings = 96;
  const segs = 128;

  const vertCount = (rings + 1) * (segs + 1);
  const pos = new Float32Array(vertCount * 3);
  const norm = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  for (let ri = 0; ri <= rings; ri++) {
    const t = ri / rings;
    const r = ri === 0 ? 0 : maxR * Math.pow(t, 2.8);
    const dCurve = Math.max(0, r - flatR);
    const yDrop = dCurve > 0 ? Math.sqrt(Math.max(0, R_E * R_E - dCurve * dCurve)) - R_E : 0;
    const ny = dCurve > 0 ? Math.sqrt(Math.max(0, 1 - (dCurve * dCurve) / (R_E * R_E))) : 1.0;
    const nrScale = dCurve > 0 ? dCurve / R_E : 0.0;

    for (let si = 0; si <= segs; si++) {
      const ang = (si / segs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const idx = (ri * (segs + 1) + si) * 3;
      pos[idx] = r * ca;
      pos[idx + 1] = yDrop;
      pos[idx + 2] = r * sa;
      norm[idx] = nrScale * ca;
      norm[idx + 1] = ny;
      norm[idx + 2] = nrScale * sa;
    }
  }

  for (let ri = 0; ri < rings; ri++) {
    for (let si = 0; si < segs; si++) {
      const i00 = ri * (segs + 1) + si;
      const i01 = i00 + 1;
      const i10 = (ri + 1) * (segs + 1) + si;
      const i11 = i10 + 1;
      indices.push(i00, i01, i10, i01, i11, i10);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  cachedCurvedEarthGeo = geo;
  return geo;
}

function getFallbackSatTexture(): THREE.DataTexture {
  if (!fallbackSatTex) {
    fallbackSatTex = new THREE.DataTexture(new Uint8Array([22, 46, 68, 255]), 1, 1);
    fallbackSatTex.needsUpdate = true;
  }
  return fallbackSatTex;
}

function getCapeSatelliteTextures(maxAniso: number, onReady?: () => void): CapeSatelliteTextures {
  if (cachedCapeSat) {
    if (cachedCapeSat.loadedCount >= 4 && onReady) onReady();
    return cachedCapeSat;
  }
  const loader = new THREE.TextureLoader();
  const state: CapeSatelliteTextures = {
    detail: getFallbackSatTexture(),
    mid: getFallbackSatTexture(),
    orbital: getFallbackSatTexture(),
    florida: getFallbackSatTexture(),
    loadedCount: 0,
  };
  const configure = (tex: THREE.Texture) => {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(16, Math.max(1, maxAniso));
    tex.needsUpdate = true;
    state.loadedCount++;
    if (state.loadedCount >= 4 && onReady) onReady();
  };
  state.detail = loader.load('/maps/cape_lz1_detail.jpg', configure);
  state.mid = loader.load('/maps/cape_mid.jpg', configure);
  state.orbital = loader.load('/maps/cape_orbital.jpg', configure);
  state.florida = loader.load('/maps/cape_florida.jpg', configure);
  cachedCapeSat = state;
  return state;
}

export const EnvironmentWorld: React.FC<EnvironmentWorldProps> = React.memo(
  ({ site, sky, quality, shadowsEnabled, targetPad, isHopMission, frameRef, showEngineering, showMcBundle, mcData }) => {
    const { camera, gl } = useThree();
    const pad3 = useMemo(() => enuToThree(targetPad), [targetPad]);
    const cfg = useMemo(() => getSkyConfig(sky), [sky]);

    const asdsTex = useMemo(() => (site === 'asds' ? getAsdsDeckPbrTextures() : null), [site]);
    const lz1Tex = useMemo(() => (site === 'lz1' ? getLz1PadPbrTextures() : null), [site]);
    const apronTex = useMemo(() => (site === 'lz1' ? getConcreteApronPbrTextures() : null), [site]);
    const curvedEarthGeo = useMemo(() => getCurvedEarthGeometry(), []);

    // Stationary barge center (zero movement, zero wave glitching!)
    const bargeX = isHopMission ? pad3.x : 0;
    const bargeZ = isHopMission ? pad3.z : 0;

    const skyDomeRef = useRef<THREE.Mesh>(null);
    const skyMatRef = useRef<THREE.ShaderMaterial>(null);
    const oceanMeshRef = useRef<THREE.Mesh>(null);
    const oceanMatRef = useRef<THREE.ShaderMaterial>(null);
    const outerGroundMeshRef = useRef<THREE.Mesh>(null);
    const outerGroundMatRef = useRef<THREE.ShaderMaterial>(null);
    const beaconMatRef = useRef<THREE.MeshBasicMaterial>(null);
    const sunLightRef = useRef<THREE.DirectionalLight>(null);
    const sunTargetObj = useMemo(() => new THREE.Object3D(), []);
    const _nozzleTmp = useMemo(() => new THREE.Vector3(), []);

    const satTextures = useMemo(() => {
      if (site !== 'lz1') return null;
      return getCapeSatelliteTextures(gl.capabilities.getMaxAnisotropy());
    }, [site, gl]);

    const satTintColor = useMemo(() => {
      if (sky === 'day') return new THREE.Color(1.22, 1.20, 1.16);
      if (sky === 'night') return new THREE.Color(0.24, 0.30, 0.44);
      return new THREE.Color(1.06, 0.88, 0.72); // golden sunset
    }, [sky]);

    const skyUniforms = useMemo(
      () => ({
        uSunDir: { value: cfg.sunDir.clone() },
        uZenithColor: { value: cfg.zenith.clone() },
        uHorizonColor: { value: cfg.horizon.clone() },
        uSunColor: { value: cfg.sunShaderCol.clone() },
        uSunGlow: { value: cfg.sunGlow },
        uStratosphere: { value: 0 },
        uHorizonDip: { value: 0 },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    const oceanUniforms = useMemo(
      () => ({
        uTime: { value: 0 },
        uSunDir: { value: cfg.sunDir.clone() },
        uSunColor: { value: cfg.sunShaderCol.clone() },
        uWaterDeep: { value: cfg.waterDeep.clone() },
        uWaterShallow: { value: cfg.waterShallow.clone() },
        uHorizonColor: { value: cfg.horizon.clone() },
        uSunGlow: { value: cfg.sunGlow },
        uStratosphere: { value: 0 },
        uPlumePos: { value: new THREE.Vector3(0, 50, 0) },
        uPlumeIntensity: { value: 0 },
        uBargeCenter: { value: new THREE.Vector2(0, 0) },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    const outerGroundUniforms = useMemo(
      () => ({
        uTime: { value: 0 },
        uSunDir: { value: cfg.sunDir.clone() },
        uSunColor: { value: cfg.sunShaderCol.clone() },
        uWaterDeep: { value: cfg.waterDeep.clone() },
        uWaterShallow: { value: cfg.waterShallow.clone() },
        uHorizonColor: { value: cfg.horizon.clone() },
        uSunGlow: { value: cfg.sunGlow },
        uStratosphere: { value: 0 },
        uAmbientLight: { value: sky === 'night' ? 0.16 : sky === 'day' ? 0.56 : 0.34 },
        uSatTint: { value: satTintColor.clone() },
        uSatLoaded: { value: satTextures && satTextures.loadedCount >= 4 ? 1.0 : 0.0 },
        uSatDetail: { value: satTextures?.detail ?? getFallbackSatTexture() },
        uSatMid: { value: satTextures?.mid ?? getFallbackSatTexture() },
        uSatOrbital: { value: satTextures?.orbital ?? getFallbackSatTexture() },
        uSatFlorida: { value: satTextures?.florida ?? getFallbackSatTexture() },
        uPadCenter: { value: new THREE.Vector2(pad3.x, pad3.z) },
        uPlumePos: { value: new THREE.Vector3(0, 50, 0) },
        uPlumeIntensity: { value: 0 },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    useFrame(({ clock }) => {
      const t = clock.getElapsedTime();
      const frame = frameRef.current;
      const agl = frame ? frame.truth.agl : 0;
      const camAlt = Math.max(0, camera.position.y);
      // Continuous physical stratosphere (0..1 over 0.9-15.4 km) + exo-atmospheric space darkening (1..2 over 16-54 km!)
      const strat =
        THREE.MathUtils.clamp((agl - 900) / 14500, 0, 1.0) +
        THREE.MathUtils.clamp((agl - 16000) / 38000, 0, 1.0);

      // Exact spherical Earth horizon dip sin(dip) = -sqrt(1 - (R / (R + h))^2)
      const ratioE = 6371000.0 / (6371000.0 + camAlt);
      const horizonDip = -Math.sqrt(Math.max(0, 1.0 - ratioE * ratioE));

      // Keep sky dome infinitely centered on the camera so sky/horizon NEVER clips!
      if (skyDomeRef.current) {
        skyDomeRef.current.position.copy(camera.position);
      }

      if (skyMatRef.current) {
        skyMatRef.current.uniforms.uSunDir.value.copy(cfg.sunDir);
        skyMatRef.current.uniforms.uZenithColor.value.copy(cfg.zenith);
        skyMatRef.current.uniforms.uHorizonColor.value.copy(cfg.horizon);
        skyMatRef.current.uniforms.uSunColor.value.copy(cfg.sunShaderCol);
        skyMatRef.current.uniforms.uSunGlow.value = cfg.sunGlow;
        skyMatRef.current.uniforms.uStratosphere.value = strat;
        skyMatRef.current.uniforms.uHorizonDip.value = horizonDip;
      }

      // World-fixed 1,150 km curved-Earth ocean centered on ASDS barge (zero swimming, razor-sharp real sea horizon!)
      if (oceanMeshRef.current && site === 'asds') {
        oceanMeshRef.current.position.set(bargeX, -2.35, bargeZ);
      }

      if (oceanMatRef.current) {
        oceanMatRef.current.uniforms.uTime.value = t;
        oceanMatRef.current.uniforms.uSunDir.value.copy(cfg.sunDir);
        oceanMatRef.current.uniforms.uSunColor.value.copy(cfg.sunShaderCol);
        oceanMatRef.current.uniforms.uWaterDeep.value.copy(cfg.waterDeep);
        oceanMatRef.current.uniforms.uWaterShallow.value.copy(cfg.waterShallow);
        oceanMatRef.current.uniforms.uHorizonColor.value.copy(cfg.horizon);
        oceanMatRef.current.uniforms.uSunGlow.value = cfg.sunGlow;
        oceanMatRef.current.uniforms.uStratosphere.value = strat;
        oceanMatRef.current.uniforms.uBargeCenter.value.set(bargeX, bargeZ);
        if (frame && frame.truth.throttle > 0.02) {
          enuToThreeInto(frame.truth.nozzle_pos, _nozzleTmp);
          oceanMatRef.current.uniforms.uPlumePos.value.copy(_nozzleTmp);
          oceanMatRef.current.uniforms.uPlumeIntensity.value = frame.truth.throttle;
        } else {
          oceanMatRef.current.uniforms.uPlumeIntensity.value = 0;
        }
      }

      // World-fixed 1,150 km curved-Earth Cape Canaveral + Florida Space Coast centered on LZ-1!
      if (outerGroundMeshRef.current && site === 'lz1') {
        outerGroundMeshRef.current.position.set(pad3.x, -0.45, pad3.z);
      }
      if (outerGroundMatRef.current) {
        outerGroundMatRef.current.uniforms.uTime.value = t;
        outerGroundMatRef.current.uniforms.uSunDir.value.copy(cfg.sunDir);
        outerGroundMatRef.current.uniforms.uSunColor.value.copy(cfg.sunShaderCol);
        outerGroundMatRef.current.uniforms.uWaterDeep.value.copy(cfg.waterDeep);
        outerGroundMatRef.current.uniforms.uWaterShallow.value.copy(cfg.waterShallow);
        outerGroundMatRef.current.uniforms.uHorizonColor.value.copy(cfg.horizon);
        outerGroundMatRef.current.uniforms.uSunGlow.value = cfg.sunGlow;
        outerGroundMatRef.current.uniforms.uStratosphere.value = strat;
        outerGroundMatRef.current.uniforms.uAmbientLight.value =
          sky === 'night' ? 0.16 : sky === 'day' ? 0.56 : 0.34;
        outerGroundMatRef.current.uniforms.uSatTint.value.copy(satTintColor);
        if (satTextures) {
          outerGroundMatRef.current.uniforms.uSatDetail.value = satTextures.detail;
          outerGroundMatRef.current.uniforms.uSatMid.value = satTextures.mid;
          outerGroundMatRef.current.uniforms.uSatOrbital.value = satTextures.orbital;
          outerGroundMatRef.current.uniforms.uSatFlorida.value = satTextures.florida;
          outerGroundMatRef.current.uniforms.uSatLoaded.value = satTextures.loadedCount >= 4 ? 1.0 : 0.0;
        }
        outerGroundMatRef.current.uniforms.uPadCenter.value.set(pad3.x, pad3.z);
        if (frame && frame.truth.throttle > 0.02) {
          enuToThreeInto(frame.truth.nozzle_pos, _nozzleTmp);
          outerGroundMatRef.current.uniforms.uPlumePos.value.copy(_nozzleTmp);
          outerGroundMatRef.current.uniforms.uPlumeIntensity.value = frame.truth.throttle;
        } else {
          outerGroundMatRef.current.uniforms.uPlumeIntensity.value = 0;
        }
      }

      // Track booster XZ with directional shadow frustum
      if (sunLightRef.current && frame) {
        enuToThreeInto(frame.truth.nozzle_pos, _nozzleTmp);
        sunTargetObj.position.set(_nozzleTmp.x, 0, _nozzleTmp.z);
        sunTargetObj.updateMatrixWorld();
        sunLightRef.current.position.set(
          _nozzleTmp.x + cfg.sunPos[0] * 0.45,
          Math.max(120, cfg.sunPos[1] * 0.55),
          _nozzleTmp.z + cfg.sunPos[2] * 0.45
        );
      }

      if (beaconMatRef.current) {
        const blink = Math.sin(t * 4.2) > 0.25 ? 2.4 : 0.2;
        beaconMatRef.current.color.setRGB(blink, 0.14 * blink, 0.12 * blink);
      }
    });

    const ring2 = useMemo(() => makeRingPts(2), []);
    const ring35 = useMemo(() => makeRingPts(3.5), []);
    const ring5 = useMemo(() => makeRingPts(5), []);
    const ring7 = useMemo(() => makeRingPts(7), []);
    const ring15 = useMemo(() => makeRingPts(15), []);

    const mcEllipses = useMemo(() => {
      if (!mcData) return null;
      const s = mcData.summary;
      return {
        e1: makeEllipsePts(
          s.mean_landing_xy_m[0],
          s.mean_landing_xy_m[1],
          s.ellipse_1sigma_a_m,
          s.ellipse_1sigma_b_m,
          s.ellipse_angle_deg
        ),
        e3: makeEllipsePts(
          s.mean_landing_xy_m[0],
          s.mean_landing_xy_m[1],
          3 * s.ellipse_1sigma_a_m,
          3 * s.ellipse_1sigma_b_m,
          s.ellipse_angle_deg
        ),
      };
    }, [mcData]);

    return (
      <>
        <color attach="background" args={[cfg.zenith]} />

        <SkyIBL sky={sky} quality={quality} hemiSky={cfg.hemiSky} sunColor={cfg.sunColor} sunPos={cfg.sunPos} />

        {/* Real-Life Clear Sky Dome anchored to curved-Earth horizon dip (ZERO horizon blur!) */}
        <mesh ref={skyDomeRef} scale={[1600000, 1600000, 1600000]} frustumCulled={false}>
          <sphereGeometry args={[1, 32, 24]} />
          <shaderMaterial
            ref={skyMatRef}
            vertexShader={SKY_VERT}
            fragmentShader={SKY_FRAG}
            uniforms={skyUniforms}
            side={THREE.BackSide}
            depthWrite={false}
          />
        </mesh>

        <UpperHemisphereStars sky={sky} frameRef={frameRef} />

        <hemisphereLight args={[cfg.hemiSky, cfg.hemiGround, cfg.hemiIntensity]} />
        <primitive object={sunTargetObj} />
        <directionalLight
          ref={sunLightRef}
          target={sunTargetObj}
          position={cfg.sunPos}
          intensity={cfg.sunIntensity}
          color={cfg.sunColor}
          castShadow={shadowsEnabled && quality !== 'performance'}
          shadow-mapSize-width={quality === 'cinema' ? 2048 : 1024}
          shadow-mapSize-height={quality === 'cinema' ? 2048 : 1024}
          shadow-camera-far={1600}
          shadow-camera-left={-95}
          shadow-camera-right={95}
          shadow-camera-top={95}
          shadow-camera-bottom={-95}
          shadow-bias={-0.0004}
        />

        {/* ===================== SITE 1: STATIC OFFSHORE ASDS DRONE SHIP + CURVED-EARTH OCEAN ===================== */}
        {site === 'asds' && asdsTex ? (
          <group key="site-asds">
            {/* True spherical WGS-84 curved ocean (1,150 km radius -> razor-sharp real sea horizon, ZERO fog!) */}
            <mesh key="ocean-mesh" ref={oceanMeshRef} geometry={curvedEarthGeo} position={[bargeX, -2.35, bargeZ]} frustumCulled={false}>
              <shaderMaterial
                key="ocean-mat"
                ref={oceanMatRef}
                vertexShader={OCEAN_VERT}
                fragmentShader={OCEAN_FRAG}
                uniforms={oceanUniforms}
              />
            </mesh>

            {/* Rock-Solid Stationary ASDS Barge (zero heave/tilt, zero wave clipping, zero Z-fighting!) */}
            <group position={[bargeX, 0, bargeZ]}>
              {/* Steel Deck Top Plane with PolygonOffset (never Z-fights with deck skirt!) */}
              <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
                <planeGeometry args={[92, 54]} />
                <meshStandardMaterial
                  map={asdsTex.map}
                  roughnessMap={asdsTex.roughnessMap}
                  bumpMap={asdsTex.bumpMap}
                  bumpScale={0.04}
                  roughness={0.84}
                  metalness={0.34}
                  polygonOffset
                  polygonOffsetFactor={-2}
                  polygonOffsetUnits={-2}
                />
              </mesh>
              {/* Clean Dark Steel Deck Skirt & Deep Hull (extends well below y = -2.35 ocean surface!) */}
              <mesh position={[0, -0.4, 0]} receiveShadow castShadow>
                <boxGeometry args={[92, 0.8, 54]} />
                <meshStandardMaterial color="#1d2229" roughness={0.74} metalness={0.45} />
              </mesh>
              <mesh position={[0, -2.4, 0]}>
                <boxGeometry args={[91.2, 3.2, 53.2]} />
                <meshStandardMaterial color="#11151b" roughness={0.78} metalness={0.42} />
              </mesh>
              <mesh position={[0, -2.65, 0]}>
                <boxGeometry args={[91.5, 0.65, 53.5]} />
                <meshStandardMaterial color="#4c1919" roughness={0.82} metalness={0.2} />
              </mesh>

              {/* Armored Octagrabber Robot Garage at Stern */}
              <group position={[-39.5, 0, 0]}>
                <mesh position={[0, 1.85, 0]} castShadow receiveShadow>
                  <boxGeometry args={[8.5, 3.7, 11.0]} />
                  <meshStandardMaterial color="#1e242e" roughness={0.62} metalness={0.5} />
                </mesh>
                <mesh position={[4.3, 1.4, 0]}>
                  <boxGeometry args={[0.2, 2.6, 7.2]} />
                  <meshStandardMaterial color="#0f1217" roughness={0.8} metalness={0.3} />
                </mesh>
              </group>

              {/* 4 Corner Deck Equipment Containers, Azimuth Thruster Pods & Floodlights */}
              {[
                [-40, -22],
                [40, -22],
                [-40, 22],
                [40, 22],
              ].map(([cx, cz], idx) => (
                <group key={idx} position={[cx, 0, cz]}>
                  <mesh position={[0, 1.5, 0]} castShadow receiveShadow>
                    <boxGeometry args={[7.4, 3.0, 4.2]} />
                    <meshStandardMaterial color="#1e242c" roughness={0.62} metalness={0.48} />
                  </mesh>
                  <mesh position={[cx > 0 ? 4.8 : -4.8, 0.4, cz > 0 ? 3.5 : -3.5]} castShadow>
                    <cylinderGeometry args={[1.35, 1.45, 2.2, 14]} />
                    <meshStandardMaterial color="#2c333f" roughness={0.45} metalness={0.65} />
                  </mesh>
                  <mesh position={[0, 4.6, 0]}>
                    <cylinderGeometry args={[0.14, 0.18, 3.4, 8]} />
                    <meshStandardMaterial color="#475569" metalness={0.8} roughness={0.3} />
                  </mesh>
                  <mesh position={[0, 6.4, 0]}>
                    <boxGeometry args={[1.0, 0.45, 0.5]} />
                    <meshBasicMaterial
                      color={cfg.floodlightIntensity > 0 ? FLOOD_ON_COLOR : FLOOD_OFF_COLOR}
                      toneMapped={false}
                    />
                  </mesh>
                  {cfg.floodlightIntensity > 0 && idx < 2 && (
                    <pointLight
                      position={[cx > 0 ? -4 : 4, 7.2, cz > 0 ? -3 : 3]}
                      color="#ffe9c7"
                      intensity={cfg.floodlightIntensity}
                      distance={115}
                      decay={1.8}
                    />
                  )}
                </group>
              ))}

              {/* Bow & Stern Blast Walls + Comms Radar Mast */}
              <mesh position={[44.5, 1.9, 0]} castShadow>
                <boxGeometry args={[0.7, 3.8, 30]} />
                <meshStandardMaterial color="#222730" roughness={0.65} metalness={0.5} />
              </mesh>
              <mesh position={[-44.5, 1.9, 0]} castShadow>
                <boxGeometry args={[0.7, 3.8, 30]} />
                <meshStandardMaterial color="#222730" roughness={0.65} metalness={0.5} />
              </mesh>
              <group position={[42.5, 0, -14]}>
                <mesh position={[0, 5.5, 0]}>
                  <cylinderGeometry args={[0.16, 0.24, 11, 8]} />
                  <meshStandardMaterial color="#64748b" metalness={0.8} roughness={0.35} />
                </mesh>
                <mesh position={[0, 11.2, 0]}>
                  <sphereGeometry args={[0.32, 10, 10]} />
                  <meshBasicMaterial ref={beaconMatRef} color={[2.4, 0.3, 0.25]} toneMapped={false} />
                </mesh>
              </group>
            </group>
          </group>
        ) : (
          /* ===================== SITE 2: REAL 4-LAYER CURVED-EARTH SATELLITE CAPE CANAVERAL & FLORIDA ===================== */
          <group key="site-lz1">
            {/* True spherical WGS-84 curved Earth (1,150 km radius, 4 real satellite layers -> razor-sharp real horizon, ZERO fog!) */}
            <mesh key="cape-mesh" ref={outerGroundMeshRef} geometry={curvedEarthGeo} position={[pad3.x, -0.45, pad3.z]} frustumCulled={false}>
              <shaderMaterial
                key="cape-mat"
                ref={outerGroundMatRef}
                vertexShader={CAPE_CANAVERAL_VERT}
                fragmentShader={CAPE_CANAVERAL_FRAG}
                uniforms={outerGroundUniforms}
              />
            </mesh>

            {/* Dedicated Hop Launch Pad at Origin (0,0) when Target Pad is offset */}
            {isHopMission && (Math.abs(pad3.x) > 10 || Math.abs(pad3.z) > 10) && (
              <group position={[0, 0, 0]}>
                <mesh position={[0, -0.22, 0]} receiveShadow>
                  <cylinderGeometry args={[24, 26, 0.34, 32]} />
                  <meshStandardMaterial
                    map={apronTex?.map}
                    roughnessMap={apronTex?.roughnessMap}
                    bumpMap={apronTex?.bumpMap}
                    bumpScale={0.04}
                    roughness={0.92}
                    metalness={0.08}
                  />
                </mesh>
                <mesh position={[0, -0.04, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
                  <circleGeometry args={[16, 32]} />
                  <meshStandardMaterial
                    map={apronTex?.map}
                    roughnessMap={apronTex?.roughnessMap}
                    bumpMap={apronTex?.bumpMap}
                    bumpScale={0.03}
                    color="#c8ced6"
                    roughness={0.9}
                  />
                </mesh>
                <Text position={[0, 0.08, 12]} rotation={[-Math.PI / 2, 0, 0]} fontSize={3.2} color="#eab308">
                  LAUNCH PAD
                </Text>
              </group>
            )}

            <group position={[pad3.x, 0, pad3.z]}>
              {/* Real SpaceX LZ-1 86m Concrete Pad (exact diameter aligned to real Esri satellite orthophoto!) */}
              <mesh position={[0, -0.26, 0]} receiveShadow>
                <cylinderGeometry args={[46, 48, 0.28, 48]} />
                <meshStandardMaterial
                  map={apronTex?.map}
                  roughnessMap={apronTex?.roughnessMap}
                  bumpMap={apronTex?.bumpMap}
                  bumpScale={0.04}
                  color="#9ca3af"
                  roughness={0.92}
                  metalness={0.06}
                />
              </mesh>
              <mesh position={[0, -0.14, 0]} receiveShadow>
                <cylinderGeometry args={[42, 43, 0.28, 48]} />
                <meshStandardMaterial
                  map={apronTex?.map}
                  roughnessMap={apronTex?.roughnessMap}
                  bumpMap={apronTex?.bumpMap}
                  bumpScale={0.04}
                  color="#cbd5e1"
                  roughness={0.9}
                  metalness={0.06}
                />
              </mesh>
              {lz1Tex && (
                <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
                  <circleGeometry args={[42, 64]} />
                  <meshStandardMaterial
                    map={lz1Tex.map}
                    roughnessMap={lz1Tex.roughnessMap}
                    bumpMap={lz1Tex.bumpMap}
                    bumpScale={0.06}
                    roughness={0.9}
                    metalness={0.08}
                    polygonOffset
                    polygonOffsetFactor={-2}
                  />
                </mesh>
              )}
              {/* Perimeter Lightning Protection Towers around LZ-1 */}
              {[0, 1, 2, 3].map((idx) => {
                const a = (idx * Math.PI) / 2 + Math.PI / 4;
                const px = Math.cos(a) * 52;
                const pz = Math.sin(a) * 52;
                return (
                  <group key={idx} position={[px, 0, pz]}>
                    <mesh position={[0, 16, 0]} castShadow>
                      <cylinderGeometry args={[0.18, 0.45, 32, 8]} />
                      <meshStandardMaterial color="#4b5563" roughness={0.45} metalness={0.75} />
                    </mesh>
                    <mesh position={[0, 32.3, 0]}>
                      <sphereGeometry args={[0.42, 10, 10]} />
                      <meshBasicMaterial
                        ref={idx === 0 ? beaconMatRef : undefined}
                        color={[2.4, 0.3, 0.25]}
                        toneMapped={false}
                      />
                    </mesh>
                    {cfg.floodlightIntensity > 0 && idx < 2 && (
                      <pointLight
                        position={[-Math.cos(a) * 6, 14, -Math.sin(a) * 6]}
                        color="#ffe9c7"
                        intensity={cfg.floodlightIntensity * 1.2}
                        distance={130}
                        decay={1.8}
                      />
                    )}
                  </group>
                );
              })}
            </group>
          </group>
        )}

        {/* ===================== OPTIONAL ENGINEERING OVERLAY ===================== */}
        {showEngineering && (
          <Grid
            position={[0, 0.05, 0]}
            args={[2400, 2400]}
            cellSize={20}
            cellThickness={0.45}
            cellColor="#262b35"
            sectionSize={100}
            sectionThickness={0.9}
            sectionColor="#3f4756"
            fadeDistance={1600}
          />
        )}

        <group position={[pad3.x, 0, pad3.z]}>
          {showEngineering && (
            <>
              <Line points={ring2} color="#10b981" lineWidth={1.5} />
              <Line points={ring5} color="#3b82f6" lineWidth={2.0} />
              <Line points={ring15} color="#6b7280" lineWidth={1.0} />
              <Text position={[0, 0.28, -32]} rotation={[-Math.PI / 2, 0, 0]} fontSize={4} color="#9ca3af">
                N
              </Text>
              <Text position={[38, 0.28, 0]} rotation={[-Math.PI / 2, 0, 0]} fontSize={4} color="#9ca3af">
                E
              </Text>
            </>
          )}

          {(Math.abs(targetPad[0]) > 0.5 || Math.abs(targetPad[1]) > 0.5) && (
            <group>
              <Line points={ring35} color="#10b981" lineWidth={2.2} />
              <Line points={ring7} color="#3b82f6" lineWidth={1.6} dashed dashSize={1.5} gapSize={1.0} />
              <Line
                points={[
                  [0, 0.2, 0],
                  [0, 28, 0],
                ]}
                color="#3b82f6"
                lineWidth={1.4}
                dashed
                dashSize={2.0}
                gapSize={1.5}
              />
            </group>
          )}

          {showMcBundle && mcData && mcEllipses && (
            <group>
              <Line points={mcEllipses.e1} color="#3b82f6" lineWidth={2.0} />
              <Line points={mcEllipses.e3} color="#e5e7eb" lineWidth={1.4} dashed dashSize={1.2} gapSize={0.8} />
              <McTouchdownPins mcData={mcData} />
            </group>
          )}
        </group>
      </>
    );
  }
);

function makeRingPts(radius: number, segs = 64): [number, number, number][] {
  const pts: [number, number, number][] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([Math.cos(a) * radius, 0.14, Math.sin(a) * radius]);
  }
  return pts;
}

function makeEllipsePts(
  cx: number,
  cy: number,
  a: number,
  b: number,
  angleDeg: number
): [number, number, number][] {
  const pts: [number, number, number][] = [];
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  for (let i = 0; i <= 64; i++) {
    const t = (i / 64) * Math.PI * 2;
    const ex = a * Math.cos(t);
    const ey = b * Math.sin(t);
    const wx = cx + ex * c - ey * s;
    const wy = cy + ex * s + ey * c;
    pts.push([wx, 0.24, -wy]);
  }
  return pts;
}
