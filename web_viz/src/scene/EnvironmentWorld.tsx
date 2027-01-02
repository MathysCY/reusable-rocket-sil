import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Environment, Grid, Lightformer, Line, Text } from '@react-three/drei';
import * as THREE from 'three';
import { LandingSite, MonteCarloData, QualityPreset, SkyPreset, TelemetryFrame, Vec3Tuple } from '../types';
import { enuToThree, enuToThreeInto } from '../coords';
import {
  getAsdsDeckPbrTextures,
  getConcreteApronPbrTextures,
  getFloridaFoliageTextures,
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
 * Real 5-Scale Ultra-HD 4K (4096x4096) Concentric Satellite Curved-Earth Cape Canaveral & Florida Shader
 * (Centered on SpaceX LZ-1, LC-13, 28.48573°N 80.54298°W — ZERO Horizon Blur / ZERO Fog Wall!):
 * - Layer 0 (Ultra):   1.05 km x 1.05 km    (0.26 m/px!)  LZ-1 concrete apron, blast markings, LZ-2, service yard, individual trees & surf
 * - Layer 1 (Detail):  4.20 km x 4.20 km    (1.03 m/px)   LC-13/14, Atlantic dunes, coastal roads & scrub forest
 * - Layer 2 (Mid):     32 km x 32 km        (7.81 m/px)   Cape Canaveral peninsula, Skid Strip, Port Canaveral, Banana River
 * - Layer 3 (Orbital): 240 km x 240 km      (58.6 m/px)   Florida Space Coast (Daytona -> Melbourne -> Orlando)
 * - Layer 4 (Florida): 1,500 km x 1,500 km  (366 m/px)    All of Florida, Bahamas, Cuba, Georgia & deep Atlantic Ocean!
 * - Real-time 4-tap satellite-derived 3D micro-relief normal mapping + sub-decimeter procedural soil/gravel grain + 3-octave animated ocean/lagoon waves!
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
  uniform sampler2D uSatUltra;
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

  float fbm3(vec2 p) {
    return noise(p) * 0.54 + noise(p * 2.13 + vec2(17.3, 9.1)) * 0.30 + noise(p * 4.71 - vec2(5.7, 23.4)) * 0.16;
  }

  // Approximate local surface micro-elevation from satellite color (canopy crowns, berms, concrete seams, dunes)
  float satHeight(vec3 c) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    float veg = clamp((c.g - max(c.r, c.b)) * 4.8, 0.0, 1.0) * (1.0 - smoothstep(0.26, 0.52, l));
    return l * 0.46 + veg * 0.72;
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

    // Exact metric UV projection onto all 5 concentric 4K real satellite textures
    vec2 uvUltra   = clamp(vec2(0.5 + rel.x / 1050.0,    0.5 - rel.y / 1050.0),    vec2(0.0015), vec2(0.9985));
    vec2 uvDetail  = clamp(vec2(0.5 + rel.x / 4200.0,    0.5 - rel.y / 4200.0),    vec2(0.0015), vec2(0.9985));
    vec2 uvMid     = clamp(vec2(0.5 + rel.x / 32000.0,   0.5 - rel.y / 32000.0),   vec2(0.0015), vec2(0.9985));
    vec2 uvOrbital = clamp(vec2(0.5 + rel.x / 240000.0,  0.5 - rel.y / 240000.0),  vec2(0.0015), vec2(0.9985));
    vec2 uvFlorida = clamp(vec2(0.5 + rel.x / 1500000.0, 0.5 - rel.y / 1500000.0), vec2(0.0015), vec2(0.9985));

    // Negative LOD bias (-0.55) paired with 16x anisotropy keeps oblique & high-altitude views razor-sharp
    vec3 sUltra   = texture2D(uSatUltra,   uvUltra,   -0.55).rgb;
    vec3 sDetail  = texture2D(uSatDetail,  uvDetail,  -0.55).rgb;
    vec3 sMid     = texture2D(uSatMid,     uvMid,     -0.55).rgb;
    vec3 sOrbital = texture2D(uSatOrbital, uvOrbital, -0.55).rgb;
    vec3 sFlorida = texture2D(uSatFlorida, uvFlorida, -0.55).rgb;

    // Seamless 5-layer concentric blend: 26 cm/px -> 1.03 m/px -> 7.8 m/px -> 58.6 m/px -> 366 m/px
    float wDet = smoothstep(390.0,   505.0,   boxDist);
    float wMid = smoothstep(1580.0,  2020.0,  boxDist);
    float wOrb = smoothstep(12000.0, 15400.0, boxDist);
    float wFla = smoothstep(90000.0, 115000.0, boxDist);
    vec3 satSrgb = mix(mix(mix(mix(sUltra, sDetail, wDet), sMid, wMid), sOrbital, wOrb), sFlorida, wFla);

    // Beyond the 1,500 km Florida satellite box (750 km radius), smoothly extend into deep Atlantic / continental US
    float outMask = smoothstep(680000.0, 740000.0, boxDist);
    float isNorthWestLand = smoothstep(80000.0, 260000.0, -rel.y) * smoothstep(-40000.0, 180000.0, -rel.x);
    vec3 farFallbackSrgb = mix(vec3(0.032, 0.088, 0.138), vec3(0.095, 0.145, 0.082), isNorthWestLand);
    satSrgb = mix(satSrgb, farFallbackSrgb, outMask);
    satSrgb = mix(farFallbackSrgb, satSrgb, uSatLoaded);

    // Decode sRGB satellite orthophoto into physically linear space
    vec3 satLin = pow(max(satSrgb, vec3(0.0)), vec3(2.15));

    // Empirically calibrated water detector: catches BOTH deep-blue Atlantic AND emerald-teal coastal surf/lagoons,
    // while strictly zeroing out Florida pine/palmetto foliage (where R >= B) and bright sand/concrete!
    float lumS = dot(satSrgb, vec3(0.299, 0.587, 0.114));
    float waterDom = (satSrgb.b - satSrgb.r * 1.32) * smoothstep(0.0, 0.06, satSrgb.b - satSrgb.r);
    float waterDetect = smoothstep(0.018, 0.085, waterDom) * (1.0 - smoothstep(0.42, 0.62, lumS));

    // Close-range sub-decimeter procedural gravel/soil/sand grain (< 750 m, land only)
    float nearFade = (1.0 - smoothstep(90.0, 750.0, horizDist)) * (1.0 - waterDetect);
    float mGrain = 0.5;
    vec2 microGrad = vec2(0.0);
    if (nearFade > 0.01) {
      float epsM = 0.24;
      float g0 = fbm3(p * 0.28);
      float gx = fbm3((p + vec2(epsM, 0.0)) * 0.28);
      float gz = fbm3((p + vec2(0.0, epsM)) * 0.28);
      float fine = noise(p * 2.4) * 0.5 + noise(p * 6.8) * 0.5;
      mGrain = mix(g0, fine, 0.42);
      satLin *= (1.0 + (mGrain - 0.5) * 0.22 * nearFade);
      microGrad = vec2(g0 - gx, g0 - gz) * (1.85 * nearFade);
    }

    // Real-time 4-tap satellite-derived 3D micro-relief normal mapping (canopies, dunes, roads, berms)
    vec3 N_land = Ne;
    float reliefFade = (1.0 - smoothstep(4200.0, 16500.0, horizDist)) * (1.0 - waterDetect) * uSatLoaded;
    if (reliefFade > 0.01 && boxDist < 14800.0) {
      float du = 1.25 / 4096.0;
      float hx0, hx1, hz0, hz1;
      float bumpK = 2.6;
      if (boxDist < 485.0) {
        hx0 = satHeight(texture2D(uSatUltra, uvUltra - vec2(du, 0.0), -0.3).rgb);
        hx1 = satHeight(texture2D(uSatUltra, uvUltra + vec2(du, 0.0), -0.3).rgb);
        hz0 = satHeight(texture2D(uSatUltra, uvUltra - vec2(0.0, du), -0.3).rgb);
        hz1 = satHeight(texture2D(uSatUltra, uvUltra + vec2(0.0, du), -0.3).rgb);
        bumpK = 3.1;
      } else if (boxDist < 1960.0) {
        hx0 = satHeight(texture2D(uSatDetail, uvDetail - vec2(du, 0.0), -0.3).rgb);
        hx1 = satHeight(texture2D(uSatDetail, uvDetail + vec2(du, 0.0), -0.3).rgb);
        hz0 = satHeight(texture2D(uSatDetail, uvDetail - vec2(0.0, du), -0.3).rgb);
        hz1 = satHeight(texture2D(uSatDetail, uvDetail + vec2(0.0, du), -0.3).rgb);
        bumpK = 2.7;
      } else {
        hx0 = satHeight(texture2D(uSatMid, uvMid - vec2(du, 0.0), -0.3).rgb);
        hx1 = satHeight(texture2D(uSatMid, uvMid + vec2(du, 0.0), -0.3).rgb);
        hz0 = satHeight(texture2D(uSatMid, uvMid - vec2(0.0, du), -0.3).rgb);
        hz1 = satHeight(texture2D(uSatMid, uvMid + vec2(0.0, du), -0.3).rgb);
        bumpK = 1.9;
      }
      // +u = +X (East), +v = -Z (North) -> world-space normal perturbation matches Three.js sun direction!
      vec2 satGrad = vec2(hx0 - hx1, hz1 - hz0) * (bumpK * reliefFade);
      N_land = normalize(Ne + vec3(satGrad.x + microGrad.x, 0.0, satGrad.y + microGrad.y));
    } else if (nearFade > 0.01) {
      N_land = normalize(Ne + vec3(microGrad.x, 0.0, microGrad.y));
    }

    // Physically calibrated directional relief shading (1.0 on flat ground, sunlit crests & shaded lee slopes)
    float ndotlFlat = max(dot(Ne, L), 0.18);
    float ndotlRel = max(dot(N_land, L), 0.06);
    float reliefShade = mix(1.0, clamp(ndotlRel / ndotlFlat, 0.64, 1.34), max(reliefFade, nearFade) * 0.78);

    vec3 col = satLin * uSatTint * reliefShade;

    // Subtle sunlit dry-sand & concrete micro-sparkle up close (< 650 m)
    if (nearFade > 0.02) {
      float dryMask = smoothstep(0.32, 0.62, lumS) * (1.0 - waterDetect);
      vec3 hLandRaw = L + V;
      vec3 hLand = length(hLandRaw) > 1e-5 ? normalize(hLandRaw) : vec3(0.0, 1.0, 0.0);
      float sandSpec = pow(max(clamp(dot(N_land, hLand), 0.0, 1.0), 0.0001), 26.0) * 0.075 * uSunGlow;
      col += uSunColor * sandSpec * dryMask * nearFade;
    }

    // Enhanced 3-octave animated ocean & lagoon wave shading (Atlantic Ocean, Banana & Indian Rivers)
    if (waterDetect > 0.02) {
      float detailFade = 1.0 - smoothstep(2800.0, 46000.0, horizDist);
      float epsW = 0.85;
      vec2 t1 = vec2(uTime * 0.34, uTime * 0.20);
      vec2 t2 = vec2(-uTime * 0.52, uTime * 0.36);
      float w0 = noise(p * 0.065 + t1) * 0.54 + noise(p * 0.19 + t2) * 0.30 + noise(p * 0.52 - t1 * 1.4) * 0.16;
      float wx = noise((p + vec2(epsW, 0.0)) * 0.065 + t1) * 0.54 + noise((p + vec2(epsW, 0.0)) * 0.19 + t2) * 0.30 + noise((p + vec2(epsW, 0.0)) * 0.52 - t1 * 1.4) * 0.16;
      float wz = noise((p + vec2(0.0, epsW)) * 0.065 + t1) * 0.54 + noise((p + vec2(0.0, epsW)) * 0.19 + t2) * 0.30 + noise((p + vec2(0.0, epsW)) * 0.52 - t1 * 1.4) * 0.16;
      vec3 nW = normalize(Ne + vec3((w0 - wx) * 0.65 * detailFade, 0.0, (w0 - wz) * 0.65 * detailFade));
      vec3 hRaw = L + V;
      vec3 H = length(hRaw) > 1e-5 ? normalize(hRaw) : vec3(0.0, 1.0, 0.0);
      float ndothW = clamp(dot(nW, H), 0.0, 1.0);
      float specW = (pow(max(ndothW, 0.0001), 140.0) * 0.88 + pow(max(ndothW, 0.0001), 24.0) * 0.15) * uSunGlow;
      float fres = pow(max(1.0 - clamp(dot(nW, V), 0.0, 1.0), 0.0001), 4.2) * 0.18;
      col += (uSunColor * specW + uWaterShallow * fres) * waterDetect;
    }

    // Clamp non-plume surface below Bloom threshold (1.12) -> ZERO horizon glow/blur!
    col = clamp(col, vec3(0.0), vec3(1.02));

    // ZERO horizon fog wall! Only a razor-thin real-life Rayleigh limb air tint right at the curved tangent edge
    float grazing = pow(max(1.0 - clamp(dot(Ne, V), 0.0, 1.0), 0.0), 8.0);
    vec3 limbTint = mix(uHorizonColor, vec3(0.16, 0.38, 0.72), clamp(uStratosphere * 0.55, 0.0, 1.0));
    col = mix(col, clamp(limbTint, vec3(0.0), vec3(0.88)), grazing * 0.18);

    // Real-time rocket exhaust orange illumination across LZ-1 terrain, surrounding apron & coastal water
    if (uPlumeIntensity > 0.02) {
      vec3 toPlume = uPlumePos - vWorldPos;
      float pDist = max(length(toPlume), 1.0);
      float pAtten = uPlumeIntensity / (1.0 + pDist * pDist * 0.00020);
      col += vec3(1.75, 0.74, 0.22) * (0.48 + 0.25 * waterDetect) * pAtten;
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
  ultra: THREE.Texture;
  detail: THREE.Texture;
  mid: THREE.Texture;
  orbital: THREE.Texture;
  florida: THREE.Texture;
  detailReady: boolean;
  loadedCount: number;
}

let cachedCapeSat: CapeSatelliteTextures | null = null;
let fallbackSatTex: THREE.DataTexture | null = null;
let cachedCurvedEarthGeo: THREE.BufferGeometry | null = null;
const capeSatListeners = new Set<() => void>();

/**
 * Builds a high-density spherical WGS-84 curved Earth disc (R = 6,371 km, radius = 1,150 km):
 * - Strictly flat inside r <= 600 m so LZ-1 concrete pad, lightning towers & ASDS barge sit 100% flush!
 * - High-density 160x192 mesh smoothly drops by sqrt(R^2 - d^2) - R outward so the planet curves naturally
 *   over the real geometric horizon at EVERY altitude from 0 m to 85 km — ZERO fog wall, ZERO polygon facets!
 */
function getCurvedEarthGeometry(): THREE.BufferGeometry {
  if (cachedCurvedEarthGeo) return cachedCurvedEarthGeo;
  const R_E = 6371000.0;
  const maxR = 1150000.0;
  const flatR = 600.0;
  const rings = 160;
  const segs = 192;

  const vertCount = (rings + 1) * (segs + 1);
  const pos = new Float32Array(vertCount * 3);
  const norm = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  for (let ri = 0; ri <= rings; ri++) {
    const t = ri / rings;
    const r = ri === 0 ? 0 : maxR * Math.pow(t, 2.9);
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

function getCapeSatelliteTextures(maxAniso: number): CapeSatelliteTextures {
  if (cachedCapeSat) return cachedCapeSat;
  const loader = new THREE.TextureLoader();
  const state: CapeSatelliteTextures = {
    ultra: getFallbackSatTexture(),
    detail: getFallbackSatTexture(),
    mid: getFallbackSatTexture(),
    orbital: getFallbackSatTexture(),
    florida: getFallbackSatTexture(),
    detailReady: false,
    loadedCount: 0,
  };
  const configure = (isDetail = false) => (tex: THREE.Texture) => {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(16, Math.max(1, maxAniso));
    tex.needsUpdate = true;
    if (isDetail) state.detailReady = true;
    state.loadedCount++;
    capeSatListeners.forEach((cb) => cb());
  };
  state.ultra = loader.load('/maps/cape_lz1_ultra.jpg', configure(false));
  state.detail = loader.load('/maps/cape_lz1_detail.jpg', configure(true));
  state.mid = loader.load('/maps/cape_mid.jpg', configure(false));
  state.orbital = loader.load('/maps/cape_orbital.jpg', configure(false));
  state.florida = loader.load('/maps/cape_florida.jpg', configure(false));
  cachedCapeSat = state;
  return state;
}

interface ForestPlacements {
  scrubCount: number;
  pineCount: number;
  scrubMatrices: Float32Array;
  scrubColors: Float32Array;
  pineMatrices: Float32Array;
  pineColors: Float32Array;
}

const cachedForestByQuality: Partial<Record<QualityPreset, ForestPlacements>> = {};

/**
 * Builds a multi-plane crossed 3D botanical foliage mesh (3 vertical star planes at 0°/60°/120°
 * + 2 angled canopy crown planes for aerial views) with smooth upward-biased hemispherical normals
 * so lighting looks volumetric and natural from BOTH ground level (Pont) and overhead (Suivi/Bord)!
 */
function buildBotanicalFoliageGeo(isPine: boolean): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vOff = 0;

  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    u0: number,
    v0: number,
    u1: number,
    v1: number
  ) => {
    const pts = [p0, p1, p2, p3];
    for (const [x, y, z] of pts) {
      positions.push(x, y, z);
      // Upward-biased hemispherical vertex normal prevents dark hard X-card seams!
      const len = Math.hypot(x * 0.45, 0.85, z * 0.45) || 1;
      normals.push((x * 0.45) / len, 0.85 / len, (z * 0.45) / len);
    }
    uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
    indices.push(vOff, vOff + 1, vOff + 2, vOff, vOff + 2, vOff + 3);
    vOff += 4;
  };

  // 3 intersecting vertical star planes (0°, 60°, 120°), anchored strictly at y = 0..1
  for (let i = 0; i < 3; i++) {
    const ang = (i * Math.PI) / 3;
    const dx = Math.cos(ang) * 0.5;
    const dz = Math.sin(ang) * 0.5;
    pushQuad([-dx, 0, -dz], [dx, 0, dz], [dx, 1.0, dz], [-dx, 1.0, -dz], 0, 0, 1, 1);
  }

  // 2 gently tilted horizontal canopy planes so aerial views show feathery foliage instead of thin X lines!
  const canopyHeights = isPine ? [0.64, 0.82] : [0.36, 0.58];
  const canopyRadii = isPine ? [0.46, 0.36] : [0.48, 0.38];
  const vMin = isPine ? 0.44 : 0.16;
  const vMax = isPine ? 0.96 : 0.86;
  for (let c = 0; c < 2; c++) {
    const y = canopyHeights[c];
    const r = canopyRadii[c];
    const tilt = c === 0 ? 0.08 : -0.08;
    const yaw = c * 0.75;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const rotXZ = (lx: number, lz: number, ly: number): [number, number, number] => [
      lx * cs - lz * sn,
      ly,
      lx * sn + lz * cs,
    ];
    pushQuad(
      rotXZ(-r, -r, y - tilt),
      rotXZ(r, -r, y + tilt),
      rotXZ(r, r, y + tilt),
      rotXZ(-r, r, y - tilt),
      0.06,
      vMin,
      0.94,
      vMax
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Satellite-Masked 3D Cape Canaveral Coastal Forest & Scrub (GPU-Instanced Botanical Cards, 2 draw calls!):
 * - Reads actual RGB pixels of the 4K `cape_lz1_detail.jpg` orthophoto (span = 4,200 m) once on load
 * - Places dense feathery Florida slash pines + ground-hugging saw-palmetto thickets STRICTLY on verified
 *   foliage pixels (with 4-neighbor verification), keeping LZ-1, LZ-2, LC-14, roads, beach & Atlantic 100% clear!
 * - Tints every tree from the exact satellite color beneath it so the 3D forest rises naturally out of the 4K map!
 */
const CapeForestInstances: React.FC<{
  detailTex: THREE.Texture;
  detailReady: boolean;
  padX: number;
  padZ: number;
  shadowsEnabled: boolean;
  quality: QualityPreset;
}> = React.memo(({ detailTex, detailReady, padX, padZ, shadowsEnabled, quality }) => {
  const scrubRef = useRef<THREE.InstancedMesh>(null);
  const pineRef = useRef<THREE.InstancedMesh>(null);

  const foliageMaps = useMemo(() => getFloridaFoliageTextures(), []);
  const scrubGeo = useMemo(() => buildBotanicalFoliageGeo(false), []);
  const pineGeo = useMemo(() => buildBotanicalFoliageGeo(true), []);

  useEffect(() => {
    return () => {
      scrubGeo.dispose();
      pineGeo.dispose();
    };
  }, [scrubGeo, pineGeo]);

  const placements = useMemo<ForestPlacements | null>(() => {
    const cached = cachedForestByQuality[quality];
    if (cached) return cached;
    if (!detailReady || !detailTex.image) return null;
    const img = detailTex.image as HTMLImageElement | ImageBitmap;
    if (!img || !('width' in img) || img.width < 64) return null;

    const S = 384;
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, S, S);
    const data = ctx.getImageData(0, 0, S, S).data;

    const isVegPixel = (px: number, py: number): boolean => {
      if (px < 1 || py < 1 || px >= S - 1 || py >= S - 1) return false;
      const idx = (py * S + px) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // Strict empirical Cape Canaveral foliage classifier (catches dense coastal scrub + pines, zero ocean/surf/road/pad!)
      return g > r + 4 && g > b + 9 && r >= b - 4 && lum >= 14 && lum <= 118;
    };

    const span = 4200.0;
    const cellM = span / S;
    const R_E = 6371000.0;
    const flatR = 600.0;

    let seed = 918273645;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const maxScrub = quality === 'cinema' ? 3800 : 2000;
    const maxPines = quality === 'cinema' ? 2200 : 1100;

    const candidates: { x: number; z: number; r: number; g: number; b: number; dist: number; dense: boolean }[] = [];

    for (let py = 2; py < S - 2; py++) {
      for (let px = 2; px < S - 2; px++) {
        if (!isVegPixel(px, py)) continue;
        if (!isVegPixel(px - 1, py) || !isVegPixel(px + 1, py) || !isVegPixel(px, py - 1) || !isVegPixel(px, py + 1)) {
          continue;
        }
        const relX = ((px + 0.5) / S - 0.5) * span;
        const relZ = ((py + 0.5) / S - 0.5) * span;
        const dist = Math.hypot(relX, relZ);
        if (dist < 135 || dist > 1880) continue;

        const idx = (py * S + px) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        candidates.push({ x: relX, z: relZ, r, g, b, dist, dense: lum < 74 });
      }
    }

    // Shuffle so sampling is isotropic; bias retention strongly near LZ-1 for lush dense coastal treeline
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
    }

    const scrubMatArr: number[] = [];
    const scrubColArr: number[] = [];
    const pineMatArr: number[] = [];
    const pineColArr: number[] = [];

    const dummy = new THREE.Object3D();
    const colTmp = new THREE.Color();

    let scrubCount = 0;
    let pineCount = 0;

    for (let i = 0; i < candidates.length && (scrubCount < maxScrub || pineCount < maxPines); i++) {
      const c = candidates[i];
      const keepProb = c.dist < 900 ? 0.96 : c.dist < 1420 ? 0.65 : 0.36;
      if (rand() > keepProb) continue;

      const jx = c.x + (rand() - 0.5) * cellM * 0.85;
      const jz = c.z + (rand() - 0.5) * cellM * 0.85;
      const d = Math.hypot(jx, jz);
      const dCurve = Math.max(0, d - flatR);
      const yDrop = dCurve > 0 ? Math.sqrt(Math.max(0, R_E * R_E - dCurve * dCurve)) - R_E : 0;

      // Calibrated sunlit foliage tint: pineMap/scrubMap already carries internal AO & foliage value (~0.40 linear),
      // so preserve exact satellite hue ratios while keeping linear reflectance matched to the 4K canopy underneath!
      const jitterTint = 0.86 + rand() * 0.28;
      const satGain = 1.45 * jitterTint;
      colTmp.setRGB(
        THREE.MathUtils.clamp((c.r / 255) * satGain, 0.18, 0.54),
        THREE.MathUtils.clamp((c.g / 255) * satGain * 1.09, 0.26, 0.68),
        THREE.MathUtils.clamp((c.b / 255) * satGain * 0.90, 0.14, 0.44)
      );

      if (c.dense && pineCount < maxPines && rand() < 0.42) {
        // Tall Florida Slash Pine (8 m - 15.5 m tall, natural canopy width 6.5 m - 11.5 m)
        const totalH = 8.2 + rand() * 7.4;
        const width = totalH * (0.68 + rand() * 0.24);
        dummy.position.set(jx, yDrop - 0.15, jz);
        dummy.rotation.set((rand() - 0.5) * 0.04, rand() * Math.PI * 2, (rand() - 0.5) * 0.04);
        dummy.scale.set(width, totalH, width);
        dummy.updateMatrix();
        for (let k = 0; k < 16; k++) pineMatArr.push(dummy.matrix.elements[k]);
        pineColArr.push(colTmp.r, colTmp.g, colTmp.b);
        pineCount++;
      } else if (scrubCount < maxScrub) {
        // Ground-hugging dense saw-palmetto / live-oak scrub cluster (3.2 m - 6.8 m tall, 6.5 m - 12.5 m wide)
        const h = 3.2 + rand() * 3.6;
        const w = 6.5 + rand() * 6.0;
        dummy.position.set(jx, yDrop - 0.12, jz);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(w, h, w);
        dummy.updateMatrix();
        for (let k = 0; k < 16; k++) scrubMatArr.push(dummy.matrix.elements[k]);
        scrubColArr.push(colTmp.r, colTmp.g, colTmp.b);
        scrubCount++;
      }
    }

    const built: ForestPlacements = {
      scrubCount,
      pineCount,
      scrubMatrices: new Float32Array(scrubMatArr),
      scrubColors: new Float32Array(scrubColArr),
      pineMatrices: new Float32Array(pineMatArr),
      pineColors: new Float32Array(pineColArr),
    };
    cachedForestByQuality[quality] = built;
    return built;
  }, [detailReady, detailTex, quality]);

  useEffect(() => {
    if (!placements) return;
    const mat4 = new THREE.Matrix4();
    const col = new THREE.Color();

    if (scrubRef.current && placements.scrubCount > 0) {
      for (let i = 0; i < placements.scrubCount; i++) {
        mat4.fromArray(placements.scrubMatrices, i * 16);
        scrubRef.current.setMatrixAt(i, mat4);
        col.setRGB(
          placements.scrubColors[i * 3],
          placements.scrubColors[i * 3 + 1],
          placements.scrubColors[i * 3 + 2]
        );
        scrubRef.current.setColorAt(i, col);
      }
      scrubRef.current.instanceMatrix.needsUpdate = true;
      if (scrubRef.current.instanceColor) scrubRef.current.instanceColor.needsUpdate = true;
    }

    if (pineRef.current && placements.pineCount > 0) {
      for (let i = 0; i < placements.pineCount; i++) {
        mat4.fromArray(placements.pineMatrices, i * 16);
        pineRef.current.setMatrixAt(i, mat4);
        col.setRGB(
          placements.pineColors[i * 3],
          placements.pineColors[i * 3 + 1],
          placements.pineColors[i * 3 + 2]
        );
        pineRef.current.setColorAt(i, col);
      }
      pineRef.current.instanceMatrix.needsUpdate = true;
      if (pineRef.current.instanceColor) pineRef.current.instanceColor.needsUpdate = true;
    }
  }, [placements]);

  if (!placements || (placements.scrubCount === 0 && placements.pineCount === 0)) return null;

  return (
    <group position={[padX, -0.45, padZ]}>
      {placements.scrubCount > 0 && (
        <instancedMesh
          key={`scrub-${placements.scrubCount}`}
          ref={scrubRef}
          args={[scrubGeo, undefined, placements.scrubCount]}
          receiveShadow={shadowsEnabled}
          frustumCulled={false}
        >
          <meshStandardMaterial
            map={foliageMaps.scrubMap}
            alphaTest={0.44}
            side={THREE.DoubleSide}
            roughness={0.94}
            metalness={0.0}
          />
        </instancedMesh>
      )}
      {placements.pineCount > 0 && (
        <instancedMesh
          key={`pine-${placements.pineCount}`}
          ref={pineRef}
          args={[pineGeo, undefined, placements.pineCount]}
          receiveShadow={shadowsEnabled}
          frustumCulled={false}
        >
          <meshStandardMaterial
            map={foliageMaps.pineMap}
            alphaTest={0.44}
            side={THREE.DoubleSide}
            roughness={0.92}
            metalness={0.0}
          />
        </instancedMesh>
      )}
    </group>
  );
});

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

    const [satReadyTick, setSatReadyTick] = useState(0);
    useEffect(() => {
      if (site !== 'lz1') return;
      const bump = () => setSatReadyTick((v) => v + 1);
      capeSatListeners.add(bump);
      if (satTextures?.detailReady) bump();
      return () => {
        capeSatListeners.delete(bump);
      };
    }, [site, satTextures]);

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
        uSatLoaded: { value: satTextures && satTextures.loadedCount >= 5 ? 1.0 : 0.0 },
        uSatUltra: { value: satTextures?.ultra ?? getFallbackSatTexture() },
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
          outerGroundMatRef.current.uniforms.uSatUltra.value = satTextures.ultra;
          outerGroundMatRef.current.uniforms.uSatDetail.value = satTextures.detail;
          outerGroundMatRef.current.uniforms.uSatMid.value = satTextures.mid;
          outerGroundMatRef.current.uniforms.uSatOrbital.value = satTextures.orbital;
          outerGroundMatRef.current.uniforms.uSatFlorida.value = satTextures.florida;
          outerGroundMatRef.current.uniforms.uSatLoaded.value = satTextures.loadedCount >= 5 ? 1.0 : 0.0;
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
          shadow-mapSize-width={quality === 'cinema' ? 4096 : 2048}
          shadow-mapSize-height={quality === 'cinema' ? 4096 : 2048}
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
          /* ===================== SITE 2: REAL 5-LAYER 4K CURVED-EARTH SATELLITE CAPE CANAVERAL & FLORIDA ===================== */
          <group key="site-lz1">
            {/* True spherical WGS-84 curved Earth (1,150 km radius, 5x 4K satellite layers -> 26 cm/px at LZ-1, ZERO fog!) */}
            <mesh key="cape-mesh" ref={outerGroundMeshRef} geometry={curvedEarthGeo} position={[pad3.x, -0.45, pad3.z]} frustumCulled={false}>
              <shaderMaterial
                key="cape-mat"
                ref={outerGroundMatRef}
                vertexShader={CAPE_CANAVERAL_VERT}
                fragmentShader={CAPE_CANAVERAL_FRAG}
                uniforms={outerGroundUniforms}
              />
            </mesh>

            {/* Satellite-masked 3D Cape Canaveral coastal slash pines & scrub (strictly on real foliage pixels!) */}
            {quality !== 'performance' && satTextures && satReadyTick >= 0 && (
              <CapeForestInstances
                detailTex={satTextures.detail}
                detailReady={satTextures.detailReady}
                padX={pad3.x}
                padZ={pad3.z}
                shadowsEnabled={shadowsEnabled}
                quality={quality}
              />
            )}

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
              {/* Real SpaceX LZ-1 85m Sunlit Concrete Pad seamlessly bevelled into the 26 cm/px crushed-limestone apron */}
              <mesh position={[0, -0.24, 0]} receiveShadow>
                <cylinderGeometry args={[42.6, 46.2, 0.44, 96]} />
                <meshStandardMaterial
                  map={apronTex?.map}
                  roughnessMap={apronTex?.roughnessMap}
                  bumpMap={apronTex?.bumpMap}
                  bumpScale={0.04}
                  color="#d4ccb8"
                  roughness={0.94}
                  metalness={0.03}
                />
              </mesh>
              {lz1Tex && (
                <mesh position={[0, 0.015, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
                  <circleGeometry args={[42.6, 96]} />
                  <meshStandardMaterial
                    map={lz1Tex.map}
                    roughnessMap={lz1Tex.roughnessMap}
                    bumpMap={lz1Tex.bumpMap}
                    bumpScale={0.05}
                    roughness={0.92}
                    metalness={0.04}
                    polygonOffset
                    polygonOffsetFactor={-2}
                  />
                </mesh>
              )}
              {/* Perimeter Lightning Protection Towers around LZ-1 (r = 68 m at cardinal azimuths — clear of Pont camera!) */}
              {[0, 1, 2, 3].map((idx) => {
                const a = (idx * Math.PI) / 2 + 0.08;
                const px = Math.cos(a) * 68;
                const pz = Math.sin(a) * 68;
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
