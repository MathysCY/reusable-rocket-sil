import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { TelemetryFrame, VehicleMeta } from '../types';
import { enuQuatToThree, enuToThree } from '../coords';
import { getBoosterPbrTextures } from './pbrTextures';
import { ExhaustPlume } from './ExhaustPlume';

interface BoosterMeshProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  vehicle: VehicleMeta;
  showGhostEskf: boolean;
  showVectors: boolean;
}

/**
 * Real 3D Titanium Waffle Grid Fin animated directly in useFrame at 60-144 FPS
 */
const TitaniumGridFin: React.FC<{
  radius: number;
  finIdx: number;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
}> = ({ radius, finIdx, frameRef }) => {
  const pivotRef = useRef<THREE.Group>(null);
  const finLen = radius * 1.12;
  const finW = radius * 0.78;
  const finThick = radius * 0.16;

  useFrame(() => {
    const f = frameRef.current;
    if (!f || !pivotRef.current) return;
    const gy = (f.truth.gimbal_y_deg * Math.PI) / 180;
    const gz = (f.truth.gimbal_z_deg * Math.PI) / 180;
    const aoa = THREE.MathUtils.clamp((f.truth.aoa_deg * Math.PI) / 180, -0.35, 0.35);
    pivotRef.current.rotation.x = (finIdx % 2 === 0 ? gy : gz) * 1.6 + aoa * 0.35;
  });

  return (
    <group ref={pivotRef}>
      <mesh position={[radius * 0.1, 0, 0]} castShadow>
        <cylinderGeometry args={[radius * 0.13, radius * 0.15, radius * 0.34, 12]} />
        <meshStandardMaterial color="#363c46" roughness={0.38} metalness={0.82} />
      </mesh>
      <group position={[radius * 0.18 + finLen * 0.5, 0, 0]}>
        <mesh position={[0, 0, finW * 0.5]} castShadow>
          <boxGeometry args={[finLen, finThick, 0.05]} />
          <meshStandardMaterial color="#525a66" roughness={0.34} metalness={0.88} />
        </mesh>
        <mesh position={[0, 0, -finW * 0.5]} castShadow>
          <boxGeometry args={[finLen, finThick, 0.05]} />
          <meshStandardMaterial color="#525a66" roughness={0.34} metalness={0.88} />
        </mesh>
        <mesh position={[finLen * 0.5, 0, 0]} castShadow>
          <boxGeometry args={[0.05, finThick, finW]} />
          <meshStandardMaterial color="#525a66" roughness={0.34} metalness={0.88} />
        </mesh>
        <mesh position={[-finLen * 0.5, 0, 0]} castShadow>
          <boxGeometry args={[0.05, finThick, finW]} />
          <meshStandardMaterial color="#525a66" roughness={0.34} metalness={0.88} />
        </mesh>
        {[-0.3, -0.1, 0.1, 0.3].map((f, i) => (
          <mesh key={`x-${i}`} position={[f * finLen, 0, 0]}>
            <boxGeometry args={[0.032, finThick * 0.88, finW * 0.96]} />
            <meshStandardMaterial color="#464d58" roughness={0.38} metalness={0.86} />
          </mesh>
        ))}
        {[-0.28, 0, 0.28].map((f, i) => (
          <mesh key={`z-${i}`} position={[0, 0, f * finW]}>
            <boxGeometry args={[finLen * 0.96, finThick * 0.88, 0.032]} />
            <meshStandardMaterial color="#464d58" roughness={0.38} metalness={0.86} />
          </mesh>
        ))}
      </group>
    </group>
  );
};

/**
 * Articulated 2-Bar Telescopic Carbon-Fiber Landing Leg updated directly in useFrame at 60-144 FPS:
 * - Stowed (0): folded straight up flush along fuselage (+Y)
 * - Deployed (1): swings outward & DOWNWARD (~140 deg) planting footpad flush at (leg_span_radius_m, leg_touchdown_z_m)
 */
