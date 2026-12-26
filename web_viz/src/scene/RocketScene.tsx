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
import { enuQuatToThree, enuToThree } from '../coords';
import { sampleFramesAtTime } from '../utils/frameInterpolation';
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
  onReplayUiSync: (index: number, finished: boolean) => void;
  compareTrail?: Vec3Tuple[];
  vehicle: VehicleMeta;
  targetPad: Vec3Tuple;
  cameraMode: CameraMode;
  site: LandingSite;
  sky: SkyPreset;
  quality: QualityPreset;
  fov: number;
  cameraShakeScale: number;
  showGroundParticles: boolean;
  shadowsEnabled: boolean;
  jitterBufferMs: number;
  hudRefreshHz: number;
  fpsMonitorEnabled: boolean;
  onFpsSample?: (fps: number, frameMs: number) => void;
  showEngineering: boolean;
  showGhostEskf: boolean;
  showVectors: boolean;
  showMcBundle: boolean;
  mcData: MonteCarloData | null;
  selectedMcRunId: number | null;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}

const SceneAnimator: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  playbackRef: React.MutableRefObject<PlaybackEngineState>;
  onReplayUiSync: (index: number, finished: boolean) => void;
  jitterBufferMs: number;
  hudRefreshHz: number;
  fpsMonitorEnabled: boolean;
  onFpsSample?: (fps: number, frameMs: number) => void;
}> = ({
  frameRef,
  playbackRef,
  onReplayUiSync,
  jitterBufferMs,
  hudRefreshHz,
  fpsMonitorEnabled,
  onFpsSample,
}) => {
  const lastUiSyncMs = useRef(0);
  const lastSyncedIdx = useRef(-1);
  const fpsFramesRef = useRef(0);
  const fpsWindowStartRef = useRef(performance.now());

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const pb = playbackRef.current;

    // Optional lightweight 2 Hz FPS / Frame-Time reporter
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
      if (frames.length === 0) return;

      if (pb.isPlaying) {
        pb.replayTime += dt * pb.speed;
        const sampled = sampleFramesAtTime(frames, pb.replayTime);
        frameRef.current = sampled.frame;

        if (sampled.finished) {
          pb.isPlaying = false;
          pb.replayTime = frames[frames.length - 1].t;
          lastSyncedIdx.current = sampled.index;
          onReplayUiSync(sampled.index, true);
          return;
        }

        const uiIntervalMs = Math.max(45, 1000 / Math.max(4, hudRefreshHz));
        const now = performance.now();
        if (now - lastUiSyncMs.current >= uiIntervalMs) {
          lastUiSyncMs.current = now;
          lastSyncedIdx.current = sampled.index;
          onReplayUiSync(sampled.index, false);
        }
      }
    } else {
      const q = pb.liveQueue;
      if (q.length === 0) return;

      const latestT = q[q.length - 1].t;
      const firstT = q[0].t;
      const targetBuffer = (jitterBufferMs / 1000) * Math.max(0.5, pb.speed);

      if (!pb.liveClockStarted) {
        frameRef.current = q[0];
        if (latestT - firstT >= Math.min(0.08, targetBuffer) || pb.liveEnded) {
          pb.liveRenderTime = firstT;
          pb.liveClockStarted = true;
        }
        return;
      }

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
    }
  });

  return null;
};

const MAX_TRAIL_VERTS = 2400;
const MAX_PLAN_VERTS = 128;

