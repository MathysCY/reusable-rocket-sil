import React, { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Line, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  CameraMode,
  LandingSite,
  MonteCarloData,
  QualityPreset,
  SkyPreset,
  TelemetryFrame,
  Vec3Tuple,
  VehicleMeta,
} from '../types';
import { enuQuatToThreeInto, enuToThree, enuToThreeInto } from '../coords';
import { sampleFramesAtTime } from '../utils/frameInterpolation';
import { RocketAudioEngine } from '../utils/audioEngine';
import { BoosterMesh } from './BoosterMesh';
import { GroundEffects } from './GroundEffects';
import { EnvironmentWorld } from './EnvironmentWorld';
import { PostEffects } from './PostEffects';

export interface PlaybackEngineState {
  isReplay: boolean;
  isPlaying: boolean;
  speed: number;
  replayFrames: TelemetryFrame[];
  replayTime: number;
  liveQueue: TelemetryFrame[];
  liveRenderTime: number;
  liveClockStarted: boolean;
  liveEnded: boolean;
}

export interface RocketSceneProps {
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  playbackRef: React.MutableRefObject<PlaybackEngineState>;
  audioRef: React.MutableRefObject<RocketAudioEngine | null>;
  onReplayUiSync: (index: number, finished: boolean) => void;
  onLiveUiSync?: (index: number, renderTime: number) => void;
  compareTrail?: Vec3Tuple[];
  vehicle: VehicleMeta;
  targetPad: Vec3Tuple;
  isHopMission: boolean;
  seaState: number;
  cameraMode: CameraMode;
  site: LandingSite;
  sky: SkyPreset;
  quality: QualityPreset;
  fov: number;
  cameraShakeScale: number;
  bloomScale?: number;
  vignetteEnabled?: boolean;
  showIipReticle?: boolean;
  padZoom?: number;
  onPadZoomChange?: (zoom: number) => void;
  showGroundParticles: boolean;
  shadowsEnabled: boolean;
  jitterBufferMs: number;
  hudRefreshHz: number;
  fpsMonitorEnabled: boolean;
  onFpsSample?: (fps: number, frameMs: number) => void;
  onGpuInfo?: (renderer: string) => void;
  showEngineering: boolean;
  showGhostEskf: boolean;
  showVectors: boolean;
  showMcBundle: boolean;
  mcData: MonteCarloData | null;
  selectedMcRunId: number | null;
  isPlaying: boolean;
  pipEnabled?: boolean;
  pipCameraMode?: Exclude<CameraMode, 'director' | 'free'>;
  pipBottomOffsetPx?: number;
  canDivert?: boolean;
  onDivertPad?: (xEnu: number, yEnu: number) => void;
  onCanvasReady?: (canvas: HTMLCanvasElement, renderNow: () => void) => void;
}