const ArticulatedLandingLeg: React.FC<{
  R: number;
  H: number;
  legSpanRadius: number;
  legTouchdownZ: number;
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
}> = ({ R, H, legSpanRadius, legTouchdownZ, frameRef }) => {
  const legGroupRef = useRef<THREE.Group>(null);
  const pistonGroupRef = useRef<THREE.Group>(null);
  const barrelMeshRef = useRef<THREE.Mesh>(null);
  const rodMeshRef = useRef<THREE.Mesh>(null);
  const footpadRef = useRef<THREE.Group>(null);

  const hingeX = R * 1.01;
  const hingeY = H * 0.085;
  const footX = Math.max(legSpanRadius, R * 2.4);
  const footY = legTouchdownZ;

  const dxDep = footX - hingeX;
  const dyDep = footY - hingeY;
  const legLen = Math.hypot(dxDep, dyDep);

  const stowedAngle = 0.035;
  const deployedAngle = Math.atan2(dxDep, dyDep);
  const attachDist = legLen * 0.68;
  const upperAnchorX = R * 1.02;
  const upperAnchorY = hingeY + legLen * 1.28;
  const padH = R * 0.14;

  useFrame(() => {
    const f = frameRef.current;
    const lp = f ? THREE.MathUtils.clamp(f.truth.legs, 0, 1) : 0;
    const ease = lp * lp * (3 - 2 * lp);
    const deployAngle = stowedAngle + ease * (deployedAngle - stowedAngle);

    if (legGroupRef.current) {
      legGroupRef.current.rotation.z = -deployAngle;
    }

    const midX = hingeX + Math.sin(deployAngle) * attachDist;
    const midY = hingeY + Math.cos(deployAngle) * attachDist;
    const dxP = midX - upperAnchorX;
    const dyP = midY - upperAnchorY;
    const pistonLen = Math.hypot(dxP, dyP);
    const pistonAngle = Math.atan2(dxP, dyP);

    if (pistonGroupRef.current) {
      pistonGroupRef.current.rotation.z = -pistonAngle;
    }

    const barrelLen = Math.min(pistonLen * 0.88, legLen * 0.62);
    const stageLen = Math.max(0.05, pistonLen - barrelLen);
    if (barrelMeshRef.current) {
      barrelMeshRef.current.scale.y = barrelLen;
      barrelMeshRef.current.position.y = barrelLen * 0.5;
    }
    if (rodMeshRef.current) {
      rodMeshRef.current.scale.y = stageLen;
      rodMeshRef.current.position.y = barrelLen + stageLen * 0.5;
    }

    if (footpadRef.current) {
      const tipX = hingeX + Math.sin(deployAngle) * legLen;
      const tipY = hingeY + Math.cos(deployAngle) * legLen;
      footpadRef.current.position.set(tipX, tipY + padH * 0.5, 0);
      footpadRef.current.rotation.z = -(1 - ease) * 1.45;
    }
  });

  return (
    <group>
      <mesh position={[hingeX, hingeY, 0]} castShadow>
        <boxGeometry args={[R * 0.18, R * 0.28, R * 0.38]} />
        <meshStandardMaterial color="#272c34" roughness={0.45} metalness={0.75} />
      </mesh>
      <mesh position={[upperAnchorX, upperAnchorY, 0]} castShadow>
        <boxGeometry args={[R * 0.14, R * 0.24, R * 0.22]} />
        <meshStandardMaterial color="#272c34" roughness={0.45} metalness={0.75} />
      </mesh>

      <group ref={legGroupRef} position={[hingeX, hingeY, 0]}>
        <mesh position={[0, legLen * 0.5, 0]} castShadow receiveShadow>
          <boxGeometry args={[R * 0.22, legLen, R * 0.44]} />
          <meshStandardMaterial color="#14171d" roughness={0.42} metalness={0.35} />
        </mesh>
        <mesh position={[-R * 0.1, legLen * 0.5, 0]}>
          <boxGeometry args={[R * 0.045, legLen * 0.94, R * 0.18]} />
          <meshStandardMaterial color="#6b7280" roughness={0.32} metalness={0.85} />
        </mesh>
      </group>

      {/* Unit-height cylinders scaled smoothly inside useFrame with zero geometry reallocation */}
      <group ref={pistonGroupRef} position={[upperAnchorX, upperAnchorY, 0]}>
        <mesh ref={barrelMeshRef} castShadow>
          <cylinderGeometry args={[R * 0.075, R * 0.085, 1, 10]} />
          <meshStandardMaterial color="#1b1f27" roughness={0.4} metalness={0.6} />
        </mesh>
        <mesh ref={rodMeshRef} castShadow>
          <cylinderGeometry args={[R * 0.046, R * 0.046, 1, 10]} />
          <meshStandardMaterial color="#cbd5e1" roughness={0.18} metalness={0.94} />
        </mesh>
      </group>

      <group ref={footpadRef}>
        <mesh castShadow>
          <cylinderGeometry args={[R * 0.24, R * 0.36, padH, 12]} />
          <meshStandardMaterial color="#4b5563" roughness={0.36} metalness={0.82} />
        </mesh>
      </group>
    </group>
  );
};

/**
 * Regenerative Inconel Engine Nozzle Bell with cooling bands & live throat glow
 */
