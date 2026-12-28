import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { TelemetryFrame } from '../types';

interface ExhaustPlumeProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  nozzleRadius: number;
  boosterHeight: number;
  engineBit?: number; // 0 = center, 1 = outer +X, 5 = outer -X
  emitLight?: boolean;
}

const PLUME_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uThrottle;
  uniform float uAltFactor;
  uniform float uSrp;
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;
  varying float vWorldY;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
      f.z
    );
  }

  void main() {
    vUv = uv;
    float down = clamp(1.0 - uv.y, 0.0, 1.0);
    vec3 pos = position;

    // Barometric altitude plume under-expansion (tight jet at sea level -> wide Entry Burn tulip at 15-20 km)
    // Plus supersonic retropropulsion (SRP) bow-shock counterflow flare! (100% ANGLE NaN-safe)
    float tulip = pow(max(down, 0.0001), 0.78);
    float srpFlare = uSrp * 1.45 * sin(down * 3.14159);
    float expand = 1.0 + uAltFactor * 1.95 * tulip + srpFlare;
    float turb = (noise3(vec3(pos.xz * 2.2, down * 5.0 - uTime * 24.0)) - 0.5) * (0.24 + 0.18 * uSrp) * down * (0.4 + uThrottle);
    pos.x *= expand + turb;
    pos.z *= expand + turb;

    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vWorldY = wp.y;
    vec4 mvPos = viewMatrix * wp;
    vec3 nRaw = normalMatrix * normal;
    vNormalDir = length(nRaw) > 1e-5 ? normalize(nRaw) : vec3(0.0, 1.0, 0.0);
    vViewDir = length(mvPos.xyz) > 1e-5 ? normalize(-mvPos.xyz) : vec3(0.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PLUME_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uThrottle;
  uniform float uAltFactor;
  uniform float uSrp;
  uniform float uTeaTeb;
  uniform float uClipY;
  uniform float uIsCore;
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;
  varying float vWorldY;

  float hash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash2(i);
    float b = hash2(i + vec2(1.0, 0.0));
    float c = hash2(i + vec2(0.0, 1.0));
    float d = hash2(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise2(p);
      p = p * 2.07 + vec2(13.1, 7.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    // Physical deck/ground plane clipping — ZERO exhaust penetration under the barge or pad!
    float deckFade = smoothstep(uClipY - 0.25, uClipY + 1.35, vWorldY);
    if (deckFade < 0.01) discard;

    float down = clamp(1.0 - vUv.y, 0.0, 1.0);
    vec3 nSafe = length(vNormalDir) > 1e-5 ? normalize(vNormalDir) : vec3(0.0, 1.0, 0.0);
    vec3 vSafe = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
    float ndotv = abs(dot(nSafe, vSafe));
    float fresnel = pow(max(clamp(ndotv, 0.0, 1.0), 0.0001), mix(1.35, 1.85, uIsCore));

    float n1 = fbm(vec2(vUv.x * 7.0, down * 6.5 - uTime * 24.0));
    float n2 = fbm(vec2(vUv.x * 13.0 + 4.0, down * 14.0 - uTime * 40.0));
    float plasma = 0.55 * n1 + 0.45 * n2;

    float shockFreq = mix(24.0, 10.5, uAltFactor);
    float shockWave = clamp(0.5 + 0.5 * cos(down * shockFreq - 0.55), 0.0001, 1.0);
    float machDiamonds = pow(shockWave, 5.5) * exp(-down * 3.1) * (1.0 - 0.55 * uAltFactor);

    float topFade = smoothstep(0.0, 0.045, down);
    float tailCut = 1.0 - smoothstep(0.18, 0.96, down + (plasma - 0.5) * 0.22);
    float envelope = topFade * tailCut * fresnel * deckFade;

    vec3 colBlueWhite = vec3(1.85, 2.05, 2.75);
    vec3 colHotGold   = vec3(2.40, 1.75, 0.65);
    vec3 colFlameOrg  = vec3(1.85, 0.68, 0.14);
    vec3 colDeepRed   = vec3(0.75, 0.18, 0.03);
    vec3 colSrpShock  = vec3(2.10, 0.88, 1.55); // High-altitude supersonic bow-shock plasma interaction
    vec3 colTeaTeb    = vec3(0.35, 2.85, 0.85); // Iconic SpaceX green TEA-TEB igniter flash!

    vec3 col = mix(colHotGold, colFlameOrg, smoothstep(0.08, 0.58, down));
    col = mix(col, colDeepRed, smoothstep(0.55, 0.95, down));

    // High-altitude under-expandedEntry Burn violet/amber bow-shock sheath
    float rim = pow(max(1.0 - clamp(ndotv, 0.0, 1.0), 0.0001), 1.9);
    col = mix(col, colSrpShock, clamp(uSrp * (0.28 + 0.52 * rim) * smoothstep(0.10, 0.65, down), 0.0, 0.62));

    float throatGlow = exp(-down * 10.0);
    col += colBlueWhite * (throatGlow * 0.85 + machDiamonds * mix(0.65, 1.55, uIsCore));
    col = mix(col, colTeaTeb, clamp(uTeaTeb * 0.88 * (0.45 + 0.55 * plasma), 0.0, 0.92));
    col *= (0.76 + 0.48 * plasma) * (0.55 + 0.75 * uThrottle);

    // Slight brightening right at deck impingement boundary
    float impingeGlow = (1.0 - smoothstep(uClipY, uClipY + 3.5, vWorldY)) * 0.45;
    col += colHotGold * impingeGlow;

    float alpha = envelope * (0.36 + 0.64 * plasma) * clamp(max(uThrottle * 1.35, uTeaTeb * 0.95), 0.0, 1.0);
    if (uIsCore > 0.5) {
      alpha = clamp(envelope * (0.65 + 0.5 * machDiamonds + 0.35 * throatGlow) * clamp(max(uThrottle * 1.4, uTeaTeb), 0.0, 1.0), 0.0, 1.0);
    }

    if (alpha < 0.008) discard;
    col = clamp(col, vec3(0.0), vec3(6.5));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

export const ExhaustPlume: React.FC<ExhaustPlumeProps> = ({
  frameRef,
  nozzleRadius,
  boosterHeight,
  engineBit = 0,
  emitLight = true,
}) => {
  const outerMatRef = useRef<THREE.ShaderMaterial>(null);
  const coreMatRef = useRef<THREE.ShaderMaterial>(null);
  const lightRef = useRef<THREE.PointLight>(null);
  const groupRef = useRef<THREE.Group>(null);

  const outerUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uThrottle: { value: 0 },
      uAltFactor: { value: 0 },
      uSrp: { value: 0 },
      uTeaTeb: { value: 0 },
      uClipY: { value: 0 },
      uIsCore: { value: 0.0 },
    }),
    []
  );

  const coreUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uThrottle: { value: 0 },
      uAltFactor: { value: 0 },
      uSrp: { value: 0 },
      uTeaTeb: { value: 0 },
      uClipY: { value: 0 },
      uIsCore: { value: 1.0 },
    }),
    []
  );

  useFrame(({ clock }) => {
    const f = frameRef.current;
    if (!f) {
      if (groupRef.current) groupRef.current.visible = false;
      if (lightRef.current) lightRef.current.intensity = 0;
      return;
    }

    const mask = f.truth.eng_mask ?? (f.truth.throttle > 0.015 ? 1 : 0);
    const engineLit = (mask & (1 << engineBit)) !== 0;
    const throttle = engineLit ? f.truth.throttle : 0;
    const teaTeb = engineLit ? (f.truth.tea_teb ?? 0) : 0;
    const visible = throttle > 0.015 || teaTeb > 0.05;

    if (groupRef.current) groupRef.current.visible = visible;
    if (!visible) {
      if (lightRef.current) lightRef.current.intensity = 0;
      return;
    }

    const t = clock.getElapsedTime();
    const agl = Math.max(0, f.truth.agl);
    // Physical barometric pressure expansion ratio 1 - exp(-h / 7000) across 0..25 km
    const altFactor = THREE.MathUtils.clamp(1 - Math.exp(-agl / 7000), 0, 1);
    const srpFactor = THREE.MathUtils.clamp((f.truth.mach - 0.95) / 0.85, 0, 1) * throttle;
    // Static barge/pad deck plane at y = 0.05 (platform stays completely stationary)
    const deckY = 0.05;

    if (outerMatRef.current) {
      outerMatRef.current.uniforms.uTime.value = t;
      outerMatRef.current.uniforms.uThrottle.value = throttle;
      outerMatRef.current.uniforms.uAltFactor.value = altFactor;
      outerMatRef.current.uniforms.uSrp.value = srpFactor;
      outerMatRef.current.uniforms.uTeaTeb.value = teaTeb;
      outerMatRef.current.uniforms.uClipY.value = deckY;
    }
    if (coreMatRef.current) {
      coreMatRef.current.uniforms.uTime.value = t;
      coreMatRef.current.uniforms.uThrottle.value = throttle;
      coreMatRef.current.uniforms.uAltFactor.value = altFactor;
      coreMatRef.current.uniforms.uSrp.value = srpFactor;
      coreMatRef.current.uniforms.uTeaTeb.value = teaTeb;
      coreMatRef.current.uniforms.uClipY.value = deckY;
    }
    if (groupRef.current) {
      const flicker = 0.96 + 0.08 * Math.sin(t * 63.0 + engineBit * 2.1) * Math.cos(t * 41.0);
      const len = (0.48 + 1.05 * Math.max(throttle, teaTeb * 0.5) + altFactor * 0.45) * flicker;
      const rad = 0.88 + 0.25 * throttle + altFactor * 0.35;
      groupRef.current.scale.set(rad, len, rad);
    }
    if (lightRef.current && emitLight) {
      const lFlicker = 0.9 + 0.18 * Math.sin(t * 53.0 + Math.cos(t * 29.0));
      const outerBoost = ((mask & 0x022) !== 0 ? 1.55 : 1.0);
      lightRef.current.intensity = Math.max(throttle, teaTeb * 0.7) * 2800 * outerBoost * lFlicker;
      if (teaTeb > 0.15) {
        lightRef.current.color.setRGB(0.45 + 0.55 * (1 - teaTeb), 0.95, 0.45 * teaTeb + 0.25);
      } else {
        lightRef.current.color.set('#ff9e42');
      }
    }
  });

  const plumeLen = boosterHeight * (engineBit === 0 ? 0.62 : 0.54);
  const topR = nozzleRadius * 0.88;
  const botR = nozzleRadius * 2.15;

  return (
    <group ref={groupRef} position={[0, -nozzleRadius * 1.12, 0]} visible={false}>
      <mesh position={[0, -plumeLen * 0.5, 0]}>
        <cylinderGeometry args={[topR, botR, plumeLen, 28, 20, true]} />
        <shaderMaterial
          ref={outerMatRef}
          vertexShader={PLUME_VERT}
          fragmentShader={PLUME_FRAG}
          uniforms={outerUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          toneMapped={false}
        />
      </mesh>

      <mesh position={[0, -plumeLen * 0.34, 0]}>
        <cylinderGeometry args={[topR * 0.56, botR * 0.22, plumeLen * 0.68, 22, 18, true]} />
        <shaderMaterial
          ref={coreMatRef}
          vertexShader={PLUME_VERT}
          fragmentShader={PLUME_FRAG}
          uniforms={coreUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          toneMapped={false}
        />
      </mesh>

      {emitLight && (
        <pointLight
          ref={lightRef}
          position={[0, -nozzleRadius * 3.2, 0]}
          color="#ff9e42"
          intensity={0}
          distance={230}
          decay={1.65}
        />
      )}
    </group>
  );
};