const DynamicTrails: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  playbackRef: React.MutableRefObject<PlaybackEngineState>;
  visible: boolean;
}> = ({ frameRef, playbackRef, visible }) => {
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

  useEffect(() => {
    return () => {
      trailGeom.dispose();
      planGeom.dispose();
      trailMat.dispose();
      planMat.dispose();
    };
  }, [trailGeom, planGeom, trailMat, planMat]);

  const lastTrailCountRef = useRef(-1);
  const lastPlanRef = useRef<Vec3Tuple[] | undefined>(undefined);

  useFrame(() => {
    if (!visible) return;
    const pb = playbackRef.current;
    const f = frameRef.current;
    if (!f) {
      trailGeom.setDrawRange(0, 0);
      planGeom.setDrawRange(0, 0);
      return;
    }

    const src = pb.isReplay ? pb.replayFrames : pb.liveQueue;
    const curT = f.t;

    let endIdx = src.length - 1;
    if (pb.isReplay && src.length > 1) {
      let lo = 0;
      let hi = src.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (src[mid].t <= curT) lo = mid;
        else hi = mid - 1;
      }
      endIdx = lo;
    }

    const count = Math.min(endIdx + 1, MAX_TRAIL_VERTS - 1);
    if (count !== lastTrailCountRef.current && count >= 1) {
      lastTrailCountRef.current = count;
      const attr = trailGeom.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const step = Math.max(1, Math.ceil(count / (MAX_TRAIL_VERTS - 2)));
      let k = 0;
      for (let i = 0; i < count && k < MAX_TRAIL_VERTS - 1; i += step) {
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

    const plan = f.fsw.plan;
    if (plan !== lastPlanRef.current) {
      lastPlanRef.current = plan;
      if (plan && plan.length >= 2) {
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
      } else {
        planGeom.setDrawRange(0, 0);
      }
    }
  });

  if (!visible) return null;

  return (
    <group>
      <primitive object={trailObj} frustumCulled={false} />
      <primitive object={planObj} frustumCulled={false} />
    </group>
  );
};

const CameraRig: React.FC<{
  frameRef: React.MutableRefObject<TelemetryFrame | null>;
  targetPad: Vec3Tuple;
  vehicle: VehicleMeta;
  mode: CameraMode;
  fov: number;
  cameraShakeScale: number;
}> = ({ frameRef, targetPad, vehicle, mode, fov, cameraShakeScale }) => {
  const { camera } = useThree();
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const scratchTarget = useRef(new THREE.Vector3(0, 20, 0));
  const scratchOffset = useRef(new THREE.Vector3());
  const scratchCam = useRef(new THREE.Vector3());
  const scratchLook = useRef(new THREE.Vector3());
  const initializedTrack = useRef(false);

  // Sync user FOV setting dynamically onto PerspectiveCamera
  useEffect(() => {
    if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.fov - fov) > 0.1) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }, [camera, fov]);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const t = clock.getElapsedTime();
    const pad3 = enuToThree(targetPad);
    const frame = frameRef.current;

    if (!frame) {
      if (controlsRef.current) {
        controlsRef.current.target.lerp(scratchTarget.current.set(pad3.x, 32, pad3.z), dt * 3);
        controlsRef.current.update();
      }
      return;
    }

    const pos3 = enuToThree(frame.truth.pos);
    const H = vehicle.height_m;
    const throttle = frame.truth.throttle;

    if (mode === 'track') {
      if (controlsRef.current) {
        scratchOffset.current.copy(camera.position).sub(controlsRef.current.target);
        if (!initializedTrack.current || scratchOffset.current.lengthSq() < 1) {
          scratchOffset.current.set(H * 2.5, H * 1.1, H * 2.8);
          initializedTrack.current = true;
        }
        const minDist = H * 1.25;
        const maxDist = Math.max(280, H * 7.5);
        const curLen = scratchOffset.current.length();
        if (curLen < minDist || curLen > maxDist) {
          scratchOffset.current.setLength(THREE.MathUtils.clamp(curLen, minDist, maxDist));
        }

        controlsRef.current.target.copy(pos3);
        camera.position.copy(pos3).add(scratchOffset.current);
        controlsRef.current.update();
      }
    } else if (mode === 'pad') {
      initializedTrack.current = false;
      scratchCam.current.set(pad3.x + 68, 12.5, pad3.z + 64);
      const dist = scratchCam.current.distanceTo(pos3);
      const shakeAmp =
        throttle > 0.03
          ? ((throttle * 34) / Math.max(25, dist * dist * 0.025 + 30)) * cameraShakeScale
          : 0;
      scratchCam.current.x += Math.sin(t * 71) * shakeAmp;
      scratchCam.current.y += Math.cos(t * 89) * shakeAmp;
      scratchCam.current.z += Math.sin(t * 63) * shakeAmp;
      camera.position.copy(scratchCam.current);
      camera.lookAt(pos3);
    } else if (mode === 'onboard') {
      initializedTrack.current = false;
      const q3 = enuQuatToThree(frame.truth.quat);
      scratchCam.current
        .set(vehicle.diameter_m * 1.48, H - frame.truth.cg_z - 1.6, 0)
        .applyQuaternion(q3)
        .add(pos3);
      scratchLook.current
        .set(0, -frame.truth.cg_z - 22, 0)
        .applyQuaternion(q3)
        .add(pos3);
      camera.position.copy(scratchCam.current);
      camera.lookAt(scratchLook.current);
    } else if (mode === 'nozzle') {
      initializedTrack.current = false;
      const q3 = enuQuatToThree(frame.truth.quat);
      const shakeAmp = throttle * 0.12 * cameraShakeScale;
      scratchCam.current
        .set(
          vehicle.diameter_m * 3.6 + Math.sin(t * 85) * shakeAmp,
          -frame.truth.cg_z + H * 0.05 + Math.cos(t * 97) * shakeAmp,
          vehicle.diameter_m * 3.2
        )
        .applyQuaternion(q3)
        .add(pos3);
      scratchLook.current
        .set(0, -frame.truth.cg_z - 2.5, 0)
        .applyQuaternion(q3)
        .add(pos3);
      camera.position.copy(scratchCam.current);
      camera.lookAt(scratchLook.current);
    } else if (mode === 'drone') {
      initializedTrack.current = false;
      const orbitAngle = t * 0.22 + 0.7;
      const radius = H * 2.4 + Math.min(70, frame.truth.agl * 0.08);
      scratchCam.current.set(
        pos3.x + Math.cos(orbitAngle) * radius,
        Math.max(8, pos3.y + H * 0.22),
        pos3.z + Math.sin(orbitAngle) * radius
      );
      camera.position.copy(scratchCam.current);
      scratchLook.current.set(pos3.x, Math.max(4, pos3.y - H * 0.08), pos3.z);
      camera.lookAt(scratchLook.current);
    } else {
      initializedTrack.current = false;
      if (controlsRef.current) controlsRef.current.update();
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping={mode === 'free'}
      enabled={mode === 'track' || mode === 'free'}
      maxPolarAngle={Math.PI * 0.492}
      minDistance={10}
      maxDistance={3800}
    />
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
    onReplayUiSync,
    compareTrail,
    vehicle,
    targetPad,
    cameraMode,
    site,
    sky,
    quality,
    fov,
    cameraShakeScale,
    showGroundParticles,
    shadowsEnabled,
    jitterBufferMs,
    hudRefreshHz,
    fpsMonitorEnabled,
    onFpsSample,
    showEngineering,
    showGhostEskf,
    showVectors,
    showMcBundle,
    mcData,
    selectedMcRunId,
    onCanvasReady,
  }) => {
    const comparePts = useMemo(
      () => (compareTrail ? subsamplePoints(compareTrail, 220) : null),
      [compareTrail]
    );

    return (
      <Canvas
        shadows={shadowsEnabled && quality !== 'performance'}
        dpr={quality === 'cinema' ? [1, 2] : quality === 'balanced' ? [1, 1.5] : 1}
        resize={{ scroll: false, debounce: { scroll: 50, resize: 0 } }}
        gl={{
          antialias: true,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
        camera={{ position: [140, 82, 165], fov, near: 0.4, far: 18000 }}
        onCreated={({ gl }) => {
          if (onCanvasReady) onCanvasReady(gl.domElement);
        }}
        style={{ width: '100%', height: '100%', background: 'var(--bg-canvas)' }}
      >
        <SceneAnimator
          frameRef={frameRef}
          playbackRef={playbackRef}
          onReplayUiSync={onReplayUiSync}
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
          frameRef={frameRef}
          showEngineering={showEngineering}
          showMcBundle={showMcBundle}
          mcData={mcData}
        />

        {showMcBundle &&
          mcData?.runs.map((r) => {
            if (r.path.length < 2) return null;
            const pts = r.path.map((p) => {
              const v = enuToThree(p);
              return [v.x, v.y, v.z] as [number, number, number];
            });
            const isSelected = r.run_id === selectedMcRunId;
            return (
              <Line
                key={r.run_id}
                points={pts}
                color={isSelected ? '#3b82f6' : r.outcome.success ? '#10b981' : '#ef4444'}
                lineWidth={isSelected ? 3.2 : 1.0}
                transparent
                opacity={isSelected ? 1.0 : r.outcome.success ? 0.25 : 0.72}
              />
            );
          })}

        <DynamicTrails frameRef={frameRef} playbackRef={playbackRef} visible={showEngineering} />

        {comparePts && (
          <Line points={comparePts} color="#e5e7eb" lineWidth={1.8} dashed dashSize={7} gapSize={4} />
        )}

        <BoosterMesh
          frameRef={frameRef}
          vehicle={vehicle}
          showGhostEskf={showGhostEskf}
          showVectors={showVectors}
        />

        {showGroundParticles && <GroundEffects frameRef={frameRef} vehicle={vehicle} quality={quality} />}
        <CameraRig
          frameRef={frameRef}
          targetPad={targetPad}
          vehicle={vehicle}
          mode={cameraMode}
          fov={fov}
          cameraShakeScale={cameraShakeScale}
        />
        <PostEffects quality={quality} />
      </Canvas>
    );
  }
);