const SceneAnimator: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  playbackRef: React.MutableRefObject<PlaybackEngineState>;
  audioRef: React.MutableRefObject<RocketAudioEngine | null>;
  onReplayUiSync: (index: number, finished: boolean) => void;
  onLiveUiSync?: (index: number, renderTime: number) => void;
  jitterBufferMs: number;
  hudRefreshHz: number;
  fpsMonitorEnabled: boolean;
  onFpsSample?: (fps: number, frameMs: number) => void;
}> = ({
  frameRef,
  playbackRef,
  audioRef,
  onReplayUiSync,
  onLiveUiSync,
  jitterBufferMs,
  hudRefreshHz,
  fpsMonitorEnabled,
  onFpsSample,
}) => {
  const { camera } = useThree();
  const lastUiSyncMs = useRef(0);
  const fpsFramesRef = useRef(0);
  const fpsWindowStartRef = useRef(performance.now());
  const _nozzleTmp = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const pb = playbackRef.current;

    if (fpsMonitorEnabled && onFpsSample) {
      fpsFramesRef.current++;
      const now = performance.now();
      const elapsed = now - fpsWindowStartRef.current;
      if (elapsed >= 500) {
        const fps = (fpsFramesRef.current * 1000) / elapsed;
        const frameMs = elapsed / Math.max(1, fpsFramesRef.current);
        onFpsSample(fps, frameMs);
        fpsFramesRef.current = 0;
        fpsWindowStartRef.current = now;
      }
    }

    if (pb.isReplay) {
      const frames = pb.replayFrames;
      if (frames.length > 0 && pb.isPlaying) {
        pb.replayTime += dt * pb.speed;
        const sampled = sampleFramesAtTime(frames, pb.replayTime);
        frameRef.current = sampled.frame;

        if (sampled.finished) {
          pb.isPlaying = false;
          pb.replayTime = frames[frames.length - 1].t;
          onReplayUiSync(sampled.index, true);
        } else {
          const uiIntervalMs = Math.max(45, 1000 / Math.max(4, hudRefreshHz));
          const now = performance.now();
          if (now - lastUiSyncMs.current >= uiIntervalMs) {
            lastUiSyncMs.current = now;
            onReplayUiSync(sampled.index, false);
          }
        }
      }
    } else {
      const q = pb.liveQueue;
      if (q.length > 0) {
        const latestT = q[q.length - 1].t;
        const firstT = q[0].t;
        const targetBuffer = (jitterBufferMs / 1000) * Math.max(0.5, pb.speed);

        if (!pb.liveClockStarted) {
          frameRef.current = q[0];
          if (latestT - firstT >= Math.min(0.08, targetBuffer) || pb.liveEnded) {
            pb.liveRenderTime = firstT;
            pb.liveClockStarted = true;
          }
          if (onLiveUiSync) {
            const uiIntervalMs = Math.max(45, 1000 / Math.max(4, hudRefreshHz));
            const now = performance.now();
            if (now - lastUiSyncMs.current >= uiIntervalMs) {
              lastUiSyncMs.current = now;
              onLiveUiSync(0, q[0].t);
            }
          }
        } else {
          if (pb.isPlaying || (pb.liveEnded && pb.liveRenderTime < latestT)) {
            const bufferAhead = latestT - pb.liveRenderTime;
            let rateScale = 1.0;
            if (!pb.liveEnded) {
              const err = bufferAhead - targetBuffer;
              rateScale = THREE.MathUtils.clamp(1.0 + err * 1.4, 0.88, 1.14);
              if (bufferAhead <= 0.002) rateScale = 0.0;
            }
            pb.liveRenderTime = Math.min(latestT, pb.liveRenderTime + dt * pb.speed * rateScale);
          }
          const sampled = sampleFramesAtTime(q, pb.liveRenderTime);
          frameRef.current = sampled.frame;
          if (onLiveUiSync) {
            const uiIntervalMs = Math.max(45, 1000 / Math.max(4, hudRefreshHz));
            const now = performance.now();
            if (now - lastUiSyncMs.current >= uiIntervalMs) {
              lastUiSyncMs.current = now;
              onLiveUiSync(sampled.index, pb.liveRenderTime);
            }
          }
        }
      }
    }

    // Direct 60 FPS spatialized audio update (zero React latency, real camera distance!)
    if (audioRef.current?.isEnabled()) {
      const fr = frameRef.current;
      let camDist = 120;
      if (fr) {
        enuToThreeInto(fr.truth.nozzle_pos, _nozzleTmp);
        camDist = camera.position.distanceTo(_nozzleTmp);
      }
      audioRef.current.updateFrame(fr, camDist, pb.isPlaying);
    }
  });

  return null;
};

const MAX_TRAIL_VERTS = 2400;
const MAX_PLAN_VERTS = 128;

/**
 * Dynamic 3D Trajectory Trail + Smooth Non-Flickering LCvx Planned Path + Live IIP Crosshair
 */
