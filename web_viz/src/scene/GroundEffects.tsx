import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { LandingSite, QualityPreset, TelemetryFrame, Vec3Tuple, VehicleMeta } from '../types';
import { enuToThreeInto } from '../coords';
import { getSmokeSpriteTexture } from './pbrTextures';

interface GroundEffectsProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  vehicle: VehicleMeta;
  quality: QualityPreset;
  isPlaying: boolean;
  site?: LandingSite;
  targetPad?: Vec3Tuple;
}

interface PuffParticle {
  alive: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  baseScale: number;
  growRate: number;
  kind: 'dust' | 'lox';
}

interface SparkParticle {
  alive: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
}

const MAX_PARTICLES = 150;
const MAX_SPARKS = 64;
const SPARK_GLOW_COLOR = new THREE.Color(3.2, 1.7, 0.45);

const SMOKE_VERT = /* glsl */ `
  attribute float aAlpha;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vUv = uv;
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SMOKE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    float alpha = tex.a * vAlpha;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(vColor * tex.rgb, alpha);
  }
`;

const IMPINGE_SHEET_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const IMPINGE_SHEET_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  uniform float uTeaTeb;
  varying vec2 vUv;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    vec2 d = (vUv - 0.5) * 2.0;
    float r = length(d);
    if (r >= 0.999) discard;
    float ang = atan(d.y, d.x);
    float streaks = noise(vec2(ang * 5.0, r * 6.0 - uTime * 16.0));
    float radial = pow(max(1.0 - r, 0.0001), 1.8) * (0.62 + 0.55 * streaks);
    vec3 coreCol = mix(vec3(2.5, 1.5, 0.45), vec3(0.35, 2.6, 0.8), uTeaTeb * 0.75);
    vec3 outerCol = vec3(1.6, 0.45, 0.08);
    vec3 col = clamp(mix(coreCol, outerCol, smoothstep(0.15, 0.85, r)), vec3(0.0), vec3(5.5));
    float alpha = clamp(radial * uIntensity, 0.0, 0.92);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

