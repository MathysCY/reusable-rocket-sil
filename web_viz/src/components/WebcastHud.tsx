import React, { useMemo, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Flame,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Target,
  Volume2,
  VolumeX,
  Wind,
  Wrench,
  Zap,
} from 'lucide-react';
import {
  CameraMode,
  FlightOutcome,
  LandingSite,
  MissionProfile,
  TelemetryFrame,
  TimelineMarker,
  UnitSystem,
  Vec3Tuple,
  VehicleMeta,
} from '../types';
import { BUILTIN_PROFILES } from '../state/missionProfiles';

interface WebcastHudProps {
  frame: TelemetryFrame | null;
  frames: TelemetryFrame[];
  currentIdx: number;
  markers: TimelineMarker[];
  vehicle: VehicleMeta;
  targetPad: Vec3Tuple;
  mission: MissionProfile;
  customProfiles: MissionProfile[];
  site: LandingSite;
  outcome: FlightOutcome | null;
  wsConnected: boolean;
  isReplay: boolean;
  isPlaying: boolean;
  speed: number;
  cameraMode: CameraMode;
  pipEnabled?: boolean;
  onTogglePip?: () => void;
  audioOn: boolean;
  audioVolume: number;
  units: UnitSystem;
  onSelectMission: (m: MissionProfile, autoStart: boolean) => void;
  onOpenStudio: () => void;
  onSwitchToEngineer: () => void;
  onCameraChange: (cam: CameraMode) => void;
  onTogglePlay: () => void;
  onStartLive: () => void;
  onSpeedChange: (s: number) => void;
  onSeek: (idx: number) => void;
  onToggleAudio: () => void;
  onVolumeChange: (vol: number) => void;
  onInjectGust: () => void;
  onInjectEngineOut: () => void;
  onInjectGnss: () => void;
  onInjectDivert: () => void;
}

const FDIR_BADGES: Array<{ bit: number; label: string; severity: 'warn' | 'danger' }> = [
  { bit: 1 << 6, label: 'PANNE MOTEUR ISOLÉE', severity: 'danger' },
  { bit: 1 << 8, label: 'DÉROUTEMENT MER FDIR', severity: 'danger' },
  { bit: 1 << 11, label: 'TMR : IMU ISOLÉE', severity: 'warn' },
  { bit: 1 << 12, label: 'FTCS : FIN GRIPPÉE', severity: 'warn' },
  { bit: 1 << 13, label: 'HYDRAULIQUE BASSE', severity: 'warn' },
  { bit: 1 << 0, label: 'PERTE GNSS', severity: 'warn' },
  { bit: 1 << 4, label: 'RADAR HORS LIGNE', severity: 'warn' },
  { bit: 1 << 1, label: 'INCLINAISON ÉLEVÉE', severity: 'danger' },
  { bit: 1 << 2, label: 'RÉSERVE ERGOLS BASSE', severity: 'warn' },
  { bit: 1 << 5, label: 'POUSSÉE DÉGRADÉE', severity: 'warn' },
  { bit: 1 << 3, label: 'REPLI ZEM/ZEV', severity: 'warn' },
];

const CAMERA_OPTIONS: Array<{ id: CameraMode; label: string }> = [
  { id: 'director', label: 'Réalisateur Auto' },
  { id: 'pad', label: 'Caméra Pont ASDS' },
  { id: 'onboard', label: 'Embarquée Booster' },
  { id: 'track', label: 'Poursuite Aérienne' },
  { id: 'nozzle', label: 'Tuyères & Jambes' },
  { id: 'free', label: 'Caméra Libre' },
];

