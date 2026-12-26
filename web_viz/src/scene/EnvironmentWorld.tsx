import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Environment, Grid, Lightformer, Line, Stars, Text } from '@react-three/drei';
import * as THREE from 'three';
import { LandingSite, MonteCarloData, QualityPreset, SkyPreset, TelemetryFrame, Vec3Tuple } from '../types';
import { enuToThree } from '../coords';
import { getAsdsDeckPbrTextures, getLz1PadPbrTextures } from './pbrTextures';

interface EnvironmentWorldProps {
  site: LandingSite;
  sky: SkyPreset;
  quality: QualityPreset;
  shadowsEnabled: boolean;
  targetPad: Vec3Tuple;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  showEngineering: boolean;
  showMcBundle: boolean;
  mcData: MonteCarloData | null;
}

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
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
  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = clamp(dir.y, 0.0, 1.0);

    // Rayleigh vertical gradient + stratosphere darkening at high altitude
    vec3 zenith = mix(uZenithColor, vec3(0.01, 0.015, 0.03), uStratosphere * 0.72);
    vec3 horizon = mix(uHorizonColor, vec3(0.05, 0.08, 0.14), uStratosphere * 0.55);
    vec3 col = mix(horizon, zenith, pow(elev, 0.52));

    // Mie forward scattering haze near sun
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float mie = pow(sunDot, 10.0) * 0.45 * uSunGlow + pow(sunDot, 160.0) * 1.4 * uSunGlow;
    float sunDisk = smoothstep(0.9992, 0.99975, sunDot) * 2.8 * uSunGlow;

    // Warm horizon band near sun azimuth
    float horizonBand = exp(-abs(dir.y) * 9.0) * (0.28 + 0.72 * pow(sunDot, 3.0)) * uSunGlow;
    col += uSunColor * (mie + sunDisk + horizonBand * 0.42);

    // Below horizon blends smoothly into deep ocean/ground mist
    if (dir.y < 0.0) {
      col = mix(horizon, zenith * 0.35, clamp(-dir.y * 5.0, 0.0, 1.0));
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

const OCEAN_VERT = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorldPos;
  varying float vWaveH;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float d = length(wp.xz);
    float atten = 1.0 / (1.0 + d * 0.0007);
    float w1 = sin(wp.x * 0.045 + uTime * 1.15) * cos(wp.z * 0.038 + uTime * 0.92) * 0.48;
    float w2 = sin((wp.x * 0.09 - wp.z * 0.07) + uTime * 1.75) * 0.22;
    float h = (w1 + w2) * atten;
    wp.y += h;
    vWaveH = h;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const OCEAN_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uWaterDeep;
  uniform vec3 uWaterShallow;
  uniform vec3 uFogColor;
  uniform vec3 uPlumePos;
  uniform float uPlumeIntensity;
  varying vec3 vWorldPos;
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
    float dist = length(cameraPosition - vWorldPos);

    // Multi-frequency animated surface ripples for crisp specular normals
    float eps = 0.65;
    float n0 = noise(p * 0.14 + vec2(uTime * 0.42, uTime * 0.28)) * 0.55
             + noise(p * 0.36 - vec2(uTime * 0.65, -uTime * 0.48)) * 0.28
             + noise(p * 0.95 + vec2(uTime * 0.9, uTime * 0.7)) * 0.12;
    float nx = noise((p + vec2(eps, 0.0)) * 0.14 + vec2(uTime * 0.42, uTime * 0.28)) * 0.55
             + noise((p + vec2(eps, 0.0)) * 0.36 - vec2(uTime * 0.65, -uTime * 0.48)) * 0.28;
    float nz = noise((p + vec2(0.0, eps)) * 0.14 + vec2(uTime * 0.42, uTime * 0.28)) * 0.55
             + noise((p + vec2(0.0, eps)) * 0.36 - vec2(uTime * 0.65, -uTime * 0.48)) * 0.28;

    vec3 N = normalize(vec3((n0 - nx) * 0.85, 1.0, (n0 - nz) * 0.85));
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    vec3 baseWater = mix(uWaterDeep, uWaterShallow, clamp(fresnel * 0.75 + vWaveH * 0.25 + 0.2, 0.0, 1.0));

    // Sun / moon specular path across ocean swells
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 140.0) * 1.45 + pow(max(dot(N, H), 0.0), 22.0) * 0.18;
    vec3 col = baseWater + uSunColor * spec;

    // Real-time rocket exhaust orange reflection across ocean waves!
    if (uPlumeIntensity > 0.02) {
      vec3 toPlume = uPlumePos - vWorldPos;
      float pDist = length(toPlume);
      vec3 Lp = toPlume / max(pDist, 1.0);
      vec3 Hp = normalize(Lp + V);
      float pSpec = pow(max(dot(N, Hp), 0.0), 36.0);
      float pAtten = uPlumeIntensity / (1.0 + pDist * pDist * 0.00018);
      col += vec3(1.9, 0.82, 0.24) * (pSpec * 1.4 + 0.18) * pAtten;
    }

    // Subtle sea foam collar around ASDS barge perimeter (92m x 54m)
    vec2 bargeEdge = abs(p) - vec2(46.0, 27.0);
    float bargeDist = length(max(bargeEdge, 0.0)) + min(max(bargeEdge.x, bargeEdge.y), 0.0);
    float foam = smoothstep(5.5, 0.2, abs(bargeDist)) * (0.45 + 0.55 * n0);
    col = mix(col, vec3(0.76, 0.83, 0.88), clamp(foam * 0.52, 0.0, 0.55));

    // Distance atmospheric horizon fog
    float fogF = smoothstep(1400.0, 6600.0, dist);
    col = mix(col, uFogColor, fogF);

    gl_FragColor = vec4(col, 1.0);
  }