export const GroundEffects: React.FC<GroundEffectsProps> = ({
  frameRef,
  vehicle,
  quality,
  isPlaying,
  site = 'asds',
  targetPad = [0, 0, 0],
}) => {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const sparkMeshRef = useRef<THREE.InstancedMesh>(null);
  const sheetRef = useRef<THREE.Mesh>(null);
  const { camera } = useThree();
  const smokeTex = useMemo(() => getSmokeSpriteTexture(), []);

  const alphaArray = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const smokeGeom = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(alphaArray, 1));
    return g;
  }, [alphaArray]);

  const smokeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: SMOKE_VERT,
        fragmentShader: SMOKE_FRAG,
        uniforms: { uMap: { value: smokeTex } },
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      }),
    [smokeTex]
  );

  const sheetMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: IMPINGE_SHEET_VERT,
        fragmentShader: IMPINGE_SHEET_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0 },
          uTeaTeb: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    []
  );

  useEffect(() => {
    return () => {
      smokeGeom.dispose();
      smokeMat.dispose();
      sheetMat.dispose();
    };
  }, [smokeGeom, smokeMat, sheetMat]);

  const particles = useMemo<PuffParticle[]>(
    () =>
      Array.from({ length: MAX_PARTICLES }, () => ({
        alive: false,
        age: 0,
        maxAge: 1,
        pos: new THREE.Vector3(0, -100, 0),
        vel: new THREE.Vector3(),
        baseScale: 1,
        growRate: 2,
        kind: 'dust' as const,
      })),
    []
  );

  const sparks = useMemo<SparkParticle[]>(
    () =>
      Array.from({ length: MAX_SPARKS }, () => ({
        alive: false,
        age: 0,
        maxAge: 0.6,
        pos: new THREE.Vector3(0, -100, 0),
        vel: new THREE.Vector3(),
      })),
    []
  );

  const cursorRef = useRef(0);
  const sparkCursorRef = useRef(0);
  const spawnAccRef = useRef(0);
  const sparkAccRef = useRef(0);
  const loxAccRef = useRef(0);
  const groundCryoAccRef = useRef(0);
  const lastSimTimeRef = useRef<number | null>(null);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmpColor = useMemo(() => new THREE.Color(), []);
  const warmColor = useMemo(() => new THREE.Color('#ffaa5e'), []);
  const coolSmoke = useMemo(() => new THREE.Color('#d2dae4'), []);
  const loxMist = useMemo(() => new THREE.Color('#e6f2fc'), []);
  const _nozzle = useMemo(() => new THREE.Vector3(), []);
  const _bodyPos = useMemo(() => new THREE.Vector3(), []);
  const _wind = useMemo(() => new THREE.Vector3(), []);

  const activeCount = quality === 'performance' ? 65 : quality === 'balanced' ? 110 : MAX_PARTICLES;

  useFrame(({ clock }, rawDelta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const frame = frameRef.current;

    // Detect timeline scrub jump / flight reset -> cleanly clear stale particles!
    if (frame && lastSimTimeRef.current !== null) {
      const simJump = Math.abs(frame.t - lastSimTimeRef.current);
      if (simJump > 1.2 || frame.t < lastSimTimeRef.current - 0.05) {
        for (let i = 0; i < MAX_PARTICLES; i++) particles[i].alive = false;
        for (let i = 0; i < MAX_SPARKS; i++) sparks[i].alive = false;
      }
    }
    lastSimTimeRef.current = frame ? frame.t : null;

    const dt = isPlaying ? Math.min(rawDelta, 0.05) : 0;
    const tClock = clock.getElapsedTime();

    const throttle = frame ? frame.truth.throttle : 0;
    const agl = frame ? frame.truth.agl : 999;
    // Static platform/pad deck at y = 0
    const deckY = 0;
    const teaTeb = frame ? (frame.truth.tea_teb ?? 0) : 0;

    if (frame) {
      enuToThreeInto(frame.truth.nozzle_pos, _nozzle);
      enuToThreeInto(frame.truth.pos, _bodyPos);
      enuToThreeInto(frame.truth.wind, _wind);
    } else {
      _wind.set(3, 0, 0);
    }

    // 0. Dynamic Radial Deck Impingement Flame Sheet (sits right on the moving deck under the nozzle!)
    if (sheetRef.current) {
      const sheetActive = frame !== null && throttle > 0.03 && agl < 36;
      sheetRef.current.visible = sheetActive;
      if (sheetActive) {
        const prox = THREE.MathUtils.clamp(1 - agl / 36, 0, 1);
        const radius = 8 + prox * 22 * (0.65 + 0.5 * throttle);
        sheetRef.current.position.set(_nozzle.x, deckY + 0.14, _nozzle.z);
        sheetRef.current.scale.set(radius, radius, 1);
        sheetMat.uniforms.uTime.value = tClock;
        sheetMat.uniforms.uIntensity.value = prox * prox * (0.45 + 0.75 * throttle);
        sheetMat.uniforms.uTeaTeb.value = teaTeb;
      }
    }

    // 1. Spawn ground impingement toroidal dust/steam cloud
    if (frame && dt > 0 && throttle > 0.03 && agl < 85) {
      const proximity = THREE.MathUtils.clamp(1 - agl / 85, 0.08, 1);
      const rate = (24 + 54 * proximity * throttle) * (activeCount / MAX_PARTICLES);
      spawnAccRef.current += dt * rate;

      while (spawnAccRef.current >= 1) {
        spawnAccRef.current -= 1;
        const p = particles[cursorRef.current % activeCount];
        cursorRef.current++;

        const ang = Math.random() * Math.PI * 2;
        const radialSpeed = (14 + 38 * proximity * throttle) * (0.7 + Math.random() * 0.65);
        const startR = 1.2 + Math.random() * 4.5 * (1.2 - proximity * 0.5);

        p.alive = true;
        p.age = 0;
        p.maxAge = 1.2 + Math.random() * 1.45;
        p.kind = 'dust';
        p.pos.set(
          _nozzle.x + Math.cos(ang) * startR,
          deckY + 0.6 + Math.random() * 1.6,
          _nozzle.z + Math.sin(ang) * startR
        );
        p.vel.set(
          Math.cos(ang) * radialSpeed + _wind.x * 0.45,
          1.4 + Math.random() * 4.2 * proximity,
          Math.sin(ang) * radialSpeed + _wind.z * 0.45
        );
        p.baseScale = 2.8 + Math.random() * 3.2;
        p.growRate = 7.5 + Math.random() * 6.0;
      }

      // 1b. Incandescent thermal impingement sparks/embers below 42 m AGL
      if (agl < 42 && quality !== 'performance') {
        sparkAccRef.current += dt * (28 * proximity * throttle);
        while (sparkAccRef.current >= 1) {
          sparkAccRef.current -= 1;
          const sp = sparks[sparkCursorRef.current % MAX_SPARKS];
          sparkCursorRef.current++;
          const ang = Math.random() * Math.PI * 2;
          const spd = 22 + Math.random() * 34;
          sp.alive = true;
          sp.age = 0;
          sp.maxAge = 0.35 + Math.random() * 0.45;
          sp.pos.set(_nozzle.x + Math.cos(ang) * 1.5, deckY + 0.35, _nozzle.z + Math.sin(ang) * 1.5);
          sp.vel.set(Math.cos(ang) * spd + _wind.x * 0.4, 3.5 + Math.random() * 9.0, Math.sin(ang) * spd + _wind.z * 0.4);
        }
      }
    }

    // 2. Subtle cryogenic LOX boil-off wisps from upper tank vent
    if (frame && dt > 0 && agl < 420) {
      loxAccRef.current += dt * 7.5;
      while (loxAccRef.current >= 1) {
        loxAccRef.current -= 1;
        const p = particles[cursorRef.current % activeCount];
        cursorRef.current++;
        p.alive = true;
        p.age = 0;
        p.maxAge = 1.4 + Math.random() * 1.0;
        p.kind = 'lox';
        const r = vehicle.diameter_m * 0.55;
        p.pos.set(
          _bodyPos.x + (Math.random() - 0.5) * r,
          _bodyPos.y + vehicle.height_m * 0.16,
          _bodyPos.z + (Math.random() - 0.5) * r
        );
        p.vel.set(
          _wind.x * 0.75 + (Math.random() - 0.5) * 2.5,
          -1.8 + Math.random() * 1.5,
          _wind.z * 0.75 + (Math.random() - 0.5) * 2.5
        );
        p.baseScale = 1.1 + Math.random() * 1.1;
        p.growRate = 2.6;
      }
    }

    // 2b. Continuous Cape Canaveral LZ-1 Ground LOX Cryo-Sphere Boil-Off Vent Plumes (reuses existing pool!)
    if (site === 'lz1' && dt > 0 && agl < 1600) {
      groundCryoAccRef.current += dt * 4.5;
      while (groundCryoAccRef.current >= 1) {
        groundCryoAccRef.current -= 1;
        const p = particles[cursorRef.current % activeCount];
        cursorRef.current++;
        const padX = targetPad[0];
        const padZ = -targetPad[1];
        const useSecond = Math.random() > 0.55;
        p.alive = true;
        p.age = 0;
        p.maxAge = 2.4 + Math.random() * 1.4;
        p.kind = 'lox';
        p.pos.set(
          padX + (useSecond ? -61 : -78) + (Math.random() - 0.5) * 1.5,
          useSecond ? 10.8 : 14.8,
          padZ + (useSecond ? -41 : -45) + (Math.random() - 0.5) * 1.5
        );
        p.vel.set(
          _wind.x * 0.65 + (Math.random() - 0.5) * 1.4,
          1.6 + Math.random() * 1.2,
          _wind.z * 0.65 + (Math.random() - 0.5) * 1.4
        );
        p.baseScale = 2.2 + Math.random() * 1.6;
        p.growRate = 4.2;
      }
    }

    // 3. Integrate & update GPU instances with TRUE per-instance alpha (ZERO black smoke artifact!)
    const alphaAttr = smokeGeom.getAttribute('aAlpha') as THREE.InstancedBufferAttribute;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = particles[i];
      if (!p.alive || i >= activeCount) {
        alphaArray[i] = 0;
        dummy.position.set(0, -500, 0);
        dummy.scale.set(0.001, 0.001, 0.001);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.alive = false;
        alphaArray[i] = 0;
        dummy.position.set(0, -500, 0);
        dummy.scale.set(0.001, 0.001, 0.001);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      const life = p.age / p.maxAge;
      const fade = Math.sin(life * Math.PI);
      if (p.kind === 'dust') {
        if (dt > 0) {
          const drag = Math.exp(-dt * 1.7);
          p.vel.x = p.vel.x * drag + _wind.x * (1 - drag) * 0.85;
          p.vel.z = p.vel.z * drag + _wind.z * (1 - drag) * 0.85;
          p.vel.y = p.vel.y * Math.exp(-dt * 0.9) + dt * 1.25;
          p.pos.addScaledVector(p.vel, dt);
          if (p.pos.y < deckY + 0.8) p.pos.y = deckY + 0.8;
        }
        const distFromPlume = frame ? Math.hypot(p.pos.x - _nozzle.x, p.pos.z - _nozzle.z) : 99;
        const glow = THREE.MathUtils.clamp((1 - distFromPlume / 26) * throttle, 0, 1);
        tmpColor.copy(coolSmoke).lerp(warmColor, glow * 0.82);
        alphaArray[i] = 0.44 * fade;
      } else {
        if (dt > 0) p.pos.addScaledVector(p.vel, dt);
        tmpColor.copy(loxMist);
        alphaArray[i] = 0.22 * fade;
      }

      const sz = p.baseScale + p.growRate * life * (1 - 0.18 * life);
      dummy.position.copy(p.pos);
      dummy.quaternion.copy(camera.quaternion);
      dummy.scale.set(sz, sz, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    alphaAttr.needsUpdate = true;

    // 4. Update sparks/embers
    const sMesh = sparkMeshRef.current;
    if (sMesh) {
      for (let i = 0; i < MAX_SPARKS; i++) {
        const sp = sparks[i];
        if (!sp.alive) {
          dummy.position.set(0, -500, 0);
          dummy.scale.set(0.001, 0.001, 0.001);
          dummy.updateMatrix();
          sMesh.setMatrixAt(i, dummy.matrix);
          continue;
        }
        sp.age += dt;
        if (sp.age >= sp.maxAge) {
          sp.alive = false;
          dummy.position.set(0, -500, 0);
          dummy.scale.set(0.001, 0.001, 0.001);
          dummy.updateMatrix();
          sMesh.setMatrixAt(i, dummy.matrix);
          continue;
        }
        if (dt > 0) {
          sp.vel.y -= 12.0 * dt;
          sp.pos.addScaledVector(sp.vel, dt);
          if (sp.pos.y < deckY + 0.1) {
            sp.pos.y = deckY + 0.1;
            sp.vel.y *= -0.35;
          }
        }
        const sz = (1 - sp.age / sp.maxAge) * 0.45;
        dummy.position.copy(sp.pos);
        dummy.quaternion.copy(camera.quaternion);
        dummy.scale.set(sz, sz, sz);
        dummy.updateMatrix();
        sMesh.setMatrixAt(i, dummy.matrix);
      }
      sMesh.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group>
      {/* Radial Exhaust Impingement Flame Sheet on Deck */}
      <mesh ref={sheetRef} rotation={[-Math.PI / 2, 0, 0]} visible={false} material={sheetMat}>
        <planeGeometry args={[1, 1]} />
      </mesh>

      {/* Per-instance Alpha Smoke/Dust/LOX Cloud */}
      <instancedMesh
        ref={meshRef}
        args={[smokeGeom, smokeMat, MAX_PARTICLES]}
        frustumCulled={false}
      />

      {/* Glowing Thermal Impingement Sparks */}
      <instancedMesh ref={sparkMeshRef} args={[undefined, undefined, MAX_SPARKS]} frustumCulled={false}>
        <planeGeometry args={[0.5, 0.5]} />
        <meshBasicMaterial
          color={SPARK_GLOW_COLOR}
          transparent
          opacity={0.9}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </instancedMesh>
    </group>
  );
};