const DynamicTrails: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  playbackRef: React.MutableRefObject<PlaybackEngineState>;
  visible: boolean;
  showIipReticle?: boolean;
}> = ({ frameRef, playbackRef, visible, showIipReticle = true }) => {
  const trailGeom = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_VERTS * 3), 3));
    g.setDrawRange(0, 0);
    return g;
  }, []);

  const planGeom = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_PLAN_VERTS * 3), 3));
    g.setDrawRange(0, 0);
    return g;
  }, []);

  const trailMat = useMemo(() => new THREE.LineBasicMaterial({ color: '#f59e0b' }), []);
  const planMat = useMemo(
    () => new THREE.LineDashedMaterial({ color: '#3b82f6', dashSize: 8, gapSize: 5 }),
    []
  );

  const trailObj = useMemo(() => new THREE.Line(trailGeom, trailMat), [trailGeom, trailMat]);
  const planObj = useMemo(() => new THREE.Line(planGeom, planMat), [planGeom, planMat]);
  const iipGroupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    return () => {
      trailGeom.dispose();
      planGeom.dispose();
      trailMat.dispose();
      planMat.dispose();
    };
  }, [trailGeom, planGeom, trailMat, planMat]);

  const lastTrailEndRef = useRef(-1);
  const lastPlanRef = useRef<Vec3Tuple[] | undefined>(undefined);

  useFrame(() => {
    if (!visible) return;
    const pb = playbackRef.current;
    const f = frameRef.current;
    if (!f) {
      trailGeom.setDrawRange(0, 0);
      planGeom.setDrawRange(0, 0);
      if (iipGroupRef.current) iipGroupRef.current.visible = false;
      return;
    }

    const src = pb.isReplay ? pb.replayFrames : pb.liveQueue;
    const curT = f.t;

    // Binary search current render time in BOTH Replay and Live (trail never leads booster!)
    let endIdx = 0;
    if (src.length > 1) {
      let lo = 0;
      let hi = src.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (src[mid].t <= curT) lo = mid;
        else hi = mid - 1;
      }
      endIdx = lo;
    }

    if (endIdx !== lastTrailEndRef.current && src.length >= 1) {
      lastTrailEndRef.current = endIdx;
      const attr = trailGeom.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const totalPts = endIdx + 1;
      const step = Math.max(1, Math.ceil(totalPts / (MAX_TRAIL_VERTS - 2)));
      let k = 0;
      for (let i = 0; i <= endIdx && k < MAX_TRAIL_VERTS - 1; i += step) {
        const p = src[i].truth.nozzle_pos;
        arr[k * 3] = p[0];
        arr[k * 3 + 1] = p[2];
        arr[k * 3 + 2] = -p[1];
        k++;
      }
      const curNp = f.truth.nozzle_pos;
      arr[k * 3] = curNp[0];
      arr[k * 3 + 1] = curNp[2];
      arr[k * 3 + 2] = -curNp[1];
      k++;
      attr.needsUpdate = true;
      trailGeom.setDrawRange(0, k);
      trailGeom.computeBoundingSphere();
    }

    // Hold last valid plan so LCvx planned path NEVER flickers off!
    const plan = f.fsw.plan;
    if (plan && plan.length >= 2 && plan !== lastPlanRef.current) {
      lastPlanRef.current = plan;
      const attr = planGeom.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const n = Math.min(plan.length, MAX_PLAN_VERTS);
      for (let i = 0; i < n; i++) {
        arr[i * 3] = plan[i][0];
        arr[i * 3 + 1] = plan[i][2];
        arr[i * 3 + 2] = -plan[i][1];
      }
      attr.needsUpdate = true;
      planGeom.setDrawRange(0, n);
      planGeom.computeBoundingSphere();
      planObj.computeLineDistances();
    } else if (f.fsw.mode === 'LANDED' || f.fsw.mode === 'TOUCHDOWN_SHUTDOWN') {
      planGeom.setDrawRange(0, 0);
      lastPlanRef.current = undefined;
    }

    // Ballistic Instantaneous Impact Point (IIP) crosshair projected on the deck!
    if (iipGroupRef.current) {
      const agl = f.truth.agl;
      const activeFlight = showIipReticle && agl > 2.0 && f.fsw.mode !== 'LANDED';
      iipGroupRef.current.visible = activeFlight;
      if (activeFlight) {
        const vz = f.truth.vel[2];
        const g = 9.80665;
        const tFall = (vz + Math.sqrt(Math.max(0, vz * vz + 2 * g * agl))) / g;
        const tEst = Math.min(25, Math.max(0.1, tFall));
        const iipX = f.truth.nozzle_pos[0] + f.truth.vel[0] * tEst;
        const iipY = f.truth.nozzle_pos[1] + f.truth.vel[1] * tEst;
        iipGroupRef.current.position.set(iipX, 0.22, -iipY);
      }
    }
  });

  if (!visible) return null;

  return (
    <group>
      <primitive object={trailObj} frustumCulled={false} />
      <primitive object={planObj} frustumCulled={false} />
      {/* Instantaneous Impact Point (IIP) Deck Crosshair */}
      <group ref={iipGroupRef} visible={false}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1.4, 2.0, 24]} />
          <meshBasicMaterial color="#f59e0b" transparent opacity={0.85} side={THREE.DoubleSide} />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[5.2, 0.28]} />
          <meshBasicMaterial color="#f59e0b" transparent opacity={0.85} />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
          <planeGeometry args={[5.2, 0.28]} />
          <meshBasicMaterial color="#f59e0b" transparent opacity={0.85} />
        </mesh>
      </group>
    </group>
  );
};

/**
 * Merged 1-Draw-Call Monte-Carlo 100x 3D Trajectory Bundle (replaces 100 separate React Line components!)
 */
const MergedMcBundle: React.FC<{ mcData: MonteCarloData; selectedRunId: number | null }> = React.memo(
  ({ mcData, selectedRunId }) => {
    const geom = useMemo(() => {
      let segCount = 0;
      for (const r of mcData.runs) {
        if (r.path.length >= 2) segCount += r.path.length - 1;
      }
      const pos = new Float32Array(segCount * 6);
      const col = new Float32Array(segCount * 6);
      const okCol = new THREE.Color('#10b981');
      const failCol = new THREE.Color('#ef4444');
      let ptr = 0;
      for (const r of mcData.runs) {
        if (r.path.length < 2) continue;
        const c = r.outcome.success ? okCol : failCol;
        for (let i = 0; i < r.path.length - 1; i++) {
          const a = r.path[i];
          const b = r.path[i + 1];
          pos[ptr] = a[0];
          pos[ptr + 1] = a[2];
          pos[ptr + 2] = -a[1];
          pos[ptr + 3] = b[0];
          pos[ptr + 4] = b[2];
          pos[ptr + 5] = -b[1];
          col[ptr] = c.r;
          col[ptr + 1] = c.g;
          col[ptr + 2] = c.b;
          col[ptr + 3] = c.r;
          col[ptr + 4] = c.g;
          col[ptr + 5] = c.b;
          ptr += 6;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      return g;
    }, [mcData]);

    const mat = useMemo(
      () => new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.32 }),
      []
    );
    const obj = useMemo(() => new THREE.LineSegments(geom, mat), [geom, mat]);

    useEffect(() => {
      return () => {
        geom.dispose();
        mat.dispose();
      };
    }, [geom, mat]);

    const selectedPts = useMemo(() => {
      if (selectedRunId === null) return null;
      const run = mcData.runs.find((r) => r.run_id === selectedRunId);
      if (!run || run.path.length < 2) return null;
      return run.path.map((p) => {
        const v = enuToThree(p);
        return [v.x, v.y, v.z] as [number, number, number];
      });
    }, [mcData, selectedRunId]);

    return (
      <group>
        <primitive object={obj} />
        {selectedPts && <Line points={selectedPts} color="#3b82f6" lineWidth={3.0} />}
      </group>
    );
  }
);