`;

function getSkyConfig(sky: SkyPreset) {
  if (sky === 'night') {
    return {
      sunDir: new THREE.Vector3(-0.35, 0.28, -0.88).normalize(),
      sunPos: [-350, 280, -880] as [number, number, number],
      sunIntensity: 0.42,
      sunColor: '#9ab4e8',
      hemiSky: '#1c2842',
      hemiGround: '#07090d',
      hemiIntensity: 0.35,
      zenith: new THREE.Color('#04060c'),
      horizon: new THREE.Color('#0c1220'),
      sunShaderCol: new THREE.Color('#6a8bc4'),
      sunGlow: 0.22,
      waterDeep: new THREE.Color('#03070e'),
      waterShallow: new THREE.Color('#0b1829'),
      fog: '#0a0f1a',
      starsOpacity: 1.0,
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
      fog: '#6c95ba',
      starsOpacity: 0.0,
      floodlightIntensity: 0,
    };
  }
  // Default: Golden Hour / Cinematic Twilight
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
    fog: '#26232a',
    starsOpacity: 0.45,
    floodlightIntensity: 1100,
  };
}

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

export const EnvironmentWorld: React.FC<EnvironmentWorldProps> = React.memo(({
  site,
  sky,
  quality,
  shadowsEnabled,
  targetPad,
  frameRef,
  showEngineering,
  showMcBundle,
  mcData,
}) => {
  const pad3 = useMemo(() => enuToThree(targetPad), [targetPad]);
  const cfg = useMemo(() => getSkyConfig(sky), [sky]);
  const asdsTex = useMemo(() => getAsdsDeckPbrTextures(), []);
  const lz1Tex = useMemo(() => getLz1PadPbrTextures(), []);

  const skyMatRef = useRef<THREE.ShaderMaterial>(null);
  const oceanMatRef = useRef<THREE.ShaderMaterial>(null);
  const beaconMatRef = useRef<THREE.MeshBasicMaterial>(null);

  const skyUniforms = useMemo(
    () => ({
      uSunDir: { value: cfg.sunDir.clone() },
      uZenithColor: { value: cfg.zenith.clone() },
      uHorizonColor: { value: cfg.horizon.clone() },
      uSunColor: { value: cfg.sunShaderCol.clone() },
      uSunGlow: { value: cfg.sunGlow },
      uStratosphere: { value: 0 },
    }),
    []
  );

  const oceanUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uSunDir: { value: cfg.sunDir.clone() },
      uSunColor: { value: cfg.sunShaderCol.clone() },
      uWaterDeep: { value: cfg.waterDeep.clone() },
      uWaterShallow: { value: cfg.waterShallow.clone() },
      uFogColor: { value: new THREE.Color(cfg.fog) },
      uPlumePos: { value: new THREE.Vector3(0, 50, 0) },
      uPlumeIntensity: { value: 0 },
    }),
    []
  );

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const frame = frameRef.current;
    const agl = frame ? frame.truth.agl : 0;
    const strat = THREE.MathUtils.clamp((agl - 900) / 3500, 0, 1);

    if (skyMatRef.current) {
      skyMatRef.current.uniforms.uSunDir.value.copy(cfg.sunDir);
      skyMatRef.current.uniforms.uZenithColor.value.copy(cfg.zenith);
      skyMatRef.current.uniforms.uHorizonColor.value.copy(cfg.horizon);
      skyMatRef.current.uniforms.uSunColor.value.copy(cfg.sunShaderCol);
      skyMatRef.current.uniforms.uSunGlow.value = cfg.sunGlow;
      skyMatRef.current.uniforms.uStratosphere.value = strat;
    }

    if (oceanMatRef.current) {
      oceanMatRef.current.uniforms.uTime.value = t;
      oceanMatRef.current.uniforms.uSunDir.value.copy(cfg.sunDir);
      oceanMatRef.current.uniforms.uSunColor.value.copy(cfg.sunShaderCol);
      oceanMatRef.current.uniforms.uWaterDeep.value.copy(cfg.waterDeep);
      oceanMatRef.current.uniforms.uWaterShallow.value.copy(cfg.waterShallow);
      oceanMatRef.current.uniforms.uFogColor.value.set(cfg.fog);
      if (frame && frame.truth.throttle > 0.02) {
        const np = enuToThree(frame.truth.nozzle_pos);
        oceanMatRef.current.uniforms.uPlumePos.value.copy(np);
        oceanMatRef.current.uniforms.uPlumeIntensity.value = frame.truth.throttle;
      } else {
        oceanMatRef.current.uniforms.uPlumeIntensity.value = 0;
      }
    }

    if (beaconMatRef.current) {
      const blink = Math.sin(t * 4.2) > 0.25 ? 2.6 : 0.2;
      beaconMatRef.current.color.setRGB(blink, 0.14 * blink, 0.12 * blink);
    }
  });

  const makeRing = (radius: number, segs = 64) => {
    const pts: [number, number, number][] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push([Math.cos(a) * radius, 0.14, Math.sin(a) * radius]);
    }
    return pts;
  };

  const makeEllipse = (cx: number, cy: number, a: number, b: number, angleDeg: number) => {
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
  };

  return (
    <>
      <color attach="background" args={[cfg.fog]} />
      <fog attach="fog" args={[cfg.fog, 2200, 8200]} />

      {/* Offline Procedural IBL Environment (memoized: NEVER re-bakes cubemap during flight) */}
      <SkyIBL
        sky={sky}
        quality={quality}
        hemiSky={cfg.hemiSky}
        sunColor={cfg.sunColor}
        sunPos={cfg.sunPos}
      />

      {/* Physical Rayleigh/Mie Sky Dome */}
      <mesh scale={[9500, 9500, 9500]}>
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

      {/* Starfield visible at night or twilight */}
      {sky !== 'day' && (
        <Stars radius={4200} depth={120} count={2400} factor={4.5} saturation={0} fade speed={0.2} />
      )}

      {/* Primary Key Sun/Moon Light + Atmospheric Hemisphere Fill */}
      <hemisphereLight args={[cfg.hemiSky, cfg.hemiGround, cfg.hemiIntensity]} />
      <directionalLight
        position={cfg.sunPos}
        intensity={cfg.sunIntensity}
        color={cfg.sunColor}
        castShadow={shadowsEnabled && quality !== 'performance'}
        shadow-mapSize-width={quality === 'cinema' ? 2048 : 1024}
        shadow-mapSize-height={quality === 'cinema' ? 2048 : 1024}
        shadow-camera-far={2600}
        shadow-camera-left={-180}
        shadow-camera-right={180}
        shadow-camera-top={180}
        shadow-camera-bottom={-180}
        shadow-bias={-0.0004}
      />

      {/* ===================== SITE 1: OFFSHORE ASDS DRONE SHIP + ANIMATED OCEAN ===================== */}
      {site === 'asds' ? (
        <>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.85, 0]}>
            <planeGeometry args={[14000, 14000, quality === 'cinema' ? 140 : 72, quality === 'cinema' ? 140 : 72]} />
            <shaderMaterial
              ref={oceanMatRef}
              vertexShader={OCEAN_VERT}
              fragmentShader={OCEAN_FRAG}
              uniforms={oceanUniforms}
            />
          </mesh>

          <group position={[pad3.x, 0, pad3.z]}>
            {/* Main Weathered Steel Landing Deck (92m x 54m) */}
            <mesh position={[0, -0.35, 0]} receiveShadow castShadow>
              <boxGeometry args={[92, 0.7, 54]} />
              <meshStandardMaterial
                map={asdsTex.map}
                roughnessMap={asdsTex.roughnessMap}
                bumpMap={asdsTex.bumpMap}
                bumpScale={0.04}
                roughness={0.86}
                metalness={0.34}
              />
            </mesh>

            {/* Heavy Marine Hull Below Waterline */}
            <mesh position={[0, -2.1, 0]}>
              <boxGeometry args={[91, 2.9, 53]} />
              <meshStandardMaterial color="#11151b" roughness={0.78} metalness={0.42} />
            </mesh>
            {/* Red anti-fouling lower hull waterline band */}
            <mesh position={[0, -2.8, 0]}>
              <boxGeometry args={[91.4, 0.75, 53.4]} />
              <meshStandardMaterial color="#4c1919" roughness={0.82} metalness={0.2} />
            </mesh>

            {/* 4 Corner Deck Equipment Containers, Azimuth Thruster Pods & Floodlights */}
            {[
              [-40, -22],
              [40, -22],
              [-40, 22],
              [40, 22],
            ].map(([cx, cz], idx) => (
              <group key={idx} position={[cx, 0, cz]}>
                {/* Armored generator / telemetry equipment container */}
                <mesh position={[0, 1.5, 0]} castShadow receiveShadow>
                  <boxGeometry args={[7.4, 3.0, 4.2]} />
                  <meshStandardMaterial color="#1e242c" roughness={0.62} metalness={0.48} />
                </mesh>
                {/* Azimuth station-keeping thruster pod at barge corner */}
                <mesh position={[cx > 0 ? 4.8 : -4.8, 0.4, cz > 0 ? 3.5 : -3.5]} castShadow>
                  <cylinderGeometry args={[1.35, 1.45, 2.2, 14]} />
                  <meshStandardMaterial color="#2c333f" roughness={0.45} metalness={0.65} />
                </mesh>
                {/* Floodlight mast & glowing lamp head */}
                <mesh position={[0, 4.6, 0]}>
                  <cylinderGeometry args={[0.14, 0.18, 3.4, 8]} />
                  <meshStandardMaterial color="#475569" metalness={0.8} roughness={0.3} />
                </mesh>
                <mesh position={[0, 6.4, 0]}>
                  <boxGeometry args={[1.0, 0.45, 0.5]} />
                  <meshBasicMaterial
                    color={
                      cfg.floodlightIntensity > 0
                        ? new THREE.Color(2.4, 2.2, 1.8)
                        : new THREE.Color('#64748b')
                    }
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

            {/* Bow Blast Wall & Comms Radar Mast */}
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
        </>
      ) : (
        /* ===================== SITE 2: COASTAL CONCRETE LZ-1 PAD ===================== */
        <>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.45, 0]} receiveShadow>
            <planeGeometry args={[14000, 14000]} />
            <meshStandardMaterial color="#15191e" roughness={0.96} metalness={0.04} />
          </mesh>

          <group position={[pad3.x, 0, pad3.z]}>
            {/* Outer Asphalt Blast Apron */}
            <mesh position={[0, -0.32, 0]} receiveShadow>
              <cylinderGeometry args={[58, 62, 0.3, 32]} />
              <meshStandardMaterial color="#1d2128" roughness={0.92} metalness={0.08} />
            </mesh>
            {/* Primary Concrete LZ-1 Landing Pad */}
            <mesh position={[0, -0.14, 0]} receiveShadow>
              <cylinderGeometry args={[38, 39, 0.32, 48]} />
              <meshStandardMaterial
                map={lz1Tex.map}
                roughnessMap={lz1Tex.roughnessMap}
                bumpMap={lz1Tex.bumpMap}
                bumpScale={0.05}
                roughness={0.9}
                metalness={0.08}
              />
            </mesh>
            {/* Access Road */}
            <mesh position={[0, -0.26, 95]} receiveShadow>
              <boxGeometry args={[14, 0.14, 90]} />
              <meshStandardMaterial color="#1c2026" roughness={0.92} />
            </mesh>
            {/* 4 Lightning Protection Towers & Perimeter Floodlights */}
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
        </>
      )}

      {/* ===================== OPTIONAL ENGINEERING OVERLAY (GRID, RINGS, MONTE-CARLO) ===================== */}
      {showEngineering && (
        <Grid
          position={[0, 0.04, 0]}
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
            <Line points={makeRing(2)} color="#10b981" lineWidth={1.5} />
            <Line points={makeRing(5)} color="#3b82f6" lineWidth={2.0} />
            <Line points={makeRing(15)} color="#6b7280" lineWidth={1.0} />
            <Text position={[0, 0.28, -32]} rotation={[-Math.PI / 2, 0, 0]} fontSize={4} color="#9ca3af">
              N
            </Text>
            <Text position={[38, 0.28, 0]} rotation={[-Math.PI / 2, 0, 0]} fontSize={4} color="#9ca3af">
              E
            </Text>
          </>
        )}

        {/* Divert / Retarget 3D Precision Beacon when targetPad is offset from origin */}
        {(Math.abs(targetPad[0]) > 0.5 || Math.abs(targetPad[1]) > 0.5) && (
          <group>
            <Line points={makeRing(3.5)} color="#10b981" lineWidth={2.2} />
            <Line points={makeRing(7.0)} color="#3b82f6" lineWidth={1.6} dashed dashSize={1.5} gapSize={1.0} />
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

        {/* Monte-Carlo 1-sigma & 3-sigma Dispersion Ellipses + Touchdown Scatter Pins */}
        {showMcBundle && mcData && (
          <group>
            <Line
              points={makeEllipse(
                mcData.summary.mean_landing_xy_m[0],
                mcData.summary.mean_landing_xy_m[1],
                mcData.summary.ellipse_1sigma_a_m,
                mcData.summary.ellipse_1sigma_b_m,
                mcData.summary.ellipse_angle_deg
              )}
              color="#3b82f6"
              lineWidth={2.0}
            />
            <Line
              points={makeEllipse(
                mcData.summary.mean_landing_xy_m[0],
                mcData.summary.mean_landing_xy_m[1],
                3 * mcData.summary.ellipse_1sigma_a_m,
                3 * mcData.summary.ellipse_1sigma_b_m,
                mcData.summary.ellipse_angle_deg
              )}
              color="#e5e7eb"
              lineWidth={1.4}
              dashed
              dashSize={1.2}
              gapSize={0.8}
            />
            {mcData.runs.map((r) => (
              <mesh
                key={r.run_id}
                position={[r.outcome.landing_xy_m[0], 0.34, -r.outcome.landing_xy_m[1]]}
              >
                <sphereGeometry args={[0.36, 8, 8]} />
                <meshBasicMaterial color={r.outcome.success ? '#10b981' : '#ef4444'} />
              </mesh>
            ))}
          </group>
        )}
      </group>
    </>
  );
});