function formatMissionClock(tSec: number): string {
  const safe = Math.max(0, tSec);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  return `T+${String(mins).padStart(2, '0')}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
}

/**
 * Authentic SpaceX Open-Bottom Circular Horseshoe Dial (pure SVG text layout — zero overlap!)
 */
const SpaceXDial: React.FC<{
  label: string;
  valueText: string;
  unit: string;
  bottomTag: string;
  fraction: number;
}> = ({ label, valueText, unit, bottomTag, fraction }) => {
  const cx = 50;
  const cy = 50;
  const r = 42;
  const startDeg = 136;
  const sweepDeg = 268;
  const clamped = Math.max(0, Math.min(1, fraction));

  const polar = (deg: number, radius = r) => {
    const rad = (deg * Math.PI) / 180;
    return [cx + radius * Math.cos(rad), cy + radius * Math.sin(rad)];
  };

  const describeArc = (sDeg: number, eDeg: number) => {
    const [x1, y1] = polar(sDeg);
    const [x2, y2] = polar(eDeg);
    const largeArc = eDeg - sDeg > 180 ? 1 : 0;
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };

  const trackPath = describeArc(startDeg, startDeg + sweepDeg);
  const activeSweep = Math.max(0.8, clamped * sweepDeg);
  const valuePath = describeArc(startDeg, startDeg + activeSweep);

  const [tx1, ty1] = polar(startDeg, r - 3);
  const [tx2, ty2] = polar(startDeg, r + 2);
  const [ex1, ey1] = polar(startDeg + sweepDeg, r - 3);
  const [ex2, ey2] = polar(startDeg + sweepDeg, r + 2);

  return (
    <svg
      viewBox="0 0 100 100"
      className="h-[78px] w-[78px] shrink-0 sm:h-[86px] sm:w-[86px]"
      aria-label={`${label} ${valueText} ${unit}`}
    >
      {/* Pure deep-black recessed dial background */}
      <circle cx={cx} cy={cy} r={r} fill="#000000" />
      {/* Background arc track */}
      <path d={trackPath} fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="2.6" strokeLinecap="butt" />
      {/* Start & End endcap ticks */}
      <line x1={tx1} y1={ty1} x2={tx2} y2={ty2} stroke="rgba(255,255,255,0.4)" strokeWidth="1.2" />
      <line x1={ex1} y1={ey1} x2={ex2} y2={ey2} stroke="rgba(255,255,255,0.4)" strokeWidth="1.2" />
      {/* Active bright white telemetry arc */}
      {clamped > 0.002 && (
        <path d={valuePath} fill="none" stroke="#f8fafc" strokeWidth="3.0" strokeLinecap="butt" />
      )}
      {/* Clean non-overlapping SpaceX typography */}
      <text
        x="50"
        y="31"
        textAnchor="middle"
        fill="rgba(203, 213, 225, 0.78)"
        fontSize="7.4"
        fontWeight="600"
        letterSpacing="1.2"
        className="font-sans"
      >
        {label}
      </text>
      <text
        x="50"
        y="56"
        textAnchor="middle"
        fill="#ffffff"
        fontSize={valueText.length >= 5 ? '17.5' : '21'}
        fontWeight="600"
        className="font-mono"
      >
        {valueText}
      </text>
      <text
        x="50"
        y="68"
        textAnchor="middle"
        fill="rgba(148, 163, 184, 0.9)"
        fontSize="7.4"
        fontWeight="500"
        letterSpacing="0.8"
        className="font-mono"
      >
        {unit}
      </text>
      {/* Micro-tag sitting cleanly in the open bottom gap of the horseshoe */}
      <text
        x="50"
        y="89"
        textAnchor="middle"
        fill="rgba(203, 213, 225, 0.72)"
        fontSize="7.2"
        className="font-mono"
      >
        {bottomTag}
      </text>
    </svg>
  );
};

/**
 * Authentic Falcon 9 Octaweb 9-Engine Cluster Graphic (1 center + 8 ring)
 */
const OctawebIndicator: React.FC<{
  numEngines: number;
  engMask: number;
  failMask: number;
  throttle: number;
  teaTeb: number;
}> = ({ numEngines, engMask, failMask, throttle, teaTeb }) => {
  const isCluster = numEngines >= 3;
  const dots = useMemo(() => {
    const arr: Array<{ bit: number; cx: number; cy: number }> = [{ bit: 0, cx: 26, cy: 26 }];
    if (isCluster) {
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        arr.push({
          bit: i + 1,
          cx: 26 + Math.cos(ang) * 15.5,
          cy: 26 + Math.sin(ang) * 15.5,
        });
      }
    }
    return arr;
  }, [isCluster]);

  let activeCount = 0;
  for (let b = 0; b < 9; b++) {
    if ((engMask & (1 << b)) !== 0) activeCount++;
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <svg
        viewBox="0 0 52 52"
        className="h-[52px] w-[52px] shrink-0"
        aria-label={`Moteurs actifs : ${activeCount}`}
      >
        <circle
          cx="26"
          cy="26"
          r="23.5"
          fill="#000000"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="1"
        />
        {dots.map((d) => {
          const isFailed = (failMask & (1 << d.bit)) !== 0;
          const isLit = !isFailed && (engMask & (1 << d.bit)) !== 0 && throttle > 0.02;
          const isFlash = isLit && teaTeb > 0.08;
          return (
            <g key={d.bit}>
              <circle
                cx={d.cx}
                cy={d.cy}
                r={isCluster ? 3.8 : 6.6}
                fill={
                  isFailed
                    ? 'rgba(239,68,68,0.22)'
                    : isFlash
                      ? '#34d399'
                      : isLit
                        ? '#f8fafc'
                        : 'rgba(255,255,255,0.10)'
                }
                stroke={
                  isFailed
                    ? '#ef4444'
                    : isFlash
                      ? '#6ee7b7'
                      : isLit
                        ? '#f59e0b'
                        : 'rgba(255,255,255,0.25)'
                }
                strokeWidth={isLit || isFailed ? 1.2 : 0.75}
              />
              {isFailed && (
                <path
                  d={`M ${d.cx - 2.4} ${d.cy - 2.4} L ${d.cx + 2.4} ${d.cy + 2.4} M ${d.cx + 2.4} ${d.cy - 2.4} L ${d.cx - 2.4} ${d.cy + 2.4}`}
                  stroke="#ef4444"
                  strokeWidth="1.25"
                />
              )}
            </g>
          );
        })}
      </svg>
      <div className="min-w-[54px] font-mono tabular-nums">
        <div className="text-[8.5px] font-semibold tracking-[0.14em] text-slate-400 uppercase">
          {isCluster ? 'OCTAWEB' : 'MOTEUR'}
        </div>
        <div className="text-[12px] font-semibold text-white">
          {activeCount > 0 ? `${activeCount} ACTIF${activeCount > 1 ? 'S' : ''}` : 'COUPÉ'}
        </div>
        <div className="text-[10px] text-slate-300">
          {throttle > 0.02 ? `${(throttle * 100).toFixed(0)} %` : 'VEILLE'}
        </div>
      </div>
    </div>
  );
};

function computeFlightCallout(
  frame: TelemetryFrame | null,
  outcome: FlightOutcome | null,
  site: LandingSite
): { title: string; subtitle: string; tone: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' } | null {
  if (!frame) return null;

  const mode = frame.fsw.mode;
  const fdir = frame.fsw.fdir;
  const engMask = frame.truth.eng_mask ?? (frame.truth.throttle > 0.02 ? 1 : 0);
  const activeEngines = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((b) => (engMask & (1 << b)) !== 0).length;
  const siteLabel = site === 'asds' ? 'barge ASDS-01' : 'zone LZ-1';

  if (outcome && (mode === 'LANDED' || mode === 'ABORT')) {
    if (outcome.success) {
      return {
        title: `BOOSTER POSÉ SUR ${site === 'asds' ? 'ASDS-01' : 'LZ-1'} — QUALIFIÉ`,
        subtitle: `Écart ${outcome.pos_error_m.toFixed(2)} m · Vz ${outcome.vz_touchdown_m_s.toFixed(2)} m/s · Inclinaison ${outcome.tilt_touchdown_deg.toFixed(1)}°`,
        tone: 'ok',
      };
    }
    if (outcome.offshore_divert_triggered) {
      return {
        title: 'DÉROUTEMENT OFFSHORE FDIR — BARGE PRÉSERVÉE',
        subtitle: `Amerrissage contrôlé hors pont · ${outcome.failure_reason}`,
        tone: 'warn',
      };
    }
    return {
      title: `ANOMALIE ATTERRISSAGE — ${outcome.failure_reason}`,
      subtitle: `Écart ${outcome.pos_error_m.toFixed(2)} m · Vz ${outcome.vz_touchdown_m_s.toFixed(2)} m/s`,
      tone: 'danger',
    };
  }

  if ((fdir & (1 << 8)) !== 0) {
    return {
      title: 'FDIR : DÉROUTEMENT OFFSHORE ACTIVÉ',
      subtitle: 'Trajectoire déviée vers l’océan pour protéger la barge autonome',
      tone: 'danger',
    };
  }
  if ((fdir & (1 << 6)) !== 0) {
    return {
      title: 'FDIR : PANNE MOTEUR EXTERNE — COUPURE SYMÉTRIQUE',
      subtitle: 'Basculé sur moteur central · Replanification convexe SCP active',
      tone: 'warn',
    };
  }
  if (frame.fsw.ftcs_on && mode !== 'LANDED') {
    return {
      title: 'FTCS WLS ACTIF — RECONFIGURATION 3 GRID FINS + N2 RCS',
      subtitle: `Aileron bloqué compensé en temps réel · P_hyd ${(frame.truth.p_hyd_bar ?? 210).toFixed(0)} bar · TVC adapté`,
      tone: 'warn',
    };
  }
  if (mode === 'STAGE_SEP') {
    return {
      title: 'MECO & SÉPARATION D’ÉTAGE — ESPACE SUBORBITAL',
      subtitle: `Altitude ${(frame.truth.agl / 1000).toFixed(1)} km · Séparation du 2e étage avant retournement`,
      tone: 'accent',
    };
  }
  if (mode === 'FLIP_MANEUVER') {
    return {
      title: 'MANŒUVRE DE RETOURNEMENT 180° — PROPULSEURS AZOTE N2',
      subtitle: `Altitude ${(frame.truth.agl / 1000).toFixed(1)} km · Alignement rétrograde vers ${siteLabel}`,
      tone: 'accent',
    };
  }
  if (mode === 'BOOSTBACK_BURN') {
    return {
      title: 'BOOSTBACK BURN — 3 MERLIN EN VOL SPATIAL',
      subtitle: `Inversion de trajectoire vers ${siteLabel} · Altitude ${(frame.truth.agl / 1000).toFixed(1)} km · Coriolis WGS-84`,
      tone: 'warn',
    };
  }
  if (mode === 'EXOATMO_COAST') {
    return {
      title: 'VOL BALISTIQUE EXOATMOSPHÉRIQUE — DÉPLOIEMENT GRID FINS',
      subtitle: `Altitude ${(frame.truth.agl / 1000).toFixed(1)} km · Mach ${frame.truth.mach.toFixed(2)} · Mise en attitude rentrée`,
      tone: 'neutral',
    };
  }
  if (mode === 'BOOST_HOP') {
    return {
      title: 'DÉCOLLAGE VERTICAL VTVL — MONTÉE APOGÉE',
      subtitle: `Altitude ${frame.truth.agl.toFixed(0)} m · Contrôle vecteur poussée TVC`,
      tone: 'accent',
    };
  }
  if (mode === 'ENTRY_BURN') {
    return {
      title: 'ENTRY BURN SUPERSONIQUE — 3 MOTEURS (SRP)',
      subtitle: `Rétropropulsion Mach ${frame.truth.mach.toFixed(2)} · Altitude ${(frame.truth.agl / 1000).toFixed(1)} km · T° Fins ${((frame.truth.t_fin_k ?? 293) - 273.15).toFixed(0)}°C`,
      tone: 'warn',
    };
  }
  if (frame.truth.sonic_boom) {
    return {
      title: 'PASSAGE DU MUR DU SON — DOUBLE BANG SONIQUE',
      subtitle: `Onde de choc N-wave (${(frame.truth.boom_pa ?? 110).toFixed(0)} Pa) · Mach ${frame.truth.mach.toFixed(2)}`,
      tone: 'accent',
    };
  }
  if (mode === 'COAST_DESCENT') {
    const tFinC = (frame.truth.t_fin_k ?? 293.15) - 273.15;
    return {
      title:
        tFinC > 380
          ? 'RENTRÉE THERMIQUE — GRID FINS TITANE INCANDESCENTES'
          : 'DESCENTE AÉRODYNAMIQUE — 4 GRID FINS ACTIFS',
      subtitle: `Approche vers ${siteLabel} · Mach ${frame.truth.mach.toFixed(2)} · Max-Q ${(frame.truth.q_pa / 1000).toFixed(1)} kPa${tFinC > 220 ? ` · ${tFinC.toFixed(0)}°C` : ''}`,
      tone: tFinC > 380 ? 'warn' : 'neutral',
    };
  }
  if (mode === 'POWERED_DESCENT') {
    if ((frame.truth.tea_teb ?? 0) > 0.08) {
      return {
        title: activeEngines >= 3 ? 'ALLUMAGE 1-3-1 — FLASH TEA-TEB VERT' : 'ALLUMAGE MOTEUR — FLASH TEA-TEB',
        subtitle: `Freinage Hoverslam engagé à ${frame.truth.agl.toFixed(0)} m AGL`,
        tone: 'ok',
      };
    }
    if (activeEngines >= 3) {
      return {
        title: 'FREINAGE HOVERSLAM — 3 MOTEURS EN PUISSANCE',
        subtitle: `Décélération ${frame.truth.g_load.toFixed(1)} g · Guidage convexe ${frame.fsw.guidance}`,
        tone: 'accent',
      };
    }
    return {
      title: 'TRANSITION MOTEUR CENTRAL — APPROCHE FINALE',
      subtitle: `Guidage ${frame.fsw.guidance} · t_go ${frame.fsw.t_go.toFixed(1)} s`,
      tone: 'accent',
    };
  }
  if (mode === 'TERMINAL_GUIDANCE') {
    return {
      title:
        frame.truth.legs > 0.15
          ? 'DÉPLOIEMENT DES 4 JAMBES CARBONE — FINALE'
          : 'GUIDAGE TERMINAL — ALIGNEMENT VERTICAL',
      subtitle: `Altitude ${frame.truth.agl.toFixed(1)} m · Vz ${frame.truth.vel[2].toFixed(1)} m/s`,
      tone: 'accent',
    };
  }
  if (mode === 'TOUCHDOWN_SHUTDOWN') {
    return {
      title: 'CONTACT SUR LE PONT — EXTINCTION MOTEUR',
      subtitle: `Absorbeurs nid-d’abeille · ${frame.truth.legs_contact}/4 jambes en appui`,
      tone: 'ok',
    };
  }
  return null;
}

/**
 * Computes exact (x, y) and tangent rotation angle along the sweeping SpaceX center horizon arc.
 * Outer dome: R = 542, cy = 554 inside viewBox "0 0 680 132" (meets bottom edge flush at x=0 and x=680!).
 * Milestone arc: concentric R = 526, cy = 554.
 */
function arcPoint(dx: number, radius = 526) {
  const cx = 340;
  const cy = 554;
  const x = cx + dx;
  const y = cy - Math.sqrt(Math.max(1, radius * radius - dx * dx));
  const angleDeg = (Math.asin(Math.max(-0.9, Math.min(0.9, dx / radius))) * 180) / Math.PI;
  return { x, y, angleDeg };
}

export const WebcastHud: React.FC<WebcastHudProps> = ({
  frame,
  frames,
  currentIdx,
  markers,
  vehicle,
  targetPad,
  mission,
  customProfiles,
  site,
  outcome,
  wsConnected,
  isReplay,
  isPlaying,
  speed,
  cameraMode,
  pipEnabled = false,
  onTogglePip,
  audioOn,
  audioVolume,
  units,
  onSelectMission,
  onOpenStudio,
  onSwitchToEngineer,
  onCameraChange,
  onTogglePlay,
  onStartLive,
  onSpeedChange,
  onSeek,
  onToggleAudio,
  onVolumeChange,
  onInjectGust,
  onInjectEngineOut,
  onInjectGnss,
  onInjectDivert,
}) => {
  const [missionMenuOpen, setMissionMenuOpen] = useState(false);
  const [camMenuOpen, setCamMenuOpen] = useState(false);
  const [eventMenuOpen, setEventMenuOpen] = useState(false);

  const canInject = wsConnected && !isReplay && isPlaying;
  const callout = useMemo(() => computeFlightCallout(frame, outcome, site), [frame, outcome, site]);

  const speedMs = frame ? Math.hypot(frame.truth.vel[0], frame.truth.vel[1], frame.truth.vel[2]) : 0;
  // SpaceX broadcasts show KM/H by default when flight units selected, or m/s in SI
  const speedDisplay = units === 'si' ? speedMs.toFixed(0) : (speedMs * 3.6).toFixed(0);
  const speedUnit = units === 'si' ? 'M/S' : 'KM/H';
  const speedMaxRef = mission.initAltM > 5000 ? 720 : mission.initAltM > 2000 ? 200 : 145;

  const aglM = frame ? Math.max(0, frame.truth.agl) : mission.initAltM;
  const aglDisplay = aglM >= 1000 ? (aglM / 1000).toFixed(2) : aglM.toFixed(aglM < 30 ? 1 : 0);
  const aglUnit = aglM >= 1000 ? 'KM' : 'M';
  const padDist = frame
    ? Math.hypot(frame.truth.nozzle_pos[0] - targetPad[0], frame.truth.nozzle_pos[1] - targetPad[1])
    : 0;

  const propKg = frame ? Math.max(0, frame.truth.prop) : vehicle.initial_propellant_kg;
  const initLox = vehicle.initial_propellant_kg * 0.703;
  const initRp1 = vehicle.initial_propellant_kg * 0.297;
  const loxKg = frame?.truth.lox_kg ?? propKg * 0.703;
  const rp1Kg = frame?.truth.rp1_kg ?? propKg * 0.297;
  const loxPct = Math.max(0, Math.min(100, (loxKg / Math.max(1, initLox)) * 100));
  const rp1Pct = Math.max(0, Math.min(100, (rp1Kg / Math.max(1, initRp1)) * 100));

  const mode = frame?.fsw.mode ?? 'STANDBY';
  const isHop = mission.hop || vehicle.name === 'vtvl_hopper';
  const isSpaceRtls =
    Boolean(mission.startFromMeco) ||
    mode === 'STAGE_SEP' ||
    mode === 'FLIP_MANEUVER' ||
    mode === 'BOOSTBACK_BURN' ||
    mode === 'EXOATMO_COAST';
  const hasEntryBurn = Boolean(mission.enableEntryBurn) || mode === 'ENTRY_BURN';

  // 5-milestone SpaceX curved orbital timeline progress (0..4)
  const milestoneIdx = useMemo(() => {
    if (isSpaceRtls) {
      if (mode === 'LANDED') return 4;
      if (mode === 'TOUCHDOWN_SHUTDOWN') return 3.85;
      if (mode === 'TERMINAL_GUIDANCE') return 3.45;
      if (mode === 'POWERED_DESCENT') return 3.0;
      if (mode === 'COAST_DESCENT') return 2.55;
      if (mode === 'ENTRY_BURN') return 2.0;
      if (mode === 'EXOATMO_COAST') return 1.5;
      if (mode === 'BOOSTBACK_BURN') return 1.0;
      if (mode === 'FLIP_MANEUVER') return 0.5;
      return 0.1;
    }
    if (mode === 'LANDED') return 4;
    if (mode === 'TOUCHDOWN_SHUTDOWN') return 3.8;
    if (mode === 'TERMINAL_GUIDANCE' || (frame?.truth.legs ?? 0) > 0.15) return 3;
    if (mode === 'POWERED_DESCENT') return 2;
    if (mode === 'ENTRY_BURN') return 0.35;
    if (mode === 'COAST_DESCENT') return isHop ? 2 : 1;
    if (mode === 'BOOST_HOP') return frame && frame.truth.vel[2] < 5 ? 1 : 0.4;
    return 0;
  }, [mode, frame, isHop, isSpaceRtls]);

  const milestones = useMemo(() => {
    const labels = isSpaceRtls
      ? ['MECO/FLIP', 'BOOSTBACK', 'ENTRY BURN', 'HOVERSLAM', 'POSÉ LZ-1']
      : isHop
        ? ['DÉCOLLAGE', 'APOGÉE', 'DESCENTE', 'JAMBES', 'POSÉ']
        : hasEntryBurn
          ? ['ENTRY BURN', 'GRID FINS', 'ALLUMAGE', 'JAMBES', 'POSÉ']
          : ['ENTRÉE', 'GRID FINS', 'ALLUMAGE', 'JAMBES', 'POSÉ'];
    const dxs = [-218, -110, 0, 110, 218];
    return labels.map((label, idx) => ({
      idx,
      label,
      dx: dxs[idx],
      ...arcPoint(dxs[idx], 526),
    }));
  }, [isHop, hasEntryBurn, isSpaceRtls]);

  // Active arc progress endpoint along R = 526 from dx = -290 to +290
  const arcLeft = arcPoint(-290, 526);
  const arcRight = arcPoint(290, 526);
  const activeDx = -218 + (Math.max(0, Math.min(4, milestoneIdx)) / 4) * 436;
  const arcActiveEnd = arcPoint(activeDx, 526);

  const activeFdirBadges = useMemo(() => {
    if (!frame || frame.fsw.fdir === 0) return [];
    return FDIR_BADGES.filter((b) => (frame.fsw.fdir & b.bit) !== 0);
  }, [frame]);

  const activeCamLabel = CAMERA_OPTIONS.find((c) => c.id === cameraMode)?.label ?? 'Caméra';
  const allProfiles = useMemo(() => [...BUILTIN_PROFILES, ...customProfiles], [customProfiles]);

  const showStartCta = !isPlaying && (!outcome || (isReplay && currentIdx > 0 && currentIdx < frames.length - 1));
  const showFinishedCta = !isPlaying && outcome !== null && (!isReplay || currentIdx >= frames.length - 2);

  const calloutAccentBorder =
    callout?.tone === 'ok'
      ? 'border-l-status-ok'
      : callout?.tone === 'danger'
        ? 'border-l-status-danger'
        : callout?.tone === 'warn'
          ? 'border-l-status-warn'
          : 'border-l-accent';

  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {/* ===================== TOP MINIMAL BROADCAST CONTROLS ===================== */}
      <div className="absolute top-3 right-3 left-3 flex flex-wrap items-start justify-between gap-2 sm:top-3.5 sm:right-4 sm:left-4">
        {/* Top-left: Mission Selector */}
        <div className="pointer-events-auto relative">
          <button
            type="button"
            onClick={() => {
              setMissionMenuOpen((v) => !v);
              setCamMenuOpen(false);
              setEventMenuOpen(false);
            }}
            className="flex h-9 items-center gap-2.5 rounded-lg border border-white/12 bg-black/95 px-3 text-left transition-colors hover:border-white/25 hover:bg-[#09090b]"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                wsConnected && !isReplay
                  ? 'bg-status-ok'
                  : isReplay
                    ? 'bg-accent'
                    : 'bg-text-muted'
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[9.5px] font-semibold tracking-[0.12em] text-slate-400 uppercase">
                  {isHop ? 'HOPPER-01' : 'B1096'} · {site === 'asds' ? 'ASDS-01' : 'LZ-1'}
                </span>
                <span className="rounded bg-white/10 px-1 py-0.5 font-mono text-[8.5px] text-slate-200 uppercase">
                  {mission.profile === 'orbital' ? mission.burnProfile : 'VTVL'}
                </span>
              </div>
              <div className="max-w-[220px] truncate text-[12px] font-semibold text-white sm:max-w-[280px]">
                {mission.name}
              </div>
            </div>
            <ChevronDown size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
          </button>

          {missionMenuOpen && (
            <div className="absolute top-11 left-0 z-40 w-[320px] overflow-hidden rounded-xl border border-white/15 bg-black/98 shadow-2xl">
              <div className="flex items-center justify-between border-b border-border-default px-3 py-2">
                <span className="text-[10.5px] font-semibold tracking-wider text-text-muted uppercase">
                  Missions disponibles
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setMissionMenuOpen(false);
                    onOpenStudio();
                  }}
                  className="flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                >
                  <SlidersHorizontal size={11} />
                  <span>Mission Studio</span>
                </button>
              </div>
              <div className="max-h-[340px] divide-y divide-border-subtle overflow-y-auto p-1">
                {allProfiles.map((p) => {
                  const sel = p.id === mission.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setMissionMenuOpen(false);
                        onSelectMission(p, wsConnected);
                      }}
                      className={`w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
                        sel ? 'bg-accent-muted' : 'hover:bg-hover'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] font-semibold text-text-primary">{p.name}</span>
                        <span className="shrink-0 font-mono text-[9.5px] text-text-muted uppercase">
                          {p.site === 'asds' && !p.hop ? 'ASDS' : 'LZ-1'} · {p.burnProfile}
                        </span>
                      </div>
                      <div className="mt-0.5 line-clamp-1 text-[11px] text-text-secondary">{p.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Top-right: Camera, Live Faults, Audio, Engineer Switch */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setCamMenuOpen((v) => !v);
                setMissionMenuOpen(false);
                setEventMenuOpen(false);
              }}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-black/95 px-2.5 text-[12px] font-medium text-white transition-colors hover:border-white/25 hover:bg-[#09090b]"
            >
              <Camera size={13} className="text-accent" aria-hidden="true" />
              <span className="hidden sm:inline">{activeCamLabel}</span>
              <ChevronDown size={12} className="text-slate-400" aria-hidden="true" />
            </button>
            {camMenuOpen && (
              <div className="absolute top-11 right-0 z-40 w-[184px] overflow-hidden rounded-lg border border-white/15 bg-black/98 p-1 shadow-2xl">
                {CAMERA_OPTIONS.map((c, idx) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onCameraChange(c.id);
                      setCamMenuOpen(false);
                    }}
                    className={`flex h-7 w-full items-center justify-between rounded px-2 text-left text-[12px] transition-colors ${
                      cameraMode === c.id
                        ? 'bg-accent text-accent-fg font-medium'
                        : 'text-text-secondary hover:bg-hover hover:text-text-primary'
                    }`}
                  >
                    <span>{c.label}</span>
                    <span className="font-mono text-[10px] opacity-65">{idx + 1}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              disabled={!canInject}
              title={canInject ? 'Déclencher un imprévu en vol' : 'Disponible pendant un vol SIL en direct'}
              onClick={() => {
                setEventMenuOpen((v) => !v);
                setCamMenuOpen(false);
                setMissionMenuOpen(false);
              }}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-black/95 px-2.5 text-[12px] font-medium text-white transition-colors hover:border-status-warn/50 hover:bg-[#09090b] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Zap size={13} className="text-status-warn" aria-hidden="true" />
              <span className="hidden md:inline">Aléas Vol</span>
            </button>
            {eventMenuOpen && canInject && (
              <div className="absolute top-11 right-0 z-40 w-[210px] space-y-1 rounded-lg border border-white/15 bg-black/98 p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    onInjectGust();
                    setEventMenuOpen(false);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12px] text-text-primary hover:bg-hover"
                >
                  <Wind size={13} className="text-status-warn" />
                  <span>Rafale +{mission.gustAmp} m/s</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onInjectEngineOut();
                    setEventMenuOpen(false);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12px] text-text-primary hover:bg-hover"
                >
                  <Flame size={13} className="text-status-danger" />
                  <span>Panne Moteur Externe</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onInjectGnss();
                    setEventMenuOpen(false);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12px] text-text-primary hover:bg-hover"
                >
                  <Radio size={13} className="text-status-danger" />
                  <span>Coupure GPS ({mission.gnssDropoutDuration} s)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onInjectDivert();
                    setEventMenuOpen(false);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12px] text-text-primary hover:bg-hover"
                >
                  <Target size={13} className="text-accent" />
                  <span>Déport Cible +22 m</span>
                </button>
              </div>
            )}
          </div>

          {onTogglePip && (
            <button
              type="button"
              onClick={onTogglePip}
              title="Double Caméra Picture-in-Picture (P)"
              className={`flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
                pipEnabled
                  ? 'border-accent bg-accent/20 text-white'
                  : 'border-white/12 bg-black/95 text-slate-200 hover:border-white/25 hover:bg-[#09090b]'
              }`}
            >
              <PictureInPicture2 size={13} className="text-accent" aria-hidden="true" />
              <span className="hidden lg:inline">PiP</span>
            </button>
          )}

          <div className="flex h-9 items-center gap-1 rounded-lg border border-white/12 bg-black/95 px-2">
            <button
              type="button"
              onClick={onToggleAudio}
              title={audioOn ? 'Couper le son moteur (M)' : 'Activer le son moteur (M)'}
              aria-label={audioOn ? 'Couper audio' : 'Activer audio'}
              className={`flex h-7 w-7 items-center justify-center rounded transition-colors ${
                audioOn ? 'text-accent' : 'text-slate-300 hover:text-white'
              }`}
            >
              {audioOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
            </button>
            {audioOn && (
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={audioVolume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                aria-label="Volume audio"
                className="pro-range hidden w-14 sm:block"
              />
            )}
          </div>

          <button
            type="button"
            onClick={onSwitchToEngineer}
            title="Afficher les Détails GNC complets (W)"
            className="flex h-9 items-center gap-1.5 rounded-lg border border-white/16 bg-black/95 px-3 text-[12px] font-semibold text-white transition-colors hover:border-accent hover:bg-[#09090b]"
          >
            <Wrench size={13} className="text-accent" aria-hidden="true" />
            <span>Détails GNC</span>
          </button>
        </div>
      </div>

      {/* ===================== BOTTOM-LEFT FLIGHT CALLOUTS, ALERTS & CTA (ZERO CENTER OVERLAY!) ===================== */}
      <div className="absolute bottom-[132px] left-3 flex max-w-[390px] flex-col items-start gap-2 sm:left-4">
        {/* Active FDIR Broadcast Badges */}
        {activeFdirBadges.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {activeFdirBadges.map((b) => (
              <span
                key={b.bit}
                className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[9.5px] font-semibold tracking-wider backdrop-blur-md ${
                  b.severity === 'danger'
                    ? 'border-status-danger/55 bg-status-danger/20 text-status-danger'
                    : 'border-status-warn/50 bg-status-warn/18 text-status-warn'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    b.severity === 'danger' ? 'bg-status-danger' : 'bg-status-warn'
                  }`}
                />
                {b.label}
              </span>
            ))}
          </div>
        )}

        {/* Live Flight Callout Card (pure deep black, docked bottom-left) */}
        {callout && (
          <div
            className={`rounded-r-md border border-white/12 border-l-[3px] ${calloutAccentBorder} bg-black/96 px-3 py-2 text-left shadow-xl`}
          >
            <div className="font-mono text-[10.5px] font-semibold tracking-[0.08em] text-white uppercase">
              {callout.title}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-300">{callout.subtitle}</div>
          </div>
        )}

        {/* Start / Replay CTA Buttons (cleanly docked bottom-left) */}
        {(showStartCta || showFinishedCta) && (
          <div className="pointer-events-auto flex flex-wrap items-center gap-2 pt-0.5">
            {showStartCta && (
              <button
                type="button"
                onClick={wsConnected ? onStartLive : onTogglePlay}
                className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-semibold text-accent-fg shadow-lg transition-colors hover:bg-accent-hover"
              >
                <Play size={12} fill="currentColor" aria-hidden="true" />
                <span>{wsConnected ? 'Lancer le vol en direct' : 'Démarrer le vol 3D'}</span>
              </button>
            )}
            {showFinishedCta && (
              <button
                type="button"
                onClick={onStartLive}
                className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-semibold text-accent-fg shadow-lg transition-colors hover:bg-accent-hover"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{wsConnected ? 'Relancer un vol SIL' : 'Rejouer le vol'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* ===================== AUTHENTIC SPACEX FLUSH BOTTOM BROADCAST HUD ===================== */}
      <div className="pointer-events-none absolute right-0 bottom-0 left-0 flex items-end justify-between">
        {/* 1. LEFT CHAMFERED WING: Twin SpaceX Dials (SPEED + ALTITUDE) */}
        <div className="pointer-events-auto relative h-[118px] w-[228px] shrink-0 sm:w-[258px] lg:w-[278px]">
          {/* Chamfered SpaceX trapezoid silhouette + razor-sharp 1px broadcast hairline */}
          <svg
            viewBox="0 0 280 118"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="spx-wing-l" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#050507" stopOpacity="0.98" />
                <stop offset="100%" stopColor="#000000" stopOpacity="1" />
              </linearGradient>
            </defs>
            <polygon points="0,0 236,0 280,118 0,118" fill="url(#spx-wing-l)" />
            <polyline
              points="0,0.75 236,0.75 279.5,118"
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1.2"
            />
          </svg>

          <div className="relative flex h-full flex-col justify-between pt-2.5 pr-9 pb-2 pl-3 sm:pr-11 sm:pl-4">
            <div className="flex items-center justify-around gap-1.5">
              <SpaceXDial
                label="VITESSE"
                valueText={speedDisplay}
                unit={speedUnit}
                bottomTag={`M ${frame ? frame.truth.mach.toFixed(2) : '0.00'}`}
                fraction={speedMs / speedMaxRef}
              />
              <SpaceXDial
                label="ALTITUDE"
                valueText={aglDisplay}
                unit={aglUnit}
                bottomTag={`PAD ${padDist.toFixed(0)}M`}
                fraction={aglM / Math.max(400, mission.initAltM)}
              />
            </div>
            <div className="text-center font-sans text-[9px] font-semibold tracking-[0.2em] text-slate-400 uppercase">
              TÉLÉMÉTRIE {isHop ? 'HOPPER' : 'BOOSTER'}
            </div>
          </div>
        </div>

        {/* 2. CENTER SWEEPING SPACEX CURVED HORIZON DOME */}
        <div className="pointer-events-auto relative mx-auto hidden h-[132px] w-full max-w-[680px] flex-1 md:block">
          <svg
            viewBox="0 0 680 132"
            preserveAspectRatio="xMidYMax meet"
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-label="Frise orbitale de mission SpaceX"
          >
            <defs>
              <linearGradient id="spx-dome-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#060608" stopOpacity="0.98" />
                <stop offset="50%" stopColor="#020203" stopOpacity="0.99" />
                <stop offset="100%" stopColor="#000000" stopOpacity="1" />
              </linearGradient>
            </defs>

            {/* Outer pure dark-black curved dome meeting the bottom edge flush */}
            <path
              d="M 0 132 A 542 542 0 0 1 680 132 Z"
              fill="url(#spx-dome-fill)"
            />
            <path
              d="M 0 132 A 542 542 0 0 1 680 132"
              fill="none"
              stroke="rgba(255,255,255,0.14)"
              strokeWidth="1"
            />

            {/* Curved SpaceX Orbital Milestone Track */}
            <path
              d={`M ${arcLeft.x.toFixed(1)} ${arcLeft.y.toFixed(1)} A 526 526 0 0 1 ${arcRight.x.toFixed(1)} ${arcRight.y.toFixed(1)}`}
              fill="none"
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="1.5"
            />

            {/* Illuminated Completed Progress Arc */}
            <path
              d={`M ${arcLeft.x.toFixed(1)} ${arcLeft.y.toFixed(1)} A 526 526 0 0 1 ${arcActiveEnd.x.toFixed(1)} ${arcActiveEnd.y.toFixed(1)}`}
              fill="none"
              stroke="#ffffff"
              strokeWidth="2.2"
            />

            {/* 5 Milestones Plotted Along the Curved Arc */}
            {milestones.map((ms) => {
              const isDone = milestoneIdx > ms.idx + 0.15;
              const isCurrent = Math.abs(milestoneIdx - ms.idx) <= 0.55;
              return (
                <g key={ms.label}>
                  {isCurrent && (
                    <circle
                      cx={ms.x}
                      cy={ms.y}
                      r="6.2"
                      fill="#000000"
                      stroke="#ffffff"
                      strokeWidth="1.8"
                    />
                  )}
                  <circle
                    cx={ms.x}
                    cy={ms.y}
                    r={isCurrent ? 2.4 : isDone ? 3.2 : 2.8}
                    fill={isCurrent || isDone ? '#ffffff' : '#000000'}
                    stroke={isCurrent || isDone ? '#ffffff' : 'rgba(255,255,255,0.45)'}
                    strokeWidth="1.3"
                  />
                  <text
                    x={ms.x}
                    y={ms.y + 16}
                    textAnchor="middle"
                    transform={`rotate(${(ms.angleDeg * 0.72).toFixed(1)} ${ms.x.toFixed(1)} ${(ms.y + 16).toFixed(1)})`}
                    fill={isCurrent ? '#ffffff' : isDone ? 'rgba(226,232,240,0.82)' : 'rgba(148,163,184,0.58)'}
                    fontSize="8.3"
                    fontWeight={isCurrent ? '700' : '500'}
                    letterSpacing="0.9"
                    className="font-sans"
                  >
                    {ms.label}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Center Hero Clock, Mission Subtitle, Inline Playback & Replay Scrubber */}
          <div className="relative flex h-full flex-col items-center justify-end px-14 pb-2">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={onTogglePlay}
                title="Lecture / Pause (Espace)"
                aria-label={isPlaying ? 'Pause' : 'Lecture'}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-white/6 text-white transition-colors hover:border-white/35 hover:bg-white/15"
              >
                {isPlaying ? <Pause size={12} /> : <Play size={12} />}
              </button>

              <div className="text-center font-mono tabular-nums">
                <div className="text-[24px] leading-none font-semibold tracking-[0.06em] text-white lg:text-[27px]">
                  {formatMissionClock(frame?.t ?? 0)}
                </div>
                <div className="mt-1 flex items-center justify-center gap-1.5 text-[9.5px] font-medium tracking-[0.18em] text-slate-300 uppercase">
                  <span className="max-w-[210px] truncate">{mission.name.split('—')[0].trim()}</span>
                  <span className="text-slate-500">·</span>
                  <span className="text-slate-400">
                    {isReplay ? 'REPLAY' : 'LIVE 400 HZ'} · {frame?.fsw.guidance ?? mission.guidance.toUpperCase()}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const next = speed === 1 ? 0.5 : speed === 0.5 ? 2 : 1;
                    onSpeedChange(next);
                  }}
                  title="Vitesse de lecture"
                  className="h-7 min-w-[34px] rounded-full border border-white/15 bg-white/6 px-1.5 font-mono text-[10px] tabular-nums text-slate-200 transition-colors hover:border-white/35 hover:bg-white/15"
                >
                  {speed}×
                </button>
                <button
                  type="button"
                  onClick={onStartLive}
                  title={wsConnected ? 'Nouveau vol SIL (R)' : 'Redémarrer le replay (R)'}
                  aria-label="Relancer le vol"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-white/6 text-slate-200 transition-colors hover:border-white/35 hover:bg-white/15"
                >
                  <RotateCcw size={11} />
                </button>
              </div>
            </div>

            {/* Ultra-slim replay scrubber docked cleanly inside the bottom of the dome */}
            {frames.length > 1 && (
              <div className="relative mt-1.5 flex w-full max-w-[360px] items-center">
                <input
                  type="range"
                  min={0}
                  max={frames.length - 1}
                  value={Math.min(currentIdx, frames.length - 1)}
                  onChange={(e) => onSeek(Number(e.target.value))}
                  aria-label="Curseur temporel du vol"
                  className="pro-range w-full"
                />
                {markers.map((m) => {
                  const pct = (m.index / Math.max(1, frames.length - 1)) * 100;
                  const dotColor =
                    m.kind === 'fault'
                      ? 'bg-status-danger'
                      : m.kind === 'touchdown'
                        ? 'bg-status-ok'
                        : m.kind === 'ignition'
                          ? 'bg-status-warn'
                          : 'bg-accent';
                  return (
                    <button
                      key={`${m.kind}-${m.index}`}
                      type="button"
                      onClick={() => onSeek(m.index)}
                      style={{ left: `${pct}%` }}
                      title={`${m.label} (T+${m.t.toFixed(1)}s)`}
                      className="absolute -bottom-1 -translate-x-1/2 p-0.5"
                    >
                      <span className={`block h-1.5 w-1.5 rounded-full ${dotColor}`} />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 3. RIGHT MIRROR-CHAMFERED WING: Octaweb 9-Engine Cluster + LOX/RP-1 + G/Tilt/Swell */}
        <div className="pointer-events-auto relative h-[118px] w-[290px] shrink-0 sm:w-[320px] lg:w-[356px]">
          <svg
            viewBox="0 0 356 118"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="spx-wing-r" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#050507" stopOpacity="0.98" />
                <stop offset="100%" stopColor="#000000" stopOpacity="1" />
              </linearGradient>
            </defs>
            <polygon points="44,0 356,0 356,118 0,118" fill="url(#spx-wing-r)" />
            <polyline
              points="0.5,118 44,0.75 356,0.75"
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1.2"
            />
          </svg>

          <div className="relative flex h-full flex-col justify-between pt-2.5 pr-3.5 pb-2 pl-10 sm:pl-12">
            <div className="flex items-center justify-between gap-3">
              {/* Octaweb 9-engine cluster */}
              <OctawebIndicator
                numEngines={vehicle.num_engines ?? (mission.profile === 'orbital' ? 9 : 1)}
                engMask={frame?.truth.eng_mask ?? (frame && frame.truth.throttle > 0.02 ? 1 : 0)}
                failMask={frame?.truth.fail_mask ?? 0}
                throttle={frame?.truth.throttle ?? 0}
                teaTeb={frame?.truth.tea_teb ?? 0}
              />

              {/* LOX / RP-1 bars + compact G / Tilt / Swell */}
              <div className="min-w-0 flex-1 space-y-1.5">
                <div>
                  <div className="mb-0.5 flex items-center justify-between font-mono text-[9.5px] tabular-nums">
                    <span className="font-semibold tracking-wider text-slate-300">LOX</span>
                    <span className="text-white">
                      {loxPct.toFixed(0)}% · {Math.round(loxKg)} kg
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/14">
                    <div
                      className={`h-full transition-all duration-100 ${
                        loxPct < 10 ? 'bg-status-danger' : loxPct < 22 ? 'bg-status-warn' : 'bg-sky-400'
                      }`}
                      style={{ width: `${loxPct}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-0.5 flex items-center justify-between font-mono text-[9.5px] tabular-nums">
                    <span className="font-semibold tracking-wider text-slate-300">RP-1</span>
                    <span className="text-white">
                      {rp1Pct.toFixed(0)}% · {Math.round(rp1Kg)} kg
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/14">
                    <div
                      className={`h-full transition-all duration-100 ${
                        rp1Pct < 10 ? 'bg-status-danger' : rp1Pct < 22 ? 'bg-status-warn' : 'bg-amber-400'
                      }`}
                      style={{ width: `${rp1Pct}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-white/10 pt-1 font-mono text-[9.5px] tabular-nums text-slate-300">
                  <span>
                    <span className="text-slate-500">G </span>
                    <strong className="font-semibold text-white">{frame ? frame.truth.g_load.toFixed(1) : '1.0'}</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">TILT </span>
                    <strong className="font-semibold text-white">{frame ? frame.truth.tilt_deg.toFixed(1) : '0.0'}°</strong>
                  </span>
                  <span>
                    <span className="text-slate-500">VENT </span>
                    <strong className="font-semibold text-white">
                      {frame ? Math.hypot(frame.truth.wind[0], frame.truth.wind[1]).toFixed(0) : '0'}m/s
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            <div className="text-center font-sans text-[9px] font-semibold tracking-[0.2em] text-slate-400 uppercase">
              PROPULSION · {site === 'asds' ? 'ASDS-01' : 'LZ-1'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