/**
 * SpaceX Broadcast Camera Rig:
 * - Smooth exponential transitions between cameras
 * - 7 modes including Auto-Director SpaceX ('director')
 * - Telephoto auto-zoom on deck/pad camera + physical touchdown impact jolt
 */
const CameraRig: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  targetPad: Vec3Tuple;
  vehicle: VehicleMeta;
  mode: CameraMode;
  fov: number;
  cameraShakeScale: number;
  site: LandingSite;
  padZoom: number;
  onPadZoomChange?: (zoom: number) => void;
}> = ({ frameRef, targetPad, vehicle, mode, fov, cameraShakeScale, site, padZoom, onPadZoomChange }) => {
  const { camera, gl } = useThree();
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const scratchTarget = useRef(new THREE.Vector3(0, 20, 0));
  const scratchOffset = useRef(new THREE.Vector3());
  const scratchCam = useRef(new THREE.Vector3());
  const scratchLook = useRef(new THREE.Vector3());
  const _pos3 = useMemo(() => new THREE.Vector3(), []);
  const _pad3 = useMemo(() => new THREE.Vector3(), []);
  const _q3 = useMemo(() => new THREE.Quaternion(), []);

  const initializedTrack = useRef(false);
  const lastTouchdownRef = useRef(0);
  const impactJoltRef = useRef(0);
  const lastEffectiveMode = useRef<string>('track');
  const padZoomTargetRef = useRef(padZoom);
  const padZoomSmoothRef = useRef(padZoom);

  useEffect(() => {
    padZoomTargetRef.current = THREE.MathUtils.clamp(padZoom, 0.5, 5.0);
  }, [padZoom]);

  // Optical telephoto mouse-wheel & double-click reset zoom in 'pad' (Pont) camera view
  useEffect(() => {
    const dom = gl.domElement;
    const onWheel = (e: WheelEvent) => {
      if (lastEffectiveMode.current !== 'pad') return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0014);
      const next = THREE.MathUtils.clamp(padZoomTargetRef.current * factor, 0.5, 5.0);
      padZoomTargetRef.current = next;
      if (onPadZoomChange) onPadZoomChange(Number(next.toFixed(2)));
    };
    const onDblClick = () => {
      if (lastEffectiveMode.current !== 'pad') return;
      padZoomTargetRef.current = 1.0;
      if (onPadZoomChange) onPadZoomChange(1.0);
    };
    dom.addEventListener('wheel', onWheel, { passive: false });
    dom.addEventListener('dblclick', onDblClick);
    return () => {
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('dblclick', onDblClick);
    };
  }, [gl, onPadZoomChange]);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const t = clock.getElapsedTime();
    enuToThreeInto(targetPad, _pad3);
    const frame = frameRef.current;

    if (!frame) {
      if (controlsRef.current) {
        controlsRef.current.target.lerp(scratchTarget.current.set(_pad3.x, 32, _pad3.z), dt * 3);
        controlsRef.current.update();
      }
      return;
    }

    enuToThreeInto(frame.truth.pos, _pos3);
    const H = vehicle.height_m;
    const throttle = frame.truth.throttle;
    const agl = frame.truth.agl;

    // Trigger physical camera impact jolt on touchdown leg contact!
    if (frame.truth.legs_contact > 0 && lastTouchdownRef.current === 0) {
      impactJoltRef.current = Math.min(1.5, Math.max(0.35, Math.abs(frame.truth.vel[2]) / 1.8));
    }
    lastTouchdownRef.current = frame.truth.legs_contact;
    impactJoltRef.current *= Math.exp(-dt * 9.5);

    // Resolve Auto-Director SpaceX shot selection based on live flight phase & altitude (no drone view)
    let effMode: Exclude<CameraMode, 'director'> = mode === 'director' ? 'track' : mode;
    if (mode === 'director') {
      if (frame.fsw.mode === 'BOOST_HOP') {
        effMode = agl < 140 ? 'pad' : 'track';
      } else if (frame.fsw.mode === 'ENTRY_BURN') {
        effMode = 'track'; // Dramatic high-altitude 3-engine under-expanded Entry Burn tulip
      } else if (frame.fsw.mode === 'COAST_DESCENT' && agl > 850) {
        effMode = 'onboard'; // Iconic SpaceX grid-fin view looking down at ocean/coast & glowing titanium
      } else if (agl > 240) {
        effMode = 'track'; // Clean aerial tracking shot during 1-3-1 landing burn
      } else {
        effMode = 'pad'; // ASDS deck corner telephoto camera for touchdown
      }
    }

    const modeSwitched = effMode !== lastEffectiveMode.current;
    lastEffectiveMode.current = effMode;
    const blend = modeSwitched ? 1.0 : Math.min(1, dt * 8.0);

    let desiredFov = fov;

    if (effMode === 'track') {
      if (controlsRef.current) {
        scratchOffset.current.copy(camera.position).sub(controlsRef.current.target);
        if (!initializedTrack.current || modeSwitched || scratchOffset.current.lengthSq() < 1) {
          scratchOffset.current.set(H * 2.4, H * 1.05, H * 2.7);
          initializedTrack.current = true;
        }
        const minDist = H * 1.25;
        const maxDist = Math.max(280, H * 7.5);
        const curLen = scratchOffset.current.length();
        if (curLen < minDist || curLen > maxDist) {
          scratchOffset.current.setLength(THREE.MathUtils.clamp(curLen, minDist, maxDist));
        }

        controlsRef.current.target.copy(_pos3);
        camera.position.copy(_pos3).add(scratchOffset.current);
        controlsRef.current.update();
      }
    } else if (effMode === 'pad') {
      initializedTrack.current = false;
      // Stationary ASDS deck camera (clear of corner floodlight mast at 40m, 22m) or LZ-1 perimeter camera
      const camOffX = site === 'asds' ? 31 : 58;
      const camOffZ = site === 'asds' ? 20 : 52;
      const camH = site === 'asds' ? 5.2 : 8.5;
      scratchCam.current.set(_pad3.x + camOffX, camH, _pad3.z + camOffZ);

      const dist = scratchCam.current.distanceTo(_pos3);
      padZoomSmoothRef.current = THREE.MathUtils.lerp(
        padZoomSmoothRef.current,
        padZoomTargetRef.current,
        Math.min(1, dt * 11)
      );
      const basePadFov = THREE.MathUtils.clamp(fov * (150 / Math.max(150, dist * 0.42)), 14, fov);
      desiredFov = THREE.MathUtils.clamp(basePadFov / Math.max(0.5, padZoomSmoothRef.current), 6, 78);

      const acousticShake =
        throttle > 0.03 ? ((throttle * 34) / Math.max(25, dist * dist * 0.02 + 28)) * cameraShakeScale : 0;
      const totalShake = acousticShake + impactJoltRef.current * 0.55 * cameraShakeScale;
      scratchCam.current.x += Math.sin(t * 71) * totalShake;
      scratchCam.current.y += Math.cos(t * 89) * totalShake;
      scratchCam.current.z += Math.sin(t * 63) * totalShake;

      camera.position.lerp(scratchCam.current, blend);
      scratchLook.current.set(_pos3.x, Math.max(6, _pos3.y - H * 0.08), _pos3.z);
      camera.lookAt(scratchLook.current);
    } else if (effMode === 'onboard') {
      initializedTrack.current = false;
      enuQuatToThreeInto(frame.truth.quat, _q3);
      // Positioned slightly outside & offset in Z so interstage RCS cone doesn't cross the lens
      scratchCam.current
        .set(vehicle.diameter_m * 1.48, H - frame.truth.cg_z - 0.6, vehicle.diameter_m * 0.85)
        .applyQuaternion(_q3)
        .add(_pos3);
      scratchLook.current
        .set(0, -frame.truth.cg_z - 26, 0)
        .applyQuaternion(_q3)
        .add(_pos3);
      camera.position.copy(scratchCam.current);
      camera.lookAt(scratchLook.current);
      desiredFov = Math.min(60, fov + 10);
    } else if (effMode === 'nozzle') {
      initializedTrack.current = false;
      enuQuatToThreeInto(frame.truth.quat, _q3);
      const shakeAmp = (throttle * 0.12 + impactJoltRef.current * 0.18) * cameraShakeScale;
      scratchCam.current
        .set(
          vehicle.diameter_m * 3.6 + Math.sin(t * 85) * shakeAmp,
          -frame.truth.cg_z + H * 0.05 + Math.cos(t * 97) * shakeAmp,
          vehicle.diameter_m * 3.2
        )
        .applyQuaternion(_q3)
        .add(_pos3);
      scratchLook.current
        .set(0, -frame.truth.cg_z - 2.5, 0)
        .applyQuaternion(_q3)
        .add(_pos3);
      camera.position.copy(scratchCam.current);
      camera.lookAt(scratchLook.current);
    } else {
      initializedTrack.current = false;
      if (controlsRef.current) controlsRef.current.update();
    }

    if (camera instanceof THREE.PerspectiveCamera) {
      // Base near-clip on distance to the booster hull (NOT altitude AGL!) so close-up 'onboard' (Bord)
      // and 'nozzle' (Tuyère) views NEVER clip the rocket body at 15–22 km altitude!
      const isCloseHullCam = effMode === 'onboard' || effMode === 'nozzle';
      const distToRocket = camera.position.distanceTo(_pos3);
      const desiredNear = isCloseHullCam
        ? 0.5
        : THREE.MathUtils.clamp((distToRocket - H) * 0.04, 0.6, 5.0);
      const fovChanged = Math.abs(camera.fov - desiredFov) > 0.15;
      const nearChanged = Math.abs(camera.near - desiredNear) > 0.05;
      if (fovChanged || nearChanged || modeSwitched) {
        camera.fov = modeSwitched ? desiredFov : THREE.MathUtils.lerp(camera.fov, desiredFov, Math.min(1, dt * 6));
        camera.near = modeSwitched || isCloseHullCam
          ? desiredNear
          : THREE.MathUtils.lerp(camera.near, desiredNear, Math.min(1, dt * 10));
        camera.updateProjectionMatrix();
      }
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      enabled={mode === 'track' || mode === 'free'}
      maxPolarAngle={Math.PI * 0.492}
      minDistance={10}
      maxDistance={4200}
    />
  );
};