const EngineBell: React.FC<{
  radius: number;
  height: number;
  isMain?: boolean;
  frameRef?: React.MutableRefObject<TelemetryFrame | null>;
}> = ({ radius, height, isMain = false, frameRef }) => {
  const glowMeshRef = useRef<THREE.Mesh>(null);
  const glowMatRef = useRef<THREE.MeshBasicMaterial>(null);

  useFrame(() => {
    if (!isMain || !frameRef || !glowMeshRef.current || !glowMatRef.current) return;
    const th = frameRef.current ? frameRef.current.truth.throttle : 0;
    glowMeshRef.current.visible = th > 0.02;
    glowMatRef.current.opacity = 0.75 * th;
  });

  return (
    <group>
      <mesh position={[0, -height * 0.5, 0]} castShadow>
        <cylinderGeometry args={[radius * 0.44, radius, height, 28, 1, true]} />
        <meshStandardMaterial
          color="#2e333c"
          roughness={0.32}
          metalness={0.88}
          side={THREE.DoubleSide}
        />
      </mesh>
      {[0.25, 0.58, 0.88].map((f, i) => (
        <mesh key={i} position={[0, -height * f, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[radius * (0.44 + 0.56 * f) * 1.015, radius * 0.032, 8, 24]} />
          <meshStandardMaterial color="#525a66" roughness={0.28} metalness={0.92} />
        </mesh>
      ))}
      {isMain && (
        <mesh ref={glowMeshRef} position={[0, -height * 0.28, 0]} visible={false}>
          <cylinderGeometry args={[radius * 0.36, radius * 0.72, height * 0.45, 20, 1, true]} />
          <meshBasicMaterial
            ref={glowMatRef}
            color={new THREE.Color(2.4, 1.45, 0.55)}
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

  const pbr = useMemo(() => getBoosterPbrTextures(), []);

  // Direct Three.js refs updated every display refresh (60-144 FPS) inside useFrame
  const rootVisRef = useRef<THREE.Group>(null);
  const trueGroupRef = useRef<THREE.Group>(null);
  const cgShiftRef = useRef<THREE.Group>(null);
  const gimbalGroupRef = useRef<THREE.Group>(null);
  const strut0Ref = useRef<THREE.Mesh>(null);
  const strut1Ref = useRef<THREE.Mesh>(null);
  const rcsCone0Ref = useRef<THREE.Mesh>(null);
  const rcsCone1Ref = useRef<THREE.Mesh>(null);
  const rcsMat0Ref = useRef<THREE.MeshBasicMaterial>(null);
  const rcsMat1Ref = useRef<THREE.MeshBasicMaterial>(null);

  const estGroupRef = useRef<THREE.Group>(null);
  const estCgShiftRef = useRef<THREE.Group>(null);
  const ellipsoidRef = useRef<THREE.Mesh>(null);

  const vecGroupRef = useRef<THREE.Group>(null);
  const windArrow = useMemo(
    () => new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, H * 0.25, 0), 10, 0x3b82f6, 5, 2.4),
    [H]
  );
  const aeroArrow = useMemo(
    () => new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 10, 0xf59e0b, 4.5, 2.2),
    []
  );

  const maxBellClearance = Math.max(0.55, Math.abs(vehicle.leg_touchdown_z_m) * 0.78);
  const mainNozzleR = isOrbital ? R * 0.3 : R * 0.44;
  const mainNozzleH = Math.min(isOrbital ? R * 0.72 : R * 0.85, maxBellClearance);
  const outerNozzleH = Math.min(R * 0.52, maxBellClearance * 0.88);

  // Zero-allocation per-frame 60-144 FPS transform update
  useFrame(() => {
    const f = frameRef.current;
    if (!rootVisRef.current) return;
    rootVisRef.current.visible = f !== null;
    if (!f) return;

    const truePos = enuToThree(f.truth.pos);
    const trueQuat = enuQuatToThree(f.truth.quat);
    const cgZ = f.truth.cg_z;

    if (trueGroupRef.current) {
      trueGroupRef.current.position.copy(truePos);
      trueGroupRef.current.quaternion.copy(trueQuat);
    }
    if (cgShiftRef.current) {
      cgShiftRef.current.position.y = -cgZ;
    }

    const gimbalYRad = (f.truth.gimbal_y_deg * Math.PI) / 180;
    const gimbalZRad = (f.truth.gimbal_z_deg * Math.PI) / 180;
    if (gimbalGroupRef.current) {
      gimbalGroupRef.current.rotation.set(gimbalZRad * 1.85, 0, -gimbalYRad * 1.85);
    }
    if (strut0Ref.current) strut0Ref.current.rotation.z = 0.32 + gimbalYRad * 0.45;
    if (strut1Ref.current) strut1Ref.current.rotation.z = 0.32 + gimbalZRad * 0.45;

    // Cold-gas RCS puffs
    const rcsMag = f.truth.rcs_nm;
    const rcsOn = Math.abs(rcsMag) > 450;
    const sign = rcsMag > 0 ? 1 : -1;
    const rcsOpacity = Math.min(0.6, Math.abs(rcsMag) / 5000);
    [rcsCone0Ref.current, rcsCone1Ref.current].forEach((cone) => {
      if (!cone) return;
      cone.visible = rcsOn;
      if (rcsOn) {
        cone.position.z = sign * R * 1.1;
        cone.rotation.x = sign * (Math.PI / 2);
      }
    });
    if (rcsMat0Ref.current) rcsMat0Ref.current.opacity = rcsOpacity;
    if (rcsMat1Ref.current) rcsMat1Ref.current.opacity = rcsOpacity;

    // Ghost ESKF estimate & 3-sigma covariance ellipsoid
    if (showGhostEskf && estGroupRef.current) {
      estGroupRef.current.position.copy(enuToThree(f.fsw.pos));
      estGroupRef.current.quaternion.copy(enuQuatToThree(f.fsw.quat));
      if (estCgShiftRef.current) estCgShiftRef.current.position.y = -cgZ;
      if (ellipsoidRef.current) {
        ellipsoidRef.current.scale.set(
          Math.max(0.4, 3 * f.fsw.pos_std[0]),
          Math.max(0.4, 3 * f.fsw.pos_std[2]),
          Math.max(0.4, 3 * f.fsw.pos_std[1])
        );
      }
    }

    // 3D Wind & Aero force vectors
    if (showVectors && vecGroupRef.current) {
      vecGroupRef.current.position.copy(truePos);
      const wv = enuToThree(f.truth.wind);
      const wLen = wv.length();
      windArrow.visible = wLen > 0.2;
      if (windArrow.visible) {
        windArrow.setDirection(wv.normalize());
        windArrow.setLength(Math.min(48, wLen * 2.4), 5, 2.4);
      }
      const av = enuToThree(f.truth.f_aero);
      const aLen = av.length();
      aeroArrow.visible = aLen > 500;
      if (aeroArrow.visible) {
        aeroArrow.setDirection(av.normalize());
        aeroArrow.setLength(Math.min(48, (aLen / (vehicle.dry_mass_kg * 9.81)) * 55), 4.5, 2.2);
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
              map={pbr.map}
              roughnessMap={pbr.roughnessMap}
              bumpMap={pbr.bumpMap}
              bumpScale={0.03}
              roughness={0.85}
              metalness={0.18}
            />
          </mesh>

          {/* Cable Raceway & COPV Fuel Feed Conduit */}
          <mesh position={[R * 0.99, H * 0.45, 0]} castShadow>
            <boxGeometry args={[R * 0.08, H * 0.82, R * 0.14]} />
            <meshStandardMaterial color="#cfd5de" roughness={0.48} metalness={0.25} />
          </mesh>

          {/* Upper Carbon-Composite Interstage */}
          <mesh position={[0, H * 0.94, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[R * 0.992, R * 1.006, H * 0.12, 36]} />
            <meshStandardMaterial color="#12151a" roughness={0.52} metalness={0.34} />
          </mesh>
          <mesh position={[0, H * 0.998, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[R * 0.985, R * 0.035, 8, 36]} />
            <meshStandardMaterial color="#64748b" roughness={0.3} metalness={0.85} />
          </mesh>

          {/* Octaweb Thermal Shield & Baseplate Skirt */}
          <mesh position={[0, H * 0.018, 0]} castShadow>
            <cylinderGeometry args={[R * 1.025, R * 0.96, H * 0.036, 32]} />
            <meshStandardMaterial color="#181b22" roughness={0.62} metalness={0.55} />
          </mesh>
          <mesh position={[0, 0.02, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <circleGeometry args={[R * 0.95, 32]} />
            <meshStandardMaterial color="#0e1014" roughness={0.75} metalness={0.45} side={THREE.DoubleSide} />
          </mesh>

          {/* 4 Titanium Lattice Grid Fins */}
          {[0, 1, 2, 3].map((idx) => {
            const ang = (idx * Math.PI) / 2 + Math.PI / 4;
            return (
              <group key={idx} rotation={[0, ang, 0]} position={[0, H * 0.875, 0]}>
                <group position={[R * 0.98, 0, 0]}>
                  <TitaniumGridFin radius={R} finIdx={idx} frameRef={frameRef} />
                </group>
              </group>
            );
          })}

          {/* Cold-Gas Nitrogen RCS Thruster Pods & Directional Plumes */}
          <group position={[0, H * 0.93, 0]}>
            {[0, Math.PI].map((ang, i) => (
              <group key={i} rotation={[0, ang, 0]}>
                <mesh position={[R * 1.02, 0, 0]}>
                  <boxGeometry args={[R * 0.14, R * 0.24, R * 0.26]} />
                  <meshStandardMaterial color="#2c323c" roughness={0.4} metalness={0.75} />
                </mesh>
                <mesh ref={i === 0 ? rcsCone0Ref : rcsCone1Ref} position={[R * 1.06, 0, R * 1.1]} visible={false}>
                  <coneGeometry args={[R * 0.32, R * 2.1, 14, 1, true]} />
                  <meshBasicMaterial
                    ref={i === 0 ? rcsMat0Ref : rcsMat1Ref}
                    color={new THREE.Color(1.4, 1.7, 2.2)}
                    transparent
                    opacity={0}
                    blending={THREE.AdditiveBlending}
                    depthWrite={false}
                    side={THREE.DoubleSide}
                    toneMapped={false}
                  />
                </mesh>
              </group>
            ))}
          </group>

          {/* 4 Articulated 2-Bar Telescopic Landing Legs */}
          {[0, 1, 2, 3].map((idx) => (
            <group key={idx} rotation={[0, (idx * Math.PI) / 2, 0]}>
              <ArticulatedLandingLeg
                R={R}
                H={H}
                legSpanRadius={vehicle.leg_span_radius_m}
                legTouchdownZ={vehicle.leg_touchdown_z_m}
                frameRef={frameRef}
              />
            </group>
          ))}

          {/* Orbital Booster: 8 Peripheral Octaweb Engine Bells */}
          {isOrbital &&
            Array.from({ length: 8 }).map((_, idx) => {
              const ang = (idx * Math.PI) / 4;
              const ringR = R * 0.64;
              return (
                <group key={idx} position={[Math.cos(ang) * ringR, 0.05, Math.sin(ang) * ringR]}>
                  <EngineBell radius={R * 0.22} height={outerNozzleH} />
                </group>
              );
            })}

          {/* Central Articulating TVC Engine Bell + Twin Hydraulic Actuators + GLSL Mach Plume */}
          <group position={[0, 0.04, 0]}>
            {[0, Math.PI / 2].map((ang, i) => (
              <group key={i} rotation={[0, ang, 0]}>
                <mesh
                  ref={i === 0 ? strut0Ref : strut1Ref}
                  position={[mainNozzleR * 0.92, -mainNozzleH * 0.22, 0]}
                  rotation={[0, 0, 0.32]}
                >
                  <cylinderGeometry args={[0.045, 0.045, mainNozzleH * 0.62, 8]} />
                  <meshStandardMaterial color="#cbd5e1" roughness={0.2} metalness={0.94} />
                </mesh>
              </group>
            ))}

            <group ref={gimbalGroupRef}>
              <EngineBell radius={mainNozzleR} height={mainNozzleH} isMain frameRef={frameRef} />
              <ExhaustPlume frameRef={frameRef} nozzleRadius={mainNozzleR} boosterHeight={H} />
            </group>
          </group>
        </group>
      </group>

      {/* ===================== ENGINEERING OVERLAY: GHOST ESKF & 3-SIGMA ELLIPSOID ===================== */}
      {showGhostEskf && (
        <group ref={estGroupRef}>
          <group ref={estCgShiftRef}>
            <mesh position={[0, H * 0.5, 0]}>
              <cylinderGeometry args={[R * 1.07, R * 1.07, H, 16]} />
              <meshBasicMaterial
                color="#3b82f6"
                wireframe
                transparent
                opacity={0.34}
                depthWrite={false}
              />
            </mesh>
          </group>
          <mesh ref={ellipsoidRef}>
            <sphereGeometry args={[1, 18, 14]} />
            <meshBasicMaterial color="#3b82f6" transparent opacity={0.14} wireframe />
          </mesh>
        </group>
      )}

      {/* ===================== ENGINEERING OVERLAY: 3D FORCE / WIND VECTORS ===================== */}
      {showVectors && (
        <group ref={vecGroupRef}>
          <primitive object={windArrow} />
          <primitive object={aeroArrow} />
        </group>
      )}
    </group>
  );
};
