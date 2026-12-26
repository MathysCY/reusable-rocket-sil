import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { TelemetryFrame } from '../types';

interface ExhaustPlumeProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  nozzleRadius: number;
  boosterHeight: number;
}

const PLUME_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uThrottle;
  uniform float uAltFactor;
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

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
    float down = 1.0 - uv.y;
    vec3 pos = position;

    float expand = 1.0 + uAltFactor * 0.55 * pow(down, 0.85);
    float turb = (noise3(vec3(pos.xz * 2.2, down * 5.0 - uTime * 24.0)) - 0.5) * 0.24 * down * (0.4 + uThrottle);
    pos.x *= expand + turb;
    pos.z *= expand + turb;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vNormalDir = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PLUME_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uThrottle;
  uniform float uAltFactor;
  uniform float uIsCore;
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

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
    float down = 1.0 - vUv.y;
    float ndotv = abs(dot(normalize(vNormalDir), normalize(vViewDir)));
    float fresnel = pow(clamp(ndotv, 0.0, 1.0), mix(1.35, 1.85, uIsCore));

    float n1 = fbm(vec2(vUv.x * 7.0, down * 6.5 - uTime * 22.0));
    float n2 = fbm(vec2(vUv.x * 13.0 + 4.0, down * 14.0 - uTime * 38.0));
    float plasma = 0.55 * n1 + 0.45 * n2;

    float shockFreq = mix(24.0, 11.0, uAltFactor);
    float shockWave = 0.5 + 0.5 * cos(down * shockFreq - 0.55);
    float machDiamonds = pow(shockWave, 5.5) * exp(-down * 3.1) * (1.0 - 0.55 * uAltFactor);

    float topFade = smoothstep(0.0, 0.045, down);
    float tailCut = 1.0 - smoothstep(0.18, 0.96, down + (plasma - 0.5) * 0.22);
    float envelope = topFade * tailCut * fresnel;

    vec3 colBlueWhite = vec3(1.85, 2.05, 2.75);
    vec3 colHotGold   = vec3(2.40, 1.75, 0.65);
    vec3 colFlameOrg  = vec3(1.85, 0.68, 0.14);
    vec3 colDeepRed   = vec3(0.75, 0.18, 0.03);

    vec3 col = mix(colHotGold, colFlameOrg, smoothstep(0.08, 0.58, down));
    col = mix(col, colDeepRed, smoothstep(0.55, 0.95, down));

    float throatGlow = exp(-down * 10.0);
    col += colBlueWhite * (throatGlow * 0.85 + machDiamonds * mix(0.65, 1.55, uIsCore));
    col *= (0.76 + 0.48 * plasma) * (0.55 + 0.75 * uThrottle);

    float alpha = envelope * (0.36 + 0.64 * plasma) * clamp(uThrottle * 1.35, 0.0, 1.0);
    if (uIsCore > 0.5) {
      alpha = clamp(envelope * (0.65 + 0.5 * machDiamonds + 0.35 * throatGlow) * clamp(uThrottle * 1.4, 0.0, 1.0), 0.0, 1.0);
    }

    if (alpha < 0.008) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

export const ExhaustPlume: React.FC<ExhaustPlumeProps> = ({
  frameRef,
  nozzleRadius,
  boosterHeight,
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
      uIsCore: { value: 0.0 },
    }),
    []
  );

  const coreUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uThrottle: { value: 0 },
      uAltFactor: { value: 0 },
      uIsCore: { value: 1.0 },
    }),
    []
  );

  useFrame(({ clock }) => {
    const f = frameRef.current;
    const throttle = f ? f.truth.throttle : 0;
    const agl = f ? f.truth.agl : 0;
    const visible = throttle > 0.015;

    if (groupRef.current) {
      groupRef.current.visible = visible;
    }
    if (!visible) {
      if (lightRef.current) lightRef.current.intensity = 0;
      return;
    }

    const t = clock.getElapsedTime();
    const altFactor = THREE.MathUtils.clamp(agl / 4500, 0, 1);

    if (outerMatRef.current) {
      outerMatRef.current.uniforms.uTime.value = t;
      outerMatRef.current.uniforms.uThrottle.value = throttle;
      outerMatRef.current.uniforms.uAltFactor.value = altFactor;
    }
    if (coreMatRef.current) {
      coreMatRef.current.uniforms.uTime.value = t;
      coreMatRef.current.uniforms.uThrottle.value = throttle;
      coreMatRef.current.uniforms.uAltFactor.value = altFactor;
    }
    if (groupRef.current) {
      const flicker = 0.96 + 0.08 * Math.sin(t * 63.0) * Math.cos(t * 41.0);
      const len = (0.48 + 1.05 * throttle) * flicker;
      const rad = 0.88 + 0.25 * throttle;
      groupRef.current.scale.set(rad, len, rad);
    }
    if (lightRef.current) {
      const lFlicker = 0.9 + 0.18 * Math.sin(t * 53.0 + Math.cos(t * 29.0));
      lightRef.current.intensity = throttle * 2600 * lFlicker;
    }
  });

  const plumeLen = boosterHeight * 0.62;
  const topR = nozzleRadius * 0.88;
  const botR = nozzleRadius * 2.15;

  return (
    <group ref={groupRef} position={[0, -nozzleRadius * 1.12, 0]} visible={false}>
      <mesh position={[0, -plumeLen * 0.5, 0]}>
        <cylinderGeometry args={[topR, botR, plumeLen, 32, 24, true]} />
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
        <cylinderGeometry args={[topR * 0.56, botR * 0.22, plumeLen * 0.68, 24, 24, true]} />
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

      <pointLight
        ref={lightRef}
        position={[0, -nozzleRadius * 3.2, 0]}
        color="#ff9e42"
        intensity={0}
        distance={210}
        decay={1.65}
      />
    </group>
  );
};