/**
 * Single-WebGL-Context Picture-in-Picture (PiP) Dual-Camera Broadcast Pass:
 * - Zero second WebGL context (shares all 2K PBR CanvasTextures cleanly!)
 * - Renders directly into the bottom-right corner via scissor + viewport AFTER PostEffects
 * - Automatically included in PNG snapshots and WebM video recordings!
 */
const PipOverlayPass: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  targetPad: Vec3Tuple;
  vehicle: VehicleMeta;
  pipCameraMode: Exclude<CameraMode, 'director' | 'free'>;
  site: LandingSite;
  useComposer: boolean;
  bottomOffsetPx: number;
  renderPipRef: React.MutableRefObject<(() => void) | null>;
}> = ({
  frameRef,
  targetPad,
  vehicle,
  pipCameraMode,
  site,
  useComposer,
  bottomOffsetPx,
  renderPipRef,
}) => {
  const { gl, scene, camera, size } = useThree();
  const pipCam = useMemo(() => new THREE.PerspectiveCamera(48, 16 / 9, 0.8, 2000000), []);
  const _pos = useMemo(() => new THREE.Vector3(), []);
  const _pad = useMemo(() => new THREE.Vector3(), []);
  const _q = useMemo(() => new THREE.Quaternion(), []);
  const _camPos = useMemo(() => new THREE.Vector3(), []);
  const _lookAt = useMemo(() => new THREE.Vector3(), []);

  const renderPip = useMemo(() => {
    return () => {
      const f = frameRef.current;
      if (!f) return;

      enuToThreeInto(f.truth.pos, _pos);
      enuToThreeInto(targetPad, _pad);
      enuQuatToThreeInto(f.truth.quat, _q);
      const H = vehicle.height_m;

      if (pipCameraMode === 'onboard') {
        _camPos
          .set(vehicle.diameter_m * 1.48, H - f.truth.cg_z - 0.6, vehicle.diameter_m * 0.85)
          .applyQuaternion(_q)
          .add(_pos);
        _lookAt.set(0, -f.truth.cg_z - 26, 0).applyQuaternion(_q).add(_pos);
        pipCam.fov = 54;
      } else if (pipCameraMode === 'nozzle') {
        _camPos
          .set(vehicle.diameter_m * 3.5, -f.truth.cg_z + H * 0.05, vehicle.diameter_m * 3.1)
          .applyQuaternion(_q)
          .add(_pos);
        _lookAt.set(0, -f.truth.cg_z - 2.5, 0).applyQuaternion(_q).add(_pos);
        pipCam.fov = 44;
      } else if (pipCameraMode === 'pad') {
        const camOffX = site === 'asds' ? 31 : 58;
        const camOffZ = site === 'asds' ? 20 : 52;
        const camH = site === 'asds' ? 5.2 : 8.5;
        _camPos.set(_pad.x + camOffX, camH, _pad.z + camOffZ);
        _lookAt.set(_pos.x, Math.max(6, _pos.y - H * 0.08), _pos.z);
        const dist = _camPos.distanceTo(_pos);
        pipCam.fov = THREE.MathUtils.clamp(44 * (150 / Math.max(150, dist * 0.42)), 14, 44);
      } else {
        _camPos.set(_pos.x + H * 2.2, _pos.y + H * 0.9, _pos.z + H * 2.5);
        _lookAt.copy(_pos);
        pipCam.fov = 44;
      }

      const isPipCloseCam = pipCameraMode === 'onboard' || pipCameraMode === 'nozzle';
      pipCam.near = isPipCloseCam
        ? 0.5
        : THREE.MathUtils.clamp((_camPos.distanceTo(_pos) - H) * 0.04, 0.6, 5.0);
      pipCam.position.copy(_camPos);
      pipCam.lookAt(_lookAt);

      const pipW = Math.round(THREE.MathUtils.clamp(size.width * 0.27, 196, 320));
      const pipH = Math.round((pipW * 9) / 16);
      const marginX = 14;
      const x = Math.max(8, size.width - pipW - marginX);
      const y = Math.max(8, bottomOffsetPx);

      pipCam.aspect = pipW / Math.max(1, pipH);
      pipCam.updateProjectionMatrix();

      const prevTarget = gl.getRenderTarget();
      const prevAutoClear = gl.autoClear;
      const prevTm = gl.toneMapping;

      gl.setRenderTarget(null);
      gl.setScissorTest(true);
      gl.setViewport(x, y, pipW, pipH);
      gl.setScissor(x, y, pipW, pipH);
      gl.autoClear = false;
      gl.toneMapping = THREE.ACESFilmicToneMapping;
      gl.clearDepth();
      gl.render(scene, pipCam);

      gl.toneMapping = prevTm;
      gl.autoClear = prevAutoClear;
      gl.setScissorTest(false);
      gl.setViewport(0, 0, size.width, size.height);
      gl.setRenderTarget(prevTarget);
    };
  }, [frameRef, targetPad, vehicle, pipCameraMode, site, size, bottomOffsetPx, gl, scene, pipCam, _pos, _pad, _q, _camPos, _lookAt]);

  useEffect(() => {
    renderPipRef.current = renderPip;
    return () => {
      renderPipRef.current = null;
    };
  }, [renderPip, renderPipRef]);

  // Priority 2 runs cleanly AFTER PostEffects (priority 1)
  useFrame(() => {
    if (!useComposer) {
      gl.setRenderTarget(null);
      gl.setScissorTest(false);
      gl.setViewport(0, 0, size.width, size.height);
      gl.clear();
      gl.render(scene, camera);
    }
    renderPip();
  }, 2);

  return null;
};

