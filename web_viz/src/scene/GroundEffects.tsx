import React, { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { QualityPreset, TelemetryFrame, VehicleMeta } from '../types';
import { enuToThree } from '../coords';
import { getSmokeSpriteTexture } from './pbrTextures';

interface GroundEffectsProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  vehicle: VehicleMeta;
  quality: QualityPreset;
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

const MAX_PARTICLES = 150;

export const GroundEffects: React.FC<GroundEffectsProps> = ({ frameRef, vehicle, quality }) => {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { camera } = useThree();
  const smokeTex = useMemo(() => getSmokeSpriteTexture(), []);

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

  const cursorRef = useRef(0);
  const spawnAccRef = useRef(0);
  const loxAccRef = useRef(0);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmpColor = useMemo(() => new THREE.Color(), []);
  const warmColor = useMemo(() => new THREE.Color('#ffaa62'), []);
  const coolSmoke = useMemo(() => new THREE.Color('#c8d0da'), []);
  const loxMist = useMemo(() => new THREE.Color('#e2eef8'), []);

  const activeCount = quality === 'performance' ? 65 : quality === 'balanced' ? 110 : MAX_PARTICLES;

  useFrame((_, rawDelta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dt = Math.min(rawDelta, 0.05);

    const frame = frameRef.current;
    const nozzle = frame ? enuToThree(frame.truth.nozzle_pos) : null;
    const bodyPos = frame ? enuToThree(frame.truth.pos) : null;
    const wind = frame ? enuToThree(frame.truth.wind) : new THREE.Vector3(3, 0, 0);
    const throttle = frame ? frame.truth.throttle : 0;
    const agl = frame ? frame.truth.agl : 999;

    // 1. Spawn ground impingement toroidal dust/steam cloud when engine blasts deck/ground
    if (nozzle && throttle > 0.03 && agl < 82) {
      const proximity = THREE.MathUtils.clamp(1 - agl / 82, 0.08, 1);
      const rate = (22 + 52 * proximity * throttle) * (activeCount / MAX_PARTICLES);
      spawnAccRef.current += dt * rate;

      while (spawnAccRef.current >= 1) {
        spawnAccRef.current -= 1;
        const p = particles[cursorRef.current % activeCount];
        cursorRef.current++;

        const ang = Math.random() * Math.PI * 2;
        const radialSpeed = (14 + 36 * proximity * throttle) * (0.7 + Math.random() * 0.65);
        const startR = 1.2 + Math.random() * 4.5 * (1.2 - proximity * 0.5);

        p.alive = true;
        p.age = 0;
        p.maxAge = 1.2 + Math.random() * 1.45;
        p.kind = 'dust';
        p.pos.set(
          nozzle.x + Math.cos(ang) * startR,
          0.6 + Math.random() * 1.6,
          nozzle.z + Math.sin(ang) * startR
        );
        p.vel.set(
          Math.cos(ang) * radialSpeed + wind.x * 0.45,
          1.4 + Math.random() * 4.2 * proximity,
          Math.sin(ang) * radialSpeed + wind.z * 0.45
        );
        p.baseScale = 2.8 + Math.random() * 3.2;
        p.growRate = 7.5 + Math.random() * 6.0;
      }
    }

    // 2. Subtle cryogenic LOX boil-off wisps from upper tank vent
    if (bodyPos && agl < 400) {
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
          bodyPos.x + (Math.random() - 0.5) * r,
          bodyPos.y + vehicle.height_m * 0.16,
          bodyPos.z + (Math.random() - 0.5) * r
        );
        p.vel.set(
          wind.x * 0.75 + (Math.random() - 0.5) * 2.5,
          -1.8 + Math.random() * 1.5,
          wind.z * 0.75 + (Math.random() - 0.5) * 2.5
        );
        p.baseScale = 1.1 + Math.random() * 1.1;
        p.growRate = 2.6;
      }
    }

    // 3. Integrate & write GPU instance matrices + colors
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = particles[i];
      if (!p.alive || i >= activeCount) {
        dummy.position.set(0, -500, 0);
        dummy.scale.set(0.001, 0.001, 0.001);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.alive = false;
        dummy.position.set(0, -500, 0);
        dummy.scale.set(0.001, 0.001, 0.001);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      const life = p.age / p.maxAge;
      if (p.kind === 'dust') {
        // Air drag slows radial blast, wind advects cloud, buoyancy lifts ring softly
        const drag = Math.exp(-dt * 1.7);
        p.vel.x = p.vel.x * drag + wind.x * (1 - drag) * 0.85;
        p.vel.z = p.vel.z * drag + wind.z * (1 - drag) * 0.85;
        p.vel.y = p.vel.y * Math.exp(-dt * 0.9) + dt * 1.2;
        p.pos.addScaledVector(p.vel, dt);
        if (p.pos.y < 0.8) p.pos.y = 0.8;

        // Warm engine-lit glow near nozzle center fading to cool steam/dust outside
        const distFromPlume = nozzle ? Math.hypot(p.pos.x - nozzle.x, p.pos.z - nozzle.z) : 99;
        const glow = THREE.MathUtils.clamp((1 - distFromPlume / 26) * throttle, 0, 1);
        tmpColor.copy(coolSmoke).lerp(warmColor, glow * 0.82);
        // Darken softly as particle fades out
        const fade = Math.sin(life * Math.PI);
        tmpColor.multiplyScalar(0.32 + 0.58 * fade);
      } else {
        p.pos.addScaledVector(p.vel, dt);
        const fade = Math.sin(life * Math.PI);
        tmpColor.copy(loxMist).multiplyScalar(0.28 * fade);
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
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, MAX_PARTICLES]} frustumCulled={false}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial
        map={smokeTex}
        transparent
        opacity={0.44}
        depthWrite={false}
        blending={THREE.NormalBlending}
      />
    </instancedMesh>
  );
};