/**
 * Interactive Shift+Click 3D Pad Divert Reticle:
 * Hold Shift over the deck/ground during a live SIL flight and click to redirect LCvx in real time!
 */
const InteractiveDivertPlane: React.FC<{
  canDivert: boolean;
  site: LandingSite;
  onDivertPad?: (xEnu: number, yEnu: number) => void;
}> = ({ canDivert, site, onDivertPad }) => {
  const reticleRef = useRef<THREE.Group>(null);
  const shiftHeldRef = useRef(false);

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftHeldRef.current = true;
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        shiftHeldRef.current = false;
        if (reticleRef.current) reticleRef.current.visible = false;
      }
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, []);

  if (!canDivert || !onDivertPad) return null;

  const clampTarget = (pt: THREE.Vector3): [number, number] => {
    const maxX = site === 'asds' ? 40 : 180;
    const maxY = site === 'asds' ? 22 : 180;
    const xEnu = THREE.MathUtils.clamp(pt.x, -maxX, maxX);
    const yEnu = THREE.MathUtils.clamp(-pt.z, -maxY, maxY);
    return [xEnu, yEnu];
  };

  return (
    <group>
      <mesh
        position={[0, 0.08, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onPointerMove={(e) => {
          if (!reticleRef.current) return;
          const active = e.shiftKey || shiftHeldRef.current;
          reticleRef.current.visible = active;
          if (active) {
            const [xEnu, yEnu] = clampTarget(e.point);
            reticleRef.current.position.set(xEnu, 0.28, -yEnu);
          }
        }}
        onPointerOut={() => {
          if (reticleRef.current) reticleRef.current.visible = false;
        }}
        onClick={(e) => {
          if (e.shiftKey || shiftHeldRef.current) {
            e.stopPropagation();
            const [xEnu, yEnu] = clampTarget(e.point);
            onDivertPad(xEnu, yEnu);
          }
        }}
      >
        <planeGeometry args={[1200, 1200]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      <group ref={reticleRef} visible={false}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[3.2, 4.2, 32]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.92} side={THREE.DoubleSide} />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[7.0, 7.45, 32]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.55} side={THREE.DoubleSide} />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[12.0, 0.35]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.85} />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
          <planeGeometry args={[12.0, 0.35]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.85} />
        </mesh>
      </group>
    </group>
  );
};

function subsamplePoints(src: Vec3Tuple[], maxPts = 220): [number, number, number][] | null {
  if (src.length < 2) return null;
  const step = Math.max(1, Math.floor(src.length / maxPts));
  const out: [number, number, number][] = [];
  for (let i = 0; i < src.length; i += step) {
    const v = enuToThree(src[i]);
    out.push([v.x, v.y, v.z]);
  }
  const last = enuToThree(src[src.length - 1]);
  out.push([last.x, last.y, last.z]);
  return out;
}

export const RocketScene: React.FC<RocketSceneProps> = React.memo(
  ({
    frameRef,
    playbackRef,
    audioRef,
    onReplayUiSync,
    onLiveUiSync,
    compareTrail,
    vehicle,
    targetPad,
    isHopMission,
    seaState,
    cameraMode,
    site,
    sky,
    quality,
    fov,
    cameraShakeScale,
    bloomScale = 1.0,
    vignetteEnabled = true,
    showIipReticle = true,
    padZoom = 1.0,
    onPadZoomChange,
    showGroundParticles,
    shadowsEnabled,
    jitterBufferMs,
    hudRefreshHz,
    fpsMonitorEnabled,
    onFpsSample,
    onGpuInfo,
    showEngineering,
    showGhostEskf,
    showVectors,
    showMcBundle,
    mcData,
    selectedMcRunId,
    isPlaying,
    pipEnabled = false,
    pipCameraMode = 'onboard',
    pipBottomOffsetPx = 16,
    canDivert = false,
    onDivertPad,
    onCanvasReady,
  }) => {
    const comparePts = useMemo(
      () => (compareTrail ? subsamplePoints(compareTrail, 220) : null),
      [compareTrail]
    );
    const renderPipRef = useRef<(() => void) | null>(null);

    const useComposer = quality !== 'performance';
    const useComposerRef = useRef(useComposer);
    useComposerRef.current = useComposer;
    const glConfig = useMemo(
      () => ({
        antialias: true,
        // Keep latest post-processed (Bloom + ACES + PiP) frame intact for HD PNG screenshots & WebM video capture!
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance' as const,
        toneMapping: useComposer ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.05,
      }),
      [useComposer]
    );
    const camConfig = useMemo(
      () => ({ position: [140, 82, 165] as [number, number, number], fov, near: 0.8, far: 2000000 }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    return (
      <Canvas
        shadows={shadowsEnabled && useComposer}
        dpr={quality === 'cinema' ? [1, 2] : quality === 'balanced' ? [1, 1.5] : 1}
        resize={{ scroll: false, debounce: { scroll: 50, resize: 0 } }}
        gl={glConfig}
        camera={camConfig}
        onCreated={({ gl, scene, camera }) => {
          if (onGpuInfo) {
            try {
              const ctx = gl.getContext();
              const dbg = ctx.getExtension('WEBGL_debug_renderer_info');
              const rendererStr = dbg
                ? String(ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
                : String(ctx.getParameter(ctx.RENDERER));
              onGpuInfo(rendererStr);
            } catch {
              // ignore gpu query restriction
            }
          }
          if (onCanvasReady) {
            onCanvasReady(gl.domElement, () => {
              // Only force a fallback render in 'performance' mode (no EffectComposer);
              // otherwise preserveDrawingBuffer already holds the exact Bloom + ACES + PiP frame!
              if (!useComposerRef.current) {
                gl.setRenderTarget(null);
                gl.render(scene, camera);
                if (renderPipRef.current) renderPipRef.current();
              }
            });
          }
        }}
        style={{ width: '100%', height: '100%', background: 'var(--bg-canvas)' }}
      >
        <SceneAnimator
          frameRef={frameRef}
          playbackRef={playbackRef}
          audioRef={audioRef}
          onReplayUiSync={onReplayUiSync}
          onLiveUiSync={onLiveUiSync}
          jitterBufferMs={jitterBufferMs}
          hudRefreshHz={hudRefreshHz}
          fpsMonitorEnabled={fpsMonitorEnabled}
          onFpsSample={onFpsSample}
        />

        <EnvironmentWorld
          site={site}
          sky={sky}
          quality={quality}
          shadowsEnabled={shadowsEnabled}
          targetPad={targetPad}
          isHopMission={isHopMission}
          seaState={seaState}
          frameRef={frameRef}
          showEngineering={showEngineering}
          showMcBundle={showMcBundle}
          mcData={mcData}
        />

        {showMcBundle && mcData && (
          <MergedMcBundle mcData={mcData} selectedRunId={selectedMcRunId} />
        )}

        <DynamicTrails
          frameRef={frameRef}
          playbackRef={playbackRef}
          visible={showEngineering}
          showIipReticle={showIipReticle}
        />

        {comparePts && (
          <Line points={comparePts} color="#e5e7eb" lineWidth={1.8} dashed dashSize={7} gapSize={4} />
        )}

        <BoosterMesh
          frameRef={frameRef}
          vehicle={vehicle}
          showGhostEskf={showGhostEskf}
          showVectors={showVectors}
        />

        {showGroundParticles && (
          <GroundEffects
            frameRef={frameRef}
            vehicle={vehicle}
            quality={quality}
            isPlaying={isPlaying}
            site={site}
            targetPad={targetPad}
          />
        )}

        <InteractiveDivertPlane canDivert={canDivert} site={site} onDivertPad={onDivertPad} />

        <CameraRig
          frameRef={frameRef}
          targetPad={targetPad}
          vehicle={vehicle}
          mode={cameraMode}
          fov={fov}
          cameraShakeScale={cameraShakeScale}
          site={site}
          padZoom={padZoom}
          onPadZoomChange={onPadZoomChange}
        />
        <PostEffects quality={quality} bloomScale={bloomScale} vignetteEnabled={vignetteEnabled} />
        {pipEnabled && (
          <PipOverlayPass
            frameRef={frameRef}
            targetPad={targetPad}
            vehicle={vehicle}
            pipCameraMode={pipCameraMode}
            site={site}
            useComposer={useComposer}
            bottomOffsetPx={pipBottomOffsetPx}
            renderPipRef={renderPipRef}
          />
        )}
      </Canvas>
    );
  }
);
