import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Camera,
  ChevronDown,
  Command,
  Compass,
  Crosshair,
  Download,
  Eye,
  FileSpreadsheet,
  Flame,
  GitCompareArrows,
  Grid,
  Grid3X3,
  HelpCircle,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  PictureInPicture2,
  Play,
  Radar,
  Radio,
  Repeat,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sun,
  Sunset,
  Target,
  TrendingDown,
  Tv,
  Video,
  Volume2,
  VolumeX,
  Wind,
  Wrench,
  X,
  ZapOff,
} from 'lucide-react';
import {
  CameraMode,
  CompareData,
  EventEntry,
  FlightBundle,
  FlightOutcome,
  LandingSite,
  MissionProfile,
  MonteCarloData,
  QualityPreset,
  SkyPreset,
  TelemetryFrame,
  TradeStudyData,
  UiMode,
  Vec3Tuple,
  VehicleMeta,
} from './types';
import {
  BUILTIN_PROFILES,
  DEFAULT_MISSION,
  missionToWsPayload,
  normalizeMissionProfile,
} from './state/missionProfiles';
import { useAppPreferences } from './state/useAppPreferences';
import { PlaybackEngineState, RocketScene } from './scene/RocketScene';
import { TelemetryPlots } from './telemetry/TelemetryPlots';
import { TacticalRadar } from './telemetry/TacticalRadar';
import { AdvancedAnalytics } from './telemetry/AdvancedAnalytics';
import { TradeStudyPanel } from './telemetry/TradeStudyPanel';
import { GlideSlopeChart } from './telemetry/GlideSlopeChart';
import { PhaseSpaceAndLegs } from './telemetry/PhaseSpaceAndLegs';
import { QualificationCard } from './telemetry/QualificationCard';
import { MonteCarloPanel } from './telemetry/MonteCarloPanel';
import { ComparePanel } from './telemetry/ComparePanel';
import { FlightInstruments } from './components/FlightInstruments';
import { MissionTimeline } from './components/MissionTimeline';
import { WebcastHud } from './components/WebcastHud';
import { CommandItem, CommandPalette } from './components/CommandPalette';
import { MissionStudioModal, StudioTab } from './components/MissionStudioModal';
import { SettingsModal } from './components/SettingsModal';
import { InstallModal } from './components/InstallModal';
import { RocketAudioEngine } from './utils/audioEngine';
import { sampleFramesAtTime } from './utils/frameInterpolation';
import {
  CanvasVideoRecorder,
  captureCanvasPng,
  exportFlightJson,
  exportTelemetryCsv,
  extractTimelineMarkers,
} from './utils/mediaExport';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DEFAULT_VEHICLE: VehicleMeta = {
  name: 'orbital_booster',
  dry_mass_kg: 25000,
  initial_propellant_kg: 9200,
  propellant_capacity_kg: 14000,
  height_m: 42,
  diameter_m: 3.7,
  num_engines: 9,
  has_grid_fins: true,
  tvc_max_angle_deg: 8,
  leg_span_radius_m: 7.8,
  leg_touchdown_z_m: -3.0,
  leg_crush_force_n: 360000,
  leg_max_stroke_m: 1.05,
  max_thrust_vac_n: 850000,
  min_throttle: 0.45,
  isp_vac_s: 311,
  isp_sl_s: 282,
};

const FDIR_FLAGS: Array<{ bit: number; label: string; tone: 'warn' | 'danger' | 'accent' }> = [
  { bit: 1 << 0, label: 'GNSS LOST', tone: 'warn' },
  { bit: 1 << 1, label: 'HIGH TILT', tone: 'danger' },
  { bit: 1 << 2, label: 'LOW PROP', tone: 'warn' },
  { bit: 1 << 3, label: 'LCVX FB', tone: 'accent' },
  { bit: 1 << 4, label: 'RADAR LOST', tone: 'warn' },
  { bit: 1 << 5, label: 'THRUST DEG', tone: 'warn' },
  { bit: 1 << 6, label: 'ENGINE-OUT', tone: 'danger' },
  { bit: 1 << 7, label: 'ESKF NIS', tone: 'warn' },
  { bit: 1 << 8, label: 'OFFSHORE', tone: 'danger' },
  { bit: 1 << 9, label: 'THERMAL WARN', tone: 'warn' },
  { bit: 1 << 10, label: 'FLEX HIGH', tone: 'warn' },
  { bit: 1 << 11, label: 'IMU TMR FAULT', tone: 'warn' },
  { bit: 1 << 12, label: 'FTCS FIN JAM', tone: 'warn' },
  { bit: 1 << 13, label: 'HYD LOW', tone: 'danger' },
];

function nowClock(): string {
  return new Date().toTimeString().slice(0, 8);
}

function findShowcaseFrameIndex(frames: TelemetryFrame[]): number {
  if (frames.length < 10) return 0;
  const idx = frames.findIndex((f) => f.truth.throttle > 0.3 && f.truth.agl < 220 && f.truth.agl > 45);
  return idx >= 0 ? idx : Math.floor(frames.length * 0.65);
}

export const App: React.FC = () => {
  const {
    prefs,
    setPrefs,
    resetPreferences,
    customProfiles,
    saveCustomProfile,
    deleteCustomProfile,
  } = useAppPreferences();

  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderNowRef = useRef<(() => void) | undefined>(undefined);
  const audioRef = useRef<RocketAudioEngine | null>(null);
  const recorderRef = useRef<CanvasVideoRecorder | null>(null);
  const eventCounterRef = useRef(1);

  // Refs avoiding WS teardown / stale closures
  const hudRefreshHzRef = useRef<number>(prefs.sil.hudRefreshHz);
  const isReplayRef = useRef<boolean>(false);

  // Zero-rerender 60-144 FPS WebGL animation refs
  const smoothFrameRef = useRef<TelemetryFrame | null>(null);
  const liveHistoryRef = useRef<TelemetryFrame[]>([]);
  const lastLiveHudFlushRef = useRef(0);
  const activeFlightIdRef = useRef<number>(-1);
  const lastClockSentMsRef = useRef<number>(0);
  const pendingOutcomeRef = useRef<{ outcome: FlightOutcome; endTime: number } | null>(null);
  const playbackRef = useRef<PlaybackEngineState>({
    isReplay: false,
    isPlaying: false,
    speed: 1.0,
    replayFrames: [],
    replayTime: 0,
    liveQueue: [],
    liveRenderTime: 0,
    liveClockStarted: false,
    liveEnded: false,
  });

  const handleCanvasReady = useCallback((el: HTMLCanvasElement, renderNow: () => void) => {
    canvasRef.current = el;
    renderNowRef.current = renderNow;
  }, []);

  // Connection & PWA state
  const [wsConnected, setWsConnected] = useState(false);
  const [wsAttempt, setWsAttempt] = useState(0);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);

  // Dual UI Mode: Engineer GNC Control Room by default on open, optional switch to Webcast SpaceX
  const [uiMode, setUiMode] = useState<UiMode>('engineer');

  // Mission & Simulation State
  const [mission, setMission] = useState<MissionProfile>(DEFAULT_MISSION);
  const [speed, setSpeed] = useState<number>(prefs.simulation.defaultSpeed);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isReplay, setIsReplay] = useState(false);
  const [vehicle, setVehicle] = useState<VehicleMeta>(DEFAULT_VEHICLE);
  const [targetPad, setTargetPad] = useState<Vec3Tuple>([0, 0, 0]);
  const [history, setHistory] = useState<TelemetryFrame[]>([]);
  const [liveIdx, setLiveIdx] = useState(0);
  const [replayFrames, setReplayFrames] = useState<TelemetryFrame[]>([]);
  const [replayIdx, setReplayIdx] = useState(0);
  const [outcome, setOutcome] = useState<FlightOutcome | null>(null);

  // 3D Viewport Visual Settings
  const [cameraMode, setCameraMode] = useState<CameraMode>(prefs.simulation.defaultCamera);
  const [padZoom, setPadZoom] = useState(1.0);
  const [pipEnabled, setPipEnabled] = useState(false);
  const [pipCameraMode, setPipCameraMode] = useState<Exclude<CameraMode, 'director' | 'free'>>('onboard');
  const [notchEnabled, setNotchEnabled] = useState(true);
  const [site, setSite] = useState<LandingSite>(DEFAULT_MISSION.site);
  const [sky, setSky] = useState<SkyPreset>(prefs.simulation.defaultSky);
  const [quality, setQuality] = useState<QualityPreset>(prefs.simulation.defaultQuality);
  const [showEngineering, setShowEngineering] = useState(false);
  const [showGhostEskf, setShowGhostEskf] = useState(false);
  const [showVectors, setShowVectors] = useState(false);
  const [showMcBundle, setShowMcBundle] = useState(false);

  // Panels, Modals, Startup Prompt & Diagnostics
  const [showWelcomeCta, setShowWelcomeCta] = useState<boolean>(prefs.simulation.showStartupPrompt);
  const [studioInitialTab, setStudioInitialTab] = useState<StudioTab>('profiles');
  const [gpuRenderer, setGpuRenderer] = useState<string>('');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [mobileLeftOpen, setMobileLeftOpen] = useState(false);
  const [mobileRightOpen, setMobileRightOpen] = useState(false);
  const [cinemaMode, setCinemaMode] = useState(false);
  const [rightTab, setRightTab] = useState<'telemetry' | 'profile' | 'montecarlo' | 'compare' | 'trade'>('telemetry');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [fpsStats, setFpsStats] = useState<{ fps: number; ms: number }>({ fps: 60, ms: 16.6 });

  // Audio & Capture
  const [audioOn, setAudioOn] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recElapsedS, setRecElapsedS] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Monte-Carlo, Compare, Errors, Logs
  const [mcData, setMcData] = useState<MonteCarloData | null>(null);
  const [mcLoading, setMcLoading] = useState(false);
  const [selectedMcRunId, setSelectedMcRunId] = useState<number | null>(null);

  const [compareData, setCompareData] = useState<CompareData | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [showCompareOverlay, setShowCompareOverlay] = useState(true);
  const [compareActiveSide, setCompareActiveSide] = useState<'lcvx' | 'zemzev'>('lcvx');

  const [tradeData, setTradeData] = useState<TradeStudyData | null>(null);
  const [tradeLoading, setTradeLoading] = useState(false);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [eventLog, setEventLog] = useState<EventEntry[]>([
    { id: 0, timeLabel: nowClock(), level: 'info', text: 'Control Room SIL v4 (6-DoF · 1-3-1 · ASDS) prêt.' },
  ]);

  useEffect(() => {
    hudRefreshHzRef.current = prefs.sil.hudRefreshHz;
  }, [prefs.sil.hudRefreshHz]);

  useEffect(() => {
    isReplayRef.current = isReplay;
  }, [isReplay]);

  const pushEvent = useCallback((text: string, level: EventEntry['level'] = 'info', simTime?: number) => {
    const id = eventCounterRef.current++;
    setEventLog((prev) => [{ id, timeLabel: nowClock(), simTime, level, text }, ...prev].slice(0, 18));
  }, []);

  const commitOutcome = useCallback(
    (out: FlightOutcome, simTime?: number) => {
      setOutcome(out);
      pushEvent(
        out.success
          ? `PASS — Posé à ${out.pos_error_m.toFixed(2)} m (Vz=${out.vz_touchdown_m_s.toFixed(2)} m/s)`
          : `FAIL (${out.failure_reason}) — err=${out.pos_error_m.toFixed(2)} m`,
        out.success ? 'ok' : 'danger',
        simTime
      );
    },
    [pushEvent]
  );

  const handleFpsSample = useCallback((fps: number, ms: number) => {
    setFpsStats({ fps, ms });
  }, []);

  // Init audio & recorder
  useEffect(() => {
    audioRef.current = new RocketAudioEngine();
    audioRef.current.setVolume(prefs.audioVolume / 100);
    audioRef.current.setMix(
      prefs.audioMix.engine / 100,
      prefs.audioMix.aero / 100,
      prefs.audioMix.rcs / 100
    );
    recorderRef.current = new CanvasVideoRecorder();
    return () => {
      audioRef.current?.dispose();
      recorderRef.current?.stop();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live audio volume & 3-channel mix sync
  useEffect(() => {
    audioRef.current?.setVolume(prefs.audioVolume / 100);
    audioRef.current?.setMix(
      prefs.audioMix.engine / 100,
      prefs.audioMix.aero / 100,
      prefs.audioMix.rcs / 100
    );
  }, [prefs.audioVolume, prefs.audioMix.engine, prefs.audioMix.aero, prefs.audioMix.rcs]);

  // Keep landing site & notch filter aligned with mission profile
  const updateMissionProfile = useCallback((next: MissionProfile) => {
    const norm = normalizeMissionProfile(next);
    setMission(norm);
    setNotchEnabled(norm.enableNotchFilter ?? true);
    const nextSite: LandingSite = norm.hop ? 'lz1' : norm.site;
    setSite(nextSite);
  }, []);

  // PWA install prompt & standalone detection
  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsStandalone(standalone);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
      setInstallModalOpen(false);
      pushEvent('Web App installée sur votre appareil.', 'ok');
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [pushEvent]);

  const handleTriggerNativeInstall = useCallback(async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const res = await installPrompt.userChoice;
    if (res.outcome === 'accepted') {
      setInstallPrompt(null);
      setInstallModalOpen(false);
    }
  }, [installPrompt]);

  const setReplayPosition = useCallback((frames: TelemetryFrame[], idx: number, playing: boolean) => {
    const clamped = Math.max(0, Math.min(Math.max(0, frames.length - 1), idx));
    const fr = frames[clamped] || null;
    playbackRef.current.isReplay = true;
    playbackRef.current.replayFrames = frames;
    playbackRef.current.replayTime = fr ? fr.t : 0;
    playbackRef.current.isPlaying = playing;
    smoothFrameRef.current = fr;
    setReplayIdx(clamped);
    setIsPlaying(playing);
  }, []);

  const loadFlightBundle = useCallback(
    (bundle: FlightBundle, label: string, startPausedAtShowcase = false) => {
      if (!bundle.frames || bundle.frames.length === 0) return;
      activeFlightIdRef.current = -1;
      pendingOutcomeRef.current = null;
      setVehicle(bundle.vehicle);
      setTargetPad(bundle.target_pad || [0, 0, 0]);
      if (bundle.vehicle.name === 'vtvl_hopper') {
        setSite('lz1');
      } else {
        setSite('asds');
      }
      setReplayFrames(bundle.frames);
      setOutcome(bundle.outcome || null);
      setIsReplay(true);
      const startIdx = startPausedAtShowcase ? findShowcaseFrameIndex(bundle.frames) : 0;
      setReplayPosition(bundle.frames, startIdx, !startPausedAtShowcase);
      pushEvent(
        `${label} chargé (${bundle.frames.length} trames${
          bundle.outcome ? `, err=${bundle.outcome.pos_error_m.toFixed(2)} m` : ''
        })`,
        'ok'
      );
    },
    [pushEvent, setReplayPosition]
  );

  const loadDemo = useCallback(
    async (demoKey: 'orbital_lcvx' | 'hopper_hop' | 'mc_100', initial = false) => {
      const map = {
        orbital_lcvx: {
          api: '/api/latest-flight',
          staticPath: '/demos/flight_orbital_lcvx.json',
          label: 'Démo Orbital 1-3-1 LCvx',
        },
        hopper_hop: {
          api: '/api/demo/flight_hopper_hop.json',
          staticPath: '/demos/flight_hopper_hop.json',
          label: 'Démo Hopper 600 m',
        },
        mc_100: {
          api: '/api/latest-mc',
          staticPath: '/demos/mc_orbital_zemzev.json',
          label: 'Campagne Monte-Carlo 100×',
        },
      }[demoKey];

      const fetchJson = async (url: string) => {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      };

      try {
        let data;
        try {
          data = await fetchJson(map.api);
        } catch {
          data = await fetchJson(map.staticPath);
        }
        if (demoKey === 'mc_100') {
          setMcData(data as MonteCarloData);
          if (!initial) {
            setShowMcBundle(true);
            setUiMode('engineer');
            setRightTab('montecarlo');
            pushEvent(`Campagne Monte-Carlo (${data.summary.total_runs}×) chargée.`, 'ok');
          }
        } else {
          if (!initial) setShowWelcomeCta(false);
          if (demoKey === 'orbital_lcvx') updateMissionProfile({ ...BUILTIN_PROFILES[1] });
          else if (demoKey === 'hopper_hop') updateMissionProfile({ ...BUILTIN_PROFILES[7] });
          loadFlightBundle(data as FlightBundle, map.label, initial);
        }
      } catch {
        if (!initial) setErrorBanner(`Impossible de charger ${map.label}.`);
      }
    },
    [loadFlightBundle, pushEvent, updateMissionProfile]
  );

  useEffect(() => {
    void loadDemo('orbital_lcvx', true);
    void loadDemo('mc_100', true);
  }, [loadDemo]);

  // WebSocket bridge to SIL C++20 (NOTE: hudRefreshHz is read from ref so changing HUD Hz NEVER kills the flight!)
  useEffect(() => {
    let closedByCleanup = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(prefs.sil.wsUrl);
    } catch {
      setWsConnected(false);
      return;
    }
    wsRef.current = ws;

    ws.onopen = () => {
      if (closedByCleanup) return;
      setWsConnected(true);
      setErrorBanner(null);
      pushEvent('Liaison SIL C++20 active (Plant 400 Hz / FSW 100 Hz).', 'ok');
    };

    ws.onclose = () => {
      if (closedByCleanup) return;
      setWsConnected(false);
      if (!isReplayRef.current) {
        playbackRef.current.isPlaying = false;
        setIsPlaying(false);
      }
      setMcLoading(false);
      setCompareLoading(false);
      setTradeLoading(false);
    };

    ws.onerror = () => {};

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'init_ack') {
          activeFlightIdRef.current = typeof msg.flight_id === 'number' ? msg.flight_id : -1;
          pendingOutcomeRef.current = null;
          lastClockSentMsRef.current = 0;
          setVehicle(msg.vehicle);
          setTargetPad(msg.target_pad);
          liveHistoryRef.current = [];
          lastLiveHudFlushRef.current = 0;
          playbackRef.current.isReplay = false;
          playbackRef.current.isPlaying = true;
          playbackRef.current.liveQueue = [];
          playbackRef.current.liveRenderTime = 0;
          playbackRef.current.liveClockStarted = false;
          playbackRef.current.liveEnded = false;
          smoothFrameRef.current = null;
          setHistory([]);
          setLiveIdx(0);
          setOutcome(null);
          setIsReplay(false);
          setIsPlaying(true);
          setErrorBanner(null);
          // Immediately activate ws_bridge render-clock backpressure from t = 0
          if (activeFlightIdRef.current >= 0 && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'client_clock', flight_id: activeFlightIdRef.current, t: 0 }));
          }
          pushEvent(
            `Vol SIL démarré (${msg.vehicle.name} · ${msg.vehicle.initial_propellant_kg.toFixed(0)} kg · ${msg.guidance})`,
            'info'
          );
        } else if (msg.type === 'frame') {
          // Strict session guard: drop any stale frame from a previous/aborted run!
          if (typeof msg.flight_id === 'number' && msg.flight_id !== activeFlightIdRef.current) {
            return;
          }
          const fr: TelemetryFrame = msg.frame;
          const now = performance.now();
          const pb = playbackRef.current;

          pb.liveQueue.push(fr);
          if (!smoothFrameRef.current) smoothFrameRef.current = fr;
          liveHistoryRef.current.push(fr);

          const hudMs = Math.max(45, 1000 / Math.max(4, hudRefreshHzRef.current));
          if (!msg.active || liveHistoryRef.current.length === 1 || now - lastLiveHudFlushRef.current >= hudMs) {
            lastLiveHudFlushRef.current = now;
            setHistory([...liveHistoryRef.current]);
          }

          if (!msg.active) {
            pb.liveEnded = true;
            const recorded = [...liveHistoryRef.current];
            if (recorded.length > 0) {
              const firstT = recorded[0].t;
              const lastT = recorded[recorded.length - 1].t;
              const curT = pb.liveClockStarted
                ? Math.min(lastT, Math.max(firstT, pb.liveRenderTime))
                : firstT;
              const alreadyAtEnd = curT >= lastT - 0.04;
              const wasPlaying = pb.isPlaying;

              if (alreadyAtEnd) {
                setReplayFrames(recorded);
                setIsReplay(true);
                setReplayPosition(recorded, recorded.length - 1, false);
                pendingOutcomeRef.current = null;
                if (msg.outcome) {
                  commitOutcome(msg.outcome, fr.t);
                }
              } else {
                // Seamless mid-air handover to Replay at the EXACT current 3D render time — ZERO teleport!
                const sampled = sampleFramesAtTime(recorded, curT);
                pb.isReplay = true;
                pb.replayFrames = recorded;
                pb.replayTime = curT;
                pb.isPlaying = wasPlaying;
                smoothFrameRef.current = sampled.frame;
                setReplayFrames(recorded);
                setIsReplay(true);
                setReplayIdx(sampled.index);
                setIsPlaying(wasPlaying);
                pendingOutcomeRef.current = msg.outcome
                  ? { outcome: msg.outcome, endTime: fr.t }
                  : null;
              }
            } else {
              pb.isPlaying = false;
              setIsPlaying(false);
              if (msg.outcome) {
                commitOutcome(msg.outcome, fr.t);
              }
            }
          }
        } else if (msg.type === 'event') {
          if (msg.msg === 'target_pad_diverted' && Array.isArray(msg.target_pad)) {
            setTargetPad(msg.target_pad as Vec3Tuple);
            setShowEngineering(true);
            pushEvent(
              `Pad Divert -> [${msg.target_pad[0].toFixed(0)}, ${msg.target_pad[1].toFixed(0)}] m (replan LCvx)`,
              'warn'
            );
          } else if (msg.msg === 'engine_out_injected') {
            pushEvent(`Panne moteur externe #${msg.engine_index ?? 1} injectée !`, 'danger');
          } else if (msg.msg === 'grid_fin_jam_injected') {
            pushEvent(
              `CRS-16 : Grid Fin #${msg.fin_index ?? 0} grippée à ${(msg.jam_angle_deg ?? 15).toFixed(0)}° !`,
              'danger'
            );
          } else if (msg.msg === 'hydraulic_leak_injected') {
            pushEvent(`Fuite hydraulique injectée (-${(msg.leak_rate_bar_s ?? 16).toFixed(0)} bar/s) !`, 'danger');
          } else if (msg.msg === 'pogo_fault_injected') {
            pushEvent(`Instabilité longitudinale POGO (15 Hz) injectée !`, 'warn');
          } else if (msg.msg === 'imu_fault_injected') {
            const chLabel = ['A', 'B', 'C'][Number(msg.channel ?? 1)] ?? 'B';
            pushEvent(
              `TMR : Panne IMU-${chLabel} injectée — Voteur Médian actif (<20 ms) !`,
              'warn'
            );
          } else if (msg.msg === 'notch_filter_switched') {
            pushEvent(`Filtre Biquad Notch anti-flexion : ${msg.enabled ? 'ACTIVÉ' : 'COUPÉ'}.`, 'info');
          } else {
            pushEvent(`Événement SIL : ${msg.msg}`, 'warn');
          }
        } else if (msg.type === 'mc_result') {
          setMcData(msg.data);
          setMcLoading(false);
          setShowMcBundle(true);
          setShowEngineering(true);
          setRightTab('montecarlo');
          const s = msg.data.summary;
          pushEvent(
            `Monte-Carlo ${s.total_runs}× : ${s.success_rate_pct.toFixed(1)}% succès (CEP95 ${s.cep95_m.toFixed(2)} m)`,
            'ok'
          );
        } else if (msg.type === 'mc_run_replay') {
          const bundle = (msg.bundle || msg.data) as FlightBundle;
          if (bundle?.frames?.length) {
            setSelectedMcRunId(msg.run_id ?? null);
            loadFlightBundle(bundle, `Replay Tir Monte-Carlo #${msg.run_id ?? '?'}`, false);
          }
        } else if (msg.type === 'compare_result') {
          const cd = msg as CompareData;
          setCompareData(cd);
          setCompareLoading(false);
          setShowCompareOverlay(true);
          setShowEngineering(true);
          setRightTab('compare');
          setCompareActiveSide('lcvx');
          setVehicle(cd.vehicle);
          setTargetPad(cd.target_pad);
          setReplayFrames(cd.lcvx.frames);
          setOutcome(cd.lcvx.outcome);
          setIsReplay(true);
          setReplayPosition(cd.lcvx.frames, findShowcaseFrameIndex(cd.lcvx.frames), false);
          const saved = cd.zemzev.outcome.propellant_used_kg - cd.lcvx.outcome.propellant_used_kg;
          pushEvent(
            `Comparaison A/B prête (Seed #${cd.seed}) · Delta LCvx : ${saved >= 0 ? '-' : '+'}${Math.abs(saved).toFixed(1)} kg`,
            'ok'
          );
        } else if (msg.type === 'trade_study_result') {
          const td = msg.data as TradeStudyData;
          setTradeData(td);
          setTradeLoading(false);
          setRightTab('trade');
          const rate = (td.pass_count / Math.max(1, td.total_cells)) * 100;
          pushEvent(
            `Matrice 5×5 terminée en ${(td.elapsed_ms / 1000).toFixed(2)} s : ${td.pass_count}/${td.total_cells} PASS (${rate.toFixed(0)}%)`,
            'ok'
          );
        } else if (msg.type === 'trade_cell_replay') {
          const bundle = (msg.bundle || msg.data) as FlightBundle;
          if (bundle?.frames?.length) {
            loadFlightBundle(bundle, `Replay Cellule Matrice [${msg.row ?? 0}, ${msg.col ?? 0}]`, false);
          }
        } else if (msg.type === 'error') {
          setMcLoading(false);
          setCompareLoading(false);
          setTradeLoading(false);
          setErrorBanner(`Erreur moteur SIL : ${msg.error}`);
        }
      } catch {
        // ignore malformed json
      }
    };

    return () => {
      closedByCleanup = true;
      ws.close();
    };
  }, [prefs.sil.wsUrl, wsAttempt, pushEvent, commitOutcome, loadFlightBundle, setReplayPosition]);

  useEffect(() => {
    playbackRef.current.speed = speed;
  }, [speed]);

  const handleReplayUiSync = useCallback(
    (index: number, finished: boolean) => {
      setReplayIdx(index);
      if (finished) {
        setIsPlaying(false);
        if (pendingOutcomeRef.current) {
          const pending = pendingOutcomeRef.current;
          pendingOutcomeRef.current = null;
          commitOutcome(pending.outcome, pending.endTime);
        }
      }
    },
    [commitOutcome]
  );

  const handleLiveUiSync = useCallback((index: number, renderTime: number) => {
    setLiveIdx(index);
    const now = performance.now();
    if (
      wsRef.current?.readyState === WebSocket.OPEN &&
      activeFlightIdRef.current >= 0 &&
      now - lastClockSentMsRef.current >= 90
    ) {
      lastClockSentMsRef.current = now;
      wsRef.current.send(
        JSON.stringify({
          type: 'client_clock',
          flight_id: activeFlightIdRef.current,
          t: renderTime,
        })
      );
    }
  }, []);

  const sendWs = useCallback((payload: object) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const launchWithMission = useCallback(
    (m: MissionProfile) => {
      setShowWelcomeCta(false);
      const nextSite: LandingSite = m.hop ? 'lz1' : m.site;
      setSite(nextSite);

      if (!wsConnected) {
        if (m.profile === 'hopper' && m.hop) {
          void loadDemo('hopper_hop', false);
        } else if (replayFrames.length > 0) {
          setIsReplay(true);
          setReplayPosition(replayFrames, 0, true);
          pushEvent('Mode Autonome : redémarrage du replay actif.', 'info');
        }
        return;
      }
      setShowMcBundle(false);
      setIsReplay(false);
      activeFlightIdRef.current = -1;
      pendingOutcomeRef.current = null;
      sendWs({
        type: 'start',
        ...missionToWsPayload(m, speed),
      });
    },
    [wsConnected, replayFrames, setReplayPosition, sendWs, speed, pushEvent, loadDemo]
  );

  const handleStartLive = useCallback(() => {
    launchWithMission(mission);
  }, [launchWithMission, mission]);

  const handleSeekFrame = useCallback(
    (idx: number) => {
      if (isReplay) {
        setReplayPosition(replayFrames, idx, false);
        if (pendingOutcomeRef.current && idx >= replayFrames.length - 2) {
          const pending = pendingOutcomeRef.current;
          pendingOutcomeRef.current = null;
          commitOutcome(pending.outcome, pending.endTime);
        }
      } else if (liveHistoryRef.current.length > 0) {
        activeFlightIdRef.current = -1;
        sendWs({ type: 'pause' });
        const recorded = [...liveHistoryRef.current];
        setReplayFrames(recorded);
        setIsReplay(true);
        setReplayPosition(recorded, idx, false);
      }
    },
    [isReplay, replayFrames, setReplayPosition, commitOutcome, sendWs]
  );

  const handleSelectMissionFromWebcast = useCallback(
    (m: MissionProfile, autoStart: boolean) => {
      updateMissionProfile(m);
      if (autoStart) {
        launchWithMission(m);
      } else if (!wsConnected) {
        if (m.profile === 'hopper' && m.hop) void loadDemo('hopper_hop', false);
        else void loadDemo('orbital_lcvx', false);
      }
    },
    [updateMissionProfile, launchWithMission, wsConnected, loadDemo]
  );

  const handleTogglePlay = useCallback(() => {
    setShowWelcomeCta(false);
    if (isReplay) {
      if (replayFrames.length === 0) return;
      if (replayIdx >= replayFrames.length - 1) {
        setReplayPosition(replayFrames, 0, true);
      } else {
        const next = !isPlaying;
        playbackRef.current.isPlaying = next;
        setIsPlaying(next);
      }
    } else {
      if (isPlaying) {
        sendWs({ type: 'pause' });
        playbackRef.current.isPlaying = false;
        setIsPlaying(false);
      } else if (history.length > 0 && !outcome) {
        sendWs({ type: 'resume' });
        playbackRef.current.isPlaying = true;
        setIsPlaying(true);
      } else {
        handleStartLive();
      }
    }
  }, [isReplay, replayIdx, replayFrames, setReplayPosition, isPlaying, sendWs, history.length, outcome, handleStartLive]);

  const handleSpeedChange = useCallback(
    (s: number) => {
      setSpeed(s);
      if (!isReplay) sendWs({ type: 'set_speed', speed: s });
    },
    [isReplay, sendWs]
  );

  const handleRunMc = useCallback(
    (runs: number) => {
      if (!wsConnected) {
        setErrorBanner('Connexion au pont SIL C++ requise pour une nouvelle campagne Monte-Carlo.');
        return;
      }
      setMcLoading(true);
      playbackRef.current.isPlaying = false;
      setIsPlaying(false);
      setRightTab('montecarlo');
      pushEvent(
        `Calcul Monte-Carlo ${runs}× lancé (${mission.profile} · ${mission.burnProfile} · ${mission.guidance})...`,
        'info'
      );
      sendWs({
        type: 'run_mc',
        ...missionToWsPayload(mission, 1.0),
        runs,
        seed: 20261221,
      });
    },
    [wsConnected, mission, sendWs, pushEvent]
  );

  const handleReplayMcRun = useCallback(
    (runId: number) => {
      if (!wsConnected) {
        setErrorBanner('La liaison SIL C++20 est requise pour rejouer un tir Monte-Carlo arbitraire.');
        return;
      }
      setSelectedMcRunId(runId);
      setShowMcBundle(true);
      pushEvent(`Calcul & chargement 3D du tir Monte-Carlo #${runId}...`, 'info');
      const mcProfile = mcData?.vehicle.name === 'vtvl_hopper' ? 'hopper' : 'orbital';
      const mcGuidance = mcData?.guidance === 'LCVX' ? 'lcvx' : 'zemzev';
      sendWs({
        type: 'replay_mc_run',
        profile: mcProfile,
        guidance: mcGuidance,
        burn_profile: mcData?.burn_profile === '1-3-1' ? '1-3-1' : '1-eng',
        sea_state: mcData?.sea_state ?? 0,
        run_id: runId,
        master_seed: 20261221,
      });
    },
    [wsConnected, mcData, sendWs, pushEvent]
  );

  const handleRunCompare = useCallback(() => {
    if (!wsConnected) {
      setErrorBanner('Connexion au pont SIL C++ requise pour lancer une comparaison A/B en direct.');
      return;
    }
    setCompareLoading(true);
    playbackRef.current.isPlaying = false;
    setIsPlaying(false);
    setRightTab('compare');
    pushEvent(
      `Comparaison A/B LCvx vs ZEM/ZEV (${mission.initialPropellantKg} kg · Seed #${mission.seed})...`,
      'info'
    );
    sendWs({
      type: 'compare',
      ...missionToWsPayload(mission, speed),
    });
  }, [wsConnected, mission, speed, sendWs, pushEvent]);

  const handleReplayFeatured = useCallback(
    (which: 'median' | 'worst') => {
      if (!mcData) return;
      const frames = which === 'median' ? mcData.featured_median_frames : mcData.featured_worst_frames;
      if (!frames || frames.length === 0) return;
      const runId =
        which === 'median'
          ? mcData.summary.median_run_id
          : mcData.summary.worst_fail_run_id >= 0
            ? mcData.summary.worst_fail_run_id
            : mcData.summary.worst_pass_run_id;
      const runMeta = mcData.runs.find((r) => r.run_id === runId);
      setVehicle(mcData.vehicle);
      setTargetPad([0, 0, 0]);
      setReplayFrames(frames);
      setSelectedMcRunId(runId);
      setOutcome(runMeta ? runMeta.outcome : null);
      setIsReplay(true);
      setReplayPosition(frames, 0, true);
      pushEvent(`Replay 3D tir #${runId} (${which === 'median' ? 'Médian' : 'Pire cas'})`, 'info');
    },
    [mcData, pushEvent, setReplayPosition]
  );

  const handleImportJsonFile = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (parsed.runs && parsed.summary) {
            setMcData(parsed as MonteCarloData);
            setShowMcBundle(true);
            setShowEngineering(true);
            setUiMode('engineer');
            setRightTab('montecarlo');
            setErrorBanner(null);
            pushEvent(`Import Monte-Carlo (${parsed.summary.total_runs}×) : ${file.name}`, 'ok');
          } else if (parsed.frames && parsed.vehicle) {
            setErrorBanner(null);
            loadFlightBundle(parsed as FlightBundle, file.name, false);
          } else if (parsed.initialPropellantKg && parsed.profile) {
            const p = normalizeMissionProfile({
              ...(parsed as MissionProfile),
              id: `import-${Date.now()}`,
              builtin: false,
            });
            saveCustomProfile(p);
            updateMissionProfile(p);
            setErrorBanner(null);
            pushEvent(`Profil mission importé : ${p.name}`, 'ok');
          } else {
            setErrorBanner(`Format JSON non reconnu dans « ${file.name} ».`);
          }
        } catch {
          setErrorBanner(`Impossible de lire « ${file.name} » : JSON invalide.`);
        }
      };
      reader.readAsText(file);
    },
    [loadFlightBundle, saveCustomProfile, updateMissionProfile, pushEvent]
  );

  const handleToggleAudio = useCallback(() => {
    if (!audioRef.current) return;
    audioRef.current.setVolume(prefs.audioVolume / 100);
    const next = audioRef.current.setEnabled(!audioOn);
    setAudioOn(next);
    pushEvent(next ? 'Audio moteur 60 FPS WebAudio activé.' : 'Audio moteur coupé.', 'info');
  }, [audioOn, prefs.audioVolume, pushEvent]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 4200);
  }, []);

  useEffect(() => {
    if (!isRecording) {
      setRecElapsedS(0);
      return;
    }
    const id = window.setInterval(() => setRecElapsedS((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const handleSnapshot = useCallback(() => {
    const ok = captureCanvasPng(
      canvasRef.current,
      `${vehicle.name}_${site}`,
      renderNowRef.current,
      (filename, sizeKb) => {
        pushEvent(`Capture PNG (${sizeKb} Ko) : ${filename}`, 'ok');
        showToast(`Capture PNG enregistrée (${sizeKb} Ko) dans Téléchargements : ${filename}`);
      },
      (reason) => setErrorBanner(`Échec capture PNG : ${reason}`)
    );
    if (!ok) setErrorBanner('Impossible de capturer le viewport WebGL.');
  }, [vehicle.name, site, pushEvent, showToast]);

  const handleToggleRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (isRecording) {
      rec.stop();
      setIsRecording(false);
    } else if (canvasRef.current) {
      const started = rec.start(canvasRef.current, {
        onSaved: (filename, sizeMb) => {
          pushEvent(`Vidéo WebM (${sizeMb.toFixed(2)} Mo) : ${filename}`, 'ok');
          showToast(`Vidéo enregistrée (${sizeMb.toFixed(2)} Mo) dans Téléchargements : ${filename}`);
        },
        onError: (reason) => {
          setIsRecording(false);
          setErrorBanner(`Erreur capture vidéo : ${reason}`);
        },
      });
      if (started) {
        setIsRecording(true);
        pushEvent('Enregistrement vidéo WebM démarré (30 FPS).', 'warn');
        showToast('Enregistrement vidéo démarré — recliquez sur REC pour sauvegarder.');
      }
    } else {
      setErrorBanner('Le viewport 3D n’est pas encore prêt pour la capture vidéo.');
    }
  }, [isRecording, pushEvent, showToast]);

  // Live fault triggers (shared between Webcast & Engineer UI)
  const triggerGust = useCallback(() => {
    const rad = (mission.windDirDeg * Math.PI) / 180;
    sendWs({
      type: 'inject_gust',
      vx: mission.gustAmp * Math.cos(rad),
      vy: mission.gustAmp * Math.sin(rad),
      duration_s: mission.gustDuration,
    });
  }, [mission.windDirDeg, mission.gustAmp, mission.gustDuration, sendWs]);

  const triggerEngineOut = useCallback(() => {
    sendWs({ type: 'inject_engine_out', engine_index: mission.schedEngineOutIdx || 1 });
  }, [mission.schedEngineOutIdx, sendWs]);

  const triggerGnssLoss = useCallback(() => {
    sendWs({ type: 'inject_gnss_dropout', duration_s: mission.gnssDropoutDuration });
  }, [mission.gnssDropoutDuration, sendWs]);

  const triggerDivert = useCallback(() => {
    sendWs({ type: 'set_target_pad', x: targetPad[0] + 18, y: targetPad[1] - 12 });
  }, [targetPad, sendWs]);

  const handleDivertTo = useCallback(
    (xEnu: number, yEnu: number) => {
      sendWs({ type: 'set_target_pad', x: Number(xEnu.toFixed(1)), y: Number(yEnu.toFixed(1)) });
    },
    [sendWs]
  );

  const handleToggleNotch = useCallback(
    (enabled: boolean) => {
      setNotchEnabled(enabled);
      setMission((m) => ({ ...m, enableNotchFilter: enabled }));
      sendWs({ type: 'set_notch_filter', enabled });
    },
    [sendWs]
  );

  const handleSwapPipCameras = useCallback(() => {
    const mainEligible: Exclude<CameraMode, 'director' | 'free'> =
      cameraMode === 'director' || cameraMode === 'free' ? 'track' : cameraMode;
    setCameraMode(pipCameraMode);
    setPipCameraMode(mainEligible);
  }, [cameraMode, pipCameraMode]);

  const handleCyclePipCamera = useCallback(() => {
    const order: Array<Exclude<CameraMode, 'director' | 'free'>> = ['onboard', 'pad', 'nozzle', 'track'];
    setPipCameraMode((cur) => order[(order.indexOf(cur) + 1) % order.length]);
  }, []);

  const handleRunTradeStudy = useCallback(
    (preset: 'wind_prop' | 'alt_wind' | 'range_wind') => {
      if (!wsConnected) {
        setErrorBanner('Connexion au pont SIL C++ requise pour lancer une matrice paramétrique 5×5.');
        return;
      }
      setTradeLoading(true);
      setRightTab('trade');
      const configs = {
        wind_prop: {
          x_param: 'wind_speed',
          x_values: [2, 6, 10, 14, 18],
          y_param: 'propellant_kg',
          y_values:
            mission.profile === 'orbital'
              ? [4600, 6200, 7800, 9400, 11000]
              : [1800, 2300, 2800, 3300, 3800],
        },
        alt_wind: {
          x_param: 'wind_speed',
          x_values: [2, 6, 10, 14, 18],
          y_param: 'init_alt_m',
          y_values: [1100, 1450, 1800, 2150, 2500],
        },
        range_wind: {
          x_param: 'wind_speed',
          x_values: [2, 6, 10, 14, 18],
          y_param: 'init_crossrange_m',
          y_values: [80, 145, 210, 275, 340],
        },
      }[preset];
      pushEvent(`Calcul Matrice Paramétrique 5×5 (${preset}) lancé...`, 'info');
      sendWs({
        type: 'run_trade_study',
        ...missionToWsPayload(mission, 1.0),
        ...configs,
      });
    },
    [wsConnected, mission, sendWs, pushEvent]
  );

  const handleReplayTradeCell = useCallback(
    (row: number, col: number) => {
      if (!wsConnected) return;
      pushEvent(`Chargement 3D de la cellule Matrice [${row}, ${col}]...`, 'info');
      sendWs({ type: 'replay_trade_cell', row, col });
    },
    [wsConnected, sendWs, pushEvent]
  );

  const captureHeroPngDataUrl = useCallback((): string | null => {
    try {
      if (!canvasRef.current) return null;
      if (renderNowRef.current) renderNowRef.current();
      return canvasRef.current.toDataURL('image/png');
    } catch {
      return null;
    }
  }, []);

  // Full frames for charts (NEVER truncated in Replay so forward seeking works!)
  const fullFrames = isReplay ? replayFrames : history;
  const activeIdx = isReplay
    ? Math.max(0, Math.min(Math.max(0, replayFrames.length - 1), replayIdx))
    : Math.max(0, Math.min(Math.max(0, history.length - 1), liveIdx));
  const currentFrame = fullFrames.length > 0 ? fullFrames[activeIdx] : null;
  const markers = useMemo(() => extractTimelineMarkers(fullFrames), [fullFrames]);

  const compareTrail = useMemo(() => {
    if (!compareData || !showCompareOverlay) return undefined;
    const other = compareActiveSide === 'lcvx' ? compareData.zemzev.frames : compareData.lcvx.frames;
    return other.map((f) => f.truth.nozzle_pos);
  }, [compareData, showCompareOverlay, compareActiveSide]);

  const isHopMission = mission.hop || vehicle.name === 'vtvl_hopper';

  // Global keyboard shortcuts (AZERTY-safe using e.code!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      if (isEditable) return;

      if (e.key === 'Escape') {
        if (shortcutsOpen) setShortcutsOpen(false);
        else if (cinemaMode) setCinemaMode(false);
        setMobileLeftOpen(false);
        setMobileRightOpen(false);
        return;
      }

      if (paletteOpen || studioOpen || settingsOpen || installModalOpen) return;

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === 'ArrowLeft' && isReplay) {
        e.preventDefault();
        setReplayPosition(replayFrames, replayIdx - 1, false);
      } else if (e.key === 'ArrowRight' && isReplay) {
        e.preventDefault();
        setReplayPosition(replayFrames, replayIdx + 1, false);
      } else if (e.code === 'Digit1') setCameraMode('director');
      else if (e.code === 'Digit2') setCameraMode('pad');
      else if (e.code === 'Digit3') setCameraMode('onboard');
      else if (e.code === 'Digit4') setCameraMode('track');
      else if (e.code === 'Digit5') setCameraMode('nozzle');
      else if (e.code === 'Digit6') setCameraMode('free');
      else if (e.code === 'BracketLeft') setLeftOpen((v) => !v);
      else if (e.code === 'BracketRight') setRightOpen((v) => !v);
      else if (e.key.toLowerCase() === 'w') setUiMode((m) => (m === 'webcast' ? 'engineer' : 'webcast'));
      else if (e.key.toLowerCase() === 'p') setPipEnabled((v) => !v);
      else if (e.key.toLowerCase() === 'f') setCinemaMode((v) => !v);
      else if (e.key.toLowerCase() === 'g') setShowGhostEskf((v) => !v);
      else if (e.key.toLowerCase() === 'v') setShowVectors((v) => !v);
      else if (e.key.toLowerCase() === 'e') setShowEngineering((v) => !v);
      else if (e.key.toLowerCase() === 'm') handleToggleAudio();
      else if (e.key.toLowerCase() === 'r') handleStartLive();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    cinemaMode,
    shortcutsOpen,
    paletteOpen,
    studioOpen,
    settingsOpen,
    installModalOpen,
    handleTogglePlay,
    handleToggleAudio,
    handleStartLive,
    isReplay,
    replayFrames,
    replayIdx,
    setReplayPosition,
  ]);

  const canInjectFault = wsConnected && !isReplay && isPlaying;

  // Command Palette Items
  const commandItems = useMemo<CommandItem[]>(
    () => [
      {
        id: 'toggle-ui-mode',
        group: 'Interface',
        label: uiMode === 'webcast' ? 'Afficher les Détails GNC' : 'Passer en Mode Diffusion SpaceX (Webcast)',
        shortcut: 'W',
        action: () => setUiMode((m) => (m === 'webcast' ? 'engineer' : 'webcast')),
      },
      {
        id: 'open-studio',
        group: 'Mission & Configuration',
        label: 'Ouvrir Mission Studio (Ergols, 1-3-1, Houle ASDS)',
        hint: `${mission.initialPropellantKg} kg · ${mission.burnProfile}`,
        action: () => setStudioOpen(true),
      },
      {
        id: 'open-settings',
        group: 'Mission & Configuration',
        label: 'Ouvrir Paramètres (Thème, Modules, Volume, Rendu)',
        shortcut: 'Ctrl ,',
        action: () => setSettingsOpen(true),
      },
      {
        id: 'start-live',
        group: 'Simulation',
        label: wsConnected ? 'Lancer un vol SIL avec le profil actif' : 'Redémarrer le replay actif',
        hint: `${mission.name} · ${mission.guidance.toUpperCase()}`,
        shortcut: 'R',
        action: handleStartLive,
      },
      {
        id: 'toggle-play',
        group: 'Simulation',
        label: isPlaying ? 'Mettre en pause' : 'Reprendre la lecture',
        shortcut: 'Space',
        action: handleTogglePlay,
      },
      {
        id: 'run-mc',
        group: 'Analyse GNC',
        label: 'Exécuter Campagne Monte-Carlo (100 vols)',
        hint: 'C++ multi-thread',
        disabled: !wsConnected,
        action: () => {
          setUiMode('engineer');
          handleRunMc(100);
        },
      },
      {
        id: 'run-compare',
        group: 'Analyse GNC',
        label: 'Comparer A/B : LCvx vs ZEM/ZEV',
        hint: `${mission.initialPropellantKg} kg · Seed #${mission.seed}`,
        disabled: !wsConnected,
        action: () => {
          setUiMode('engineer');
          handleRunCompare();
        },
      },
      {
        id: 'inject-engine-out',
        group: 'Perturbations Live',
        label: 'Injecter Panne Moteur Externe (Engine-Out FDIR)',
        disabled: !canInjectFault,
        action: triggerEngineOut,
      },
      {
        id: 'inject-divert',
        group: 'Perturbations Live',
        label: 'Déport Cible en Vol (Pad Divert +22 m)',
        disabled: !canInjectFault,
        action: triggerDivert,
      },
      {
        id: 'inject-thrust',
        group: 'Perturbations Live',
        label: `Perte Poussée Moteur (-${mission.thrustLossPct}%)`,
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'inject_thrust_loss', loss_fraction: mission.thrustLossPct / 100 }),
      },
      {
        id: 'inject-radar',
        group: 'Perturbations Live',
        label: `Panne Radar Altimètre (${mission.radarDropoutDuration} s)`,
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'inject_radar_dropout', duration_s: mission.radarDropoutDuration }),
      },
      {
        id: 'inject-fin-jam',
        group: 'Perturbations Live',
        label: 'Scénario CRS-16 : Grippage Grid Fin #0 (+15°)',
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'inject_grid_fin_jam', fin_index: 0, jam_angle_deg: 15 }),
      },
      {
        id: 'inject-hyd-leak',
        group: 'Perturbations Live',
        label: 'Fuite Circuit Hydraulique (210 → 24 bar)',
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'inject_hydraulic_leak', leak_rate_bar_s: 16 }),
      },
      {
        id: 'inject-pogo',
        group: 'Perturbations Live',
        label: 'Défaut Accumulateur He : Instabilité POGO (15 Hz)',
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'inject_pogo_fault', enabled: true }),
      },
      {
        id: 'inject-imu-fault',
        group: 'Perturbations Live',
        label: 'Panne IMU-B (Runaway TMR — Voteur Médian 3× IMU)',
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'inject_imu_fault', channel: 1, fault_type: 1 }),
      },
      {
        id: 'cam-1',
        group: 'Caméras 3D',
        label: 'Caméra Réalisateur Auto (SpaceX Director)',
        shortcut: '1',
        action: () => setCameraMode('director'),
      },
      {
        id: 'cam-2',
        group: 'Caméras 3D',
        label: 'Caméra Pont Téléobjectif (ASDS / Pad)',
        shortcut: '2',
        action: () => setCameraMode('pad'),
      },
      {
        id: 'cam-3',
        group: 'Caméras 3D',
        label: 'Caméra Embarquée Booster (Grid Fins)',
        shortcut: '3',
        action: () => setCameraMode('onboard'),
      },
      {
        id: 'cam-4',
        group: 'Caméras 3D',
        label: 'Caméra Suivi Orbite',
        shortcut: '4',
        action: () => setCameraMode('track'),
      },
      {
        id: 'cam-5',
        group: 'Caméras 3D',
        label: 'Caméra Tuyères & Jambes TVC',
        shortcut: '5',
        action: () => setCameraMode('nozzle'),
      },
      {
        id: 'cam-6',
        group: 'Caméras 3D',
        label: 'Caméra Libre (Souris / Zoom)',
        shortcut: '6',
        action: () => setCameraMode('free'),
      },
      {
        id: 'toggle-pip',
        group: 'Caméras 3D',
        label: pipEnabled ? 'Masquer Double Caméra PiP' : 'Activer Double Caméra Picture-in-Picture',
        shortcut: 'P',
        action: () => setPipEnabled((v) => !v),
      },
      {
        id: 'run-trade',
        group: 'Analyse GNC',
        label: 'Lancer Matrice Paramétrique 5×5 (Vent × Ergols)',
        hint: '25 vols C++ multi-thread',
        disabled: !wsConnected,
        action: () => {
          setUiMode('engineer');
          handleRunTradeStudy('wind_prop');
        },
      },
      {
        id: 'toggle-gnc',
        group: 'Affichage 3D',
        label: showEngineering ? 'Masquer Couche GNC / Plan LCvx' : 'Afficher Couche GNC / Plan LCvx',
        shortcut: 'E',
        action: () => setShowEngineering((v) => !v),
      },
      {
        id: 'toggle-audio',
        group: 'Audio & Export',
        label: audioOn ? 'Couper Audio Moteur' : 'Activer Audio Moteur 60 FPS',
        shortcut: 'M',
        action: handleToggleAudio,
      },
      {
        id: 'snap-png',
        group: 'Audio & Export',
        label: 'Capturer Photo 3D HD (.png)',
        action: handleSnapshot,
      },
      {
        id: 'rec-webm',
        group: 'Audio & Export',
        label: isRecording ? 'Arrêter & Télécharger Vidéo (.webm)' : 'Enregistrer Vidéo 3D (.webm)',
        action: handleToggleRecording,
      },
      {
        id: 'shortcuts-help',
        group: 'Aide',
        label: 'Afficher les raccourcis clavier',
        shortcut: '?',
        action: () => setShortcutsOpen(true),
      },
      {
        id: 'install-pwa',
        group: 'Application',
        label: 'Installer Rocket SIL en Application Bureau (PWA)',
        action: () => setInstallModalOpen(true),
      },
    ],
    [
      uiMode,
      mission,
      wsConnected,
      isPlaying,
      canInjectFault,
      pipEnabled,
      showEngineering,
      audioOn,
      isRecording,
      handleStartLive,
      handleTogglePlay,
      handleRunMc,
      handleRunCompare,
      handleRunTradeStudy,
      triggerEngineOut,
      triggerDivert,
      sendWs,
      handleToggleAudio,
      handleSnapshot,
      handleToggleRecording,
    ]
  );

  // Left Panel Content (Avionics Instruments + 9 FDIR Flags + 7 Live Faults + Event Console)
  const leftPanelContent = (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      <FlightInstruments
        frame={currentFrame}
        vehicle={vehicle}
        targetPad={targetPad}
        units={prefs.units}
        decimals={prefs.telemetryDecimals}
        defaultSectionsOpen={prefs.simulation.autoExpandTelemetry}
        visible={prefs.visibleModules}
      />

      {/* Active FDIR Warning Flags (All 9 FDIR Bits) */}
      {currentFrame && currentFrame.fsw.fdir !== 0 && (
        <div className="flex flex-wrap gap-1">
          {FDIR_FLAGS.filter((f) => (currentFrame.fsw.fdir & f.bit) !== 0).map((f) => (
            <span
              key={f.bit}
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                f.tone === 'danger'
                  ? 'border-status-danger/35 bg-status-danger/10 text-status-danger'
                  : f.tone === 'accent'
                    ? 'border-accent/35 bg-accent-muted text-accent'
                    : 'border-status-warn/35 bg-status-warn/10 text-status-warn'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  f.tone === 'danger' ? 'bg-status-danger' : f.tone === 'accent' ? 'bg-accent' : 'bg-status-warn'
                }`}
              />
              {f.label}
            </span>
          ))}
        </div>
      )}

      {/* Live SIL Perturbations & Divert (includes Engine-Out) */}
      {prefs.visibleModules.liveFaults && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-text-muted">
            <span>Injections SIL Live</span>
            <button
              type="button"
              onClick={() => setStudioOpen(true)}
              className="text-[10.5px] normal-case text-accent hover:underline"
            >
              Mission Studio
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={!canInjectFault}
              onClick={triggerGust}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Wind size={12} strokeWidth={1.75} className="shrink-0 text-status-warn" aria-hidden="true" />
              <span className="truncate">Rafale +{mission.gustAmp}</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={triggerEngineOut}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-status-danger hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZapOff size={12} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
              <span className="truncate">Engine-Out</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={triggerGnssLoss}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Radio size={12} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
              <span className="truncate">GNSS {mission.gnssDropoutDuration}s</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_radar_dropout', duration_s: mission.radarDropoutDuration })}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Radar size={12} strokeWidth={1.75} className="shrink-0 text-status-warn" aria-hidden="true" />
              <span className="truncate">Radar {mission.radarDropoutDuration}s</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() =>
                sendWs({ type: 'inject_tvc_bias', bias_y_deg: mission.tvcBiasY, bias_z_deg: mission.tvcBiasZ })
              }
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Wrench size={12} strokeWidth={1.75} className="shrink-0 text-status-warn" aria-hidden="true" />
              <span className="truncate">
                TVC {mission.tvcBiasY >= 0 ? '+' : ''}
                {mission.tvcBiasY}°
              </span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_thrust_loss', loss_fraction: mission.thrustLossPct / 100 })}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Flame size={12} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
              <span className="truncate">Poussée −{mission.thrustLossPct}%</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_grid_fin_jam', fin_index: 0, jam_angle_deg: 15 })}
              title="Scénario CRS-16 : bloque mécaniquement la Grid Fin #0 à +15°"
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-status-danger hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <AlertTriangle size={12} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
              <span className="truncate">Grid Fin Jam</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_hydraulic_leak', leak_rate_bar_s: 16 })}
              title="Fuite du circuit hydraulique partagé (210 → 24 bar, ralentit TVC & Grid Fins)"
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-status-warn hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Activity size={12} strokeWidth={1.75} className="shrink-0 text-status-warn" aria-hidden="true" />
              <span className="truncate">Fuite Hyd.</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_pogo_fault', enabled: true })}
              title="Défaut accumulateur Hélium : couplage longitudinal POGO 15 Hz"
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-status-warn hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Activity size={12} strokeWidth={1.75} className="shrink-0 text-status-warn" aria-hidden="true" />
              <span className="truncate">POGO 15 Hz</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_imu_fault', channel: 1, fault_type: 1 })}
              title="Panne matérielle sur la chaîne IMU-B — le voteur médian TMR l’isole en <20 ms"
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-status-danger hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZapOff size={12} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
              <span className="truncate">Panne IMU-B</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={triggerDivert}
              className="col-span-2 flex h-7 items-center justify-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-accent hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Target size={12} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden="true" />
              <span>Déport Cible en Vol (Pad Divert +22 m)</span>
            </button>
          </div>
        </div>
      )}

      {/* Compact Qualification Pill */}
      {outcome && (
        <button
          type="button"
          onClick={() => setRightTab('profile')}
          className={`w-full rounded-lg border px-2.5 py-2 text-left text-[11.5px] transition-colors ${
            outcome.success
              ? 'border-status-ok/35 bg-status-ok/10 text-text-primary hover:bg-status-ok/15'
              : 'border-status-danger/40 bg-status-danger/10 text-text-primary hover:bg-status-danger/15'
          }`}
        >
          <div className="flex items-center justify-between gap-2 font-semibold">
            <span className="flex items-center gap-1.5 truncate">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  outcome.success ? 'bg-status-ok' : 'bg-status-danger'
                }`}
              />
              <span className="truncate">{outcome.success ? 'QUALIFIÉ (PASS)' : `ÉCHEC · ${outcome.failure_reason}`}</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-text-secondary">Détails →</span>
          </div>
          <div className="mt-0.5 font-mono text-[10.5px] tabular-nums text-text-secondary">
            Pad {outcome.pos_error_m.toFixed(2)}m · Vz {outcome.vz_touchdown_m_s.toFixed(2)} · Tilt{' '}
            {outcome.tilt_touchdown_deg.toFixed(1)}°
          </div>
        </button>
      )}

      {/* Event Console */}
      {prefs.visibleModules.eventLog && (
        <div
          className="mt-auto rounded-lg border border-border-subtle bg-canvas p-2 font-mono text-[10.5px]"
          aria-live="polite"
        >
          <div className="mb-1 text-[9.5px] uppercase tracking-wider text-text-muted">Journal Événements</div>
          <div className="max-h-[96px] space-y-1 overflow-y-auto">
            {eventLog.map((e) => (
              <div key={e.id} className="flex gap-1.5 leading-snug">
                <span className="shrink-0 text-text-muted">{e.timeLabel}</span>
                <span
                  className={`min-w-0 break-words ${
                    e.level === 'ok'
                      ? 'text-status-ok'
                      : e.level === 'warn'
                        ? 'text-status-warn'
                        : e.level === 'danger'
                          ? 'text-status-danger'
                          : 'text-text-secondary'
                  }`}
                >
                  {e.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  // Right Inspector Panel (5 Pro Tabs: Courbes+Radar, Qualif+FFT+Δv, MC 100×, A/B, Matrice 5×5)
  const rightPanelContent = (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="grid shrink-0 grid-cols-5 gap-1 border-b border-border-default p-1.5">
        {[
          { key: 'telemetry' as const, label: 'Courbes', icon: Activity },
          { key: 'profile' as const, label: 'Qualif', icon: TrendingDown },
          { key: 'montecarlo' as const, label: 'MC', icon: BarChart3 },
          { key: 'compare' as const, label: 'A/B', icon: GitCompareArrows },
          { key: 'trade' as const, label: 'Matrice', icon: Grid3X3 },
        ].map((t) => {
          const Icon = t.icon;
          const active = rightTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setRightTab(t.key)}
              className={`flex h-7 items-center justify-center gap-1 rounded-md text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                active
                  ? 'bg-active text-text-primary'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <Icon size={11} strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {rightTab === 'telemetry' && (
          <div className="space-y-2.5">
            <TacticalRadar
              frames={fullFrames}
              currentIdx={activeIdx}
              targetPad={targetPad}
              site={site}
              canDivert={canInjectFault}
              onDivertPad={handleDivertTo}
            />
            <TelemetryPlots
              frames={fullFrames}
              currentIdx={activeIdx}
              markers={markers}
              vehicle={vehicle}
              visibleCharts={prefs.visibleCharts}
              onSeekIdx={fullFrames.length > 1 ? handleSeekFrame : undefined}
              onStartFlight={handleStartLive}
            />
          </div>
        )}
        {rightTab === 'profile' && (
          <div className="space-y-3">
            <GlideSlopeChart
              frames={fullFrames}
              currentIdx={activeIdx}
              targetPad={targetPad}
              onSeekIdx={fullFrames.length > 1 ? handleSeekFrame : undefined}
            />
            <PhaseSpaceAndLegs frames={fullFrames} currentIdx={activeIdx} vehicle={vehicle} />
            <AdvancedAnalytics
              frames={fullFrames}
              currentIdx={activeIdx}
              vehicle={vehicle}
              outcome={outcome}
              notchEnabled={notchEnabled}
              onToggleNotch={handleToggleNotch}
            />
            <QualificationCard
              outcome={outcome}
              frames={fullFrames}
              vehicle={vehicle}
              guidance={currentFrame?.fsw.guidance || mission.guidance.toUpperCase()}
              missionName={mission.name}
              onCaptureHeroPng={captureHeroPngDataUrl}
            />
          </div>
        )}
        {rightTab === 'trade' && (
          <TradeStudyPanel
            tradeData={tradeData}
            loading={tradeLoading}
            wsConnected={wsConnected}
            onRunTrade={handleRunTradeStudy}
            onReplayCell={handleReplayTradeCell}
          />
        )}
        {rightTab === 'montecarlo' && (
          <MonteCarloPanel
            mcData={mcData}
            loading={mcLoading}
            wsConnected={wsConnected}
            onRunCampaign={handleRunMc}
            onSelectRun={(id) => {
              setSelectedMcRunId(id);
              setShowMcBundle(true);
              setShowEngineering(true);
            }}
            onReplayRun={handleReplayMcRun}
            onReplayFeatured={handleReplayFeatured}
            selectedRunId={selectedMcRunId}
          />
        )}
        {rightTab === 'compare' && (
          <ComparePanel
            compareData={compareData}
            loading={compareLoading}
            wsConnected={wsConnected}
            showCompareOverlay={showCompareOverlay}
            onToggleCompareOverlay={() => setShowCompareOverlay((v) => !v)}
            onRunCompare={handleRunCompare}
            onLoadFlight={(which) => {
              if (!compareData) return;
              const side = which === 'lcvx' ? compareData.lcvx : compareData.zemzev;
              setCompareActiveSide(which);
              setVehicle(compareData.vehicle);
              setTargetPad(compareData.target_pad);
              setReplayFrames(side.frames);
              setOutcome(side.outcome);
              setIsReplay(true);
              setReplayPosition(side.frames, 0, true);
              pushEvent(`Lecture 3D du vol ${which.toUpperCase()} (overlay comparatif actif).`, 'info');
            }}
          />
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-default bg-elevated px-3 py-2">
        <span className="truncate font-mono text-[10.5px] tabular-nums text-text-muted">
          {fullFrames.length} trames · {vehicle.name}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={fullFrames.length === 0}
            onClick={() => exportTelemetryCsv(fullFrames, vehicle.name)}
            className="flex h-6 items-center gap-1 rounded border border-border-default bg-surface px-2 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-40"
          >
            <FileSpreadsheet size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            disabled={fullFrames.length === 0}
            onClick={() =>
              exportFlightJson(fullFrames, vehicle, targetPad, mission.guidance.toUpperCase(), outcome)
            }
            className="flex h-6 items-center gap-1 rounded border border-border-default bg-surface px-2 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-40"
          >
            <Download size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>JSON</span>
          </button>
        </div>
      </div>
    </div>
  );

  const isWebcast = uiMode === 'webcast';

  return (
    <div
      className="flex h-dvh w-full max-w-full flex-col overflow-hidden bg-canvas text-text-primary"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) handleImportJsonFile(f);
      }}
    >
      {/* ===================== ENGINEER MODE TOPBAR (44px) ===================== */}
      {!isWebcast && !cinemaMode && (
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border-default bg-surface px-2.5">
          {/* Left: Sidebar Toggle, Brand, Webcast Switch & SIL Status */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (window.innerWidth < 1024) setMobileLeftOpen((v) => !v);
                else setLeftOpen((v) => !v);
              }}
              aria-label="Afficher ou masquer les instruments"
              title="Instruments ([)"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              <PanelLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>

            <div className="flex min-w-0 items-center gap-2">
              <img src="/icons/icon.svg" alt="" className="h-5 w-5 shrink-0 rounded" />
              <span className="truncate text-[13px] font-semibold tracking-tight text-text-primary">
                Rocket SIL
              </span>
            </div>

            <button
              type="button"
              onClick={() => setUiMode('webcast')}
              title="Basculer en Mode Diffusion SpaceX épuré (W)"
              className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-border-default bg-elevated px-2 text-[11px] font-medium text-text-secondary transition-colors hover:border-accent hover:bg-hover hover:text-text-primary"
            >
              <Tv size={11} className="text-accent" aria-hidden="true" />
              <span className="hidden sm:inline">Webcast</span>
            </button>
          </div>

          {/* Center: Mission Selector Pill + Quick Guidance Toggle + Command Palette */}
          <div className="hidden min-w-0 items-center gap-1.5 md:flex">
            <button
              type="button"
              onClick={() => {
                setStudioInitialTab('profiles');
                setStudioOpen(true);
              }}
              title="Ouvrir Mission Studio (Ergols, Grid Fins, Entry Burn, 1-3-1, 6-DoF)"
              className="flex h-7 max-w-[270px] items-center gap-2 rounded-md border border-border-default bg-elevated px-2.5 text-[12px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover"
            >
              <SlidersHorizontal size={12} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate font-medium">{mission.name}</span>
              <span className="hidden shrink-0 font-mono text-[10px] tabular-nums text-text-muted xl:inline">
                {mission.burnProfile}
              </span>
              <ChevronDown size={12} strokeWidth={1.75} className="shrink-0 text-text-muted" aria-hidden="true" />
            </button>

            <div
              className="flex items-center rounded-md border border-border-default bg-elevated p-0.5"
              role="group"
              aria-label="Guidage actif"
            >
              {(['lcvx', 'zemzev'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => {
                    setMission((m) => ({ ...m, guidance: g }));
                    if (!isReplay && isPlaying) sendWs({ type: 'set_guidance', guidance: g });
                  }}
                  className={`h-5.5 rounded px-2 font-mono text-[10.5px] font-medium uppercase transition-colors ${
                    mission.guidance === g
                      ? 'bg-active text-text-primary'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  {g === 'lcvx' ? 'LCvx' : 'ZEM'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              title="Palette de commandes (Ctrl+K)"
              className="flex h-7 items-center gap-2 rounded-md border border-border-default bg-elevated px-2 text-[12px] text-text-muted transition-colors hover:border-border-strong hover:text-text-primary"
            >
              <Command size={12} strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden xl:inline">Commandes</span>
              <kbd className="kbd-badge">Ctrl K</kbd>
            </button>
          </div>

          {/* Right: Speed, Playback, Media, Help, Settings & Primary Launch CTA */}
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="hidden items-center rounded-md border border-border-default bg-elevated p-0.5 sm:flex">
              {[0.25, 0.5, 1, 2, 4].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => handleSpeedChange(s)}
                  className={`h-5.5 rounded px-1.5 font-mono text-[10.5px] tabular-nums transition-colors ${
                    speed === s ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  {s}×
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Lecture'}
              title="Lecture / Pause (Espace)"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-primary transition-colors hover:bg-hover"
            >
              {isPlaying ? <Pause size={13} strokeWidth={1.75} /> : <Play size={13} strokeWidth={1.75} />}
            </button>

            <button
              type="button"
              onClick={handleToggleAudio}
              aria-label={audioOn ? 'Couper audio moteur' : 'Activer audio moteur'}
              title="Audio moteur 60 FPS (M)"
              className={`hidden h-7 w-7 items-center justify-center rounded-md border transition-colors sm:flex ${
                audioOn
                  ? 'border-accent bg-accent-muted text-text-primary'
                  : 'border-border-default bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              {audioOn ? <Volume2 size={13} strokeWidth={1.75} /> : <VolumeX size={13} strokeWidth={1.75} />}
            </button>

            <button
              type="button"
              onClick={handleSnapshot}
              aria-label="Capture photo HD PNG"
              title="Capture d'écran HD PNG (enregistrée dans Téléchargements)"
              className="hidden h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary sm:flex"
            >
              <Camera size={13} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={handleToggleRecording}
              aria-label={isRecording ? 'Arrêter enregistrement vidéo' : 'Enregistrer vidéo WebM'}
              title={isRecording ? 'Cliquer pour arrêter et sauvegarder la vidéo WebM' : 'Enregistrer vidéo 3D WebM'}
              className={`hidden h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors sm:flex ${
                isRecording
                  ? 'border-status-danger bg-status-danger/20 text-status-danger'
                  : 'border-border-default bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              {isRecording ? (
                <span className="h-2 w-2 animate-pulse rounded-full bg-status-danger" />
              ) : (
                <Video size={13} strokeWidth={1.75} />
              )}
              {isRecording && (
                <span className="font-mono tabular-nums">
                  REC {String(Math.floor(recElapsedS / 60)).padStart(2, '0')}:
                  {String(recElapsedS % 60).padStart(2, '0')}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Raccourcis clavier"
              title="Raccourcis clavier (?)"
              className="hidden h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary xl:flex"
            >
              <HelpCircle size={13} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Paramètres du logiciel"
              title="Paramètres (Ctrl+,)"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              <Settings size={13} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={handleStartLive}
              className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-accent-fg transition-colors hover:bg-accent-hover"
            >
              <RotateCcw size={12} strokeWidth={1.75} />
              <span>{wsConnected ? 'Vol SIL' : 'Rejouer'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (window.innerWidth < 1280) setMobileRightOpen((v) => !v);
                else setRightOpen((v) => !v);
              }}
              aria-label="Afficher ou masquer l'inspecteur télémétrie"
              title="Inspecteur (])"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              <PanelRight size={14} strokeWidth={1.75} />
            </button>
          </div>
        </header>
      )}

      {/* ===================== ERROR BANNER ===================== */}
      {errorBanner && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-status-danger/35 bg-status-danger/10 px-3.5 py-1.5 text-[12px] text-text-primary"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0 text-status-danger" />
            <span className="truncate">{errorBanner}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!wsConnected && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setWsAttempt((a) => a + 1);
                }}
                className="rounded border border-border-strong px-2 py-0.5 text-[11px] font-medium hover:bg-hover"
              >
                Réessayer
              </button>
            )}
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label="Fermer l'alerte"
              className="text-text-muted hover:text-text-primary"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ===================== MAIN WORKSPACE ===================== */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!isWebcast && !cinemaMode && leftOpen && (
          <aside className="hidden w-[290px] shrink-0 border-r border-border-default bg-surface lg:block">
            {leftPanelContent}
          </aside>
        )}

        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
          <div className="relative min-h-0 flex-1">
            <RocketScene
              frameRef={smoothFrameRef}
              playbackRef={playbackRef}
              audioRef={audioRef}
              onReplayUiSync={handleReplayUiSync}
              onLiveUiSync={handleLiveUiSync}
              compareTrail={compareTrail}
              vehicle={vehicle}
              targetPad={targetPad}
              isHopMission={isHopMission}
              seaState={0}
              cameraMode={cameraMode}
              site={site}
              sky={sky}
              quality={quality}
              fov={prefs.render3d.fov}
              cameraShakeScale={prefs.render3d.cameraShake / 100}
              bloomScale={prefs.render3d.bloomIntensity / 100}
              vignetteEnabled={prefs.render3d.vignetteEnabled}
              showIipReticle={prefs.render3d.showIipReticle}
              padZoom={padZoom}
              onPadZoomChange={setPadZoom}
              showGroundParticles={prefs.render3d.groundParticles}
              shadowsEnabled={prefs.render3d.shadows}
              jitterBufferMs={prefs.sil.jitterBufferMs}
              hudRefreshHz={prefs.sil.hudRefreshHz}
              fpsMonitorEnabled={prefs.visibleModules.fpsMonitor || settingsOpen}
              onFpsSample={handleFpsSample}
              onGpuInfo={setGpuRenderer}
              showEngineering={isWebcast ? false : showEngineering}
              showGhostEskf={isWebcast ? false : showGhostEskf}
              showVectors={isWebcast ? false : showVectors}
              showMcBundle={isWebcast ? false : showMcBundle}
              mcData={mcData}
              selectedMcRunId={selectedMcRunId}
              isPlaying={isPlaying}
              pipEnabled={pipEnabled}
              pipCameraMode={pipCameraMode}
              pipBottomOffsetPx={isWebcast ? 136 : 14}
              canDivert={canInjectFault}
              onDivertPad={handleDivertTo}
              onCanvasReady={handleCanvasReady}
            />

            {/* Single-Context PiP Camera Chrome Overlay (click to swap / cycle / close) */}
            {pipEnabled && (
              <div
                style={{
                  right: 14,
                  bottom: isWebcast ? 136 : 14,
                  width: 'clamp(196px, 27%, 320px)',
                }}
                className="pointer-events-none absolute z-25 aspect-video rounded-md border border-white/25 shadow-2xl"
              >
                <div className="pointer-events-auto flex items-center justify-between bg-black/75 px-2 py-1 text-[10px]">
                  <button
                    type="button"
                    onClick={handleCyclePipCamera}
                    title="Changer l'angle de la caméra secondaire"
                    className="font-mono font-semibold tracking-wider text-white uppercase hover:text-accent"
                  >
                    CAM-2 · {pipCameraMode}
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleSwapPipCameras}
                      title="Inverser caméra principale et PiP"
                      className="flex h-5 items-center gap-1 rounded bg-white/10 px-1.5 font-mono text-[9px] text-slate-200 hover:bg-accent hover:text-white"
                    >
                      <Repeat size={10} />
                      <span>Swap</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPipEnabled(false)}
                      aria-label="Fermer PiP"
                      className="flex h-5 w-5 items-center justify-center rounded text-slate-300 hover:bg-white/15 hover:text-white"
                    >
                      <X size={11} />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Subtle Shift+Click 3D Divert Hint during live flight in Engineer view */}
            {!isWebcast && canInjectFault && !toastMsg && (
              <div className="pointer-events-none absolute bottom-3 left-3 z-20 rounded border border-border-default bg-surface/80 px-2 py-1 font-mono text-[10px] text-text-secondary backdrop-blur-sm">
                Shift + Clic 3D : Déport Cible LCvx en direct
              </div>
            )}

            {/* Visual Confirmation Toast for Screenshots & Video Recordings */}
            {toastMsg && (
              <div
                className={`pointer-events-none absolute z-30 flex items-center gap-2 rounded-lg border border-status-ok/40 bg-black/92 px-3 py-2 text-[11.5px] font-medium text-white shadow-xl backdrop-blur-md ${
                  isWebcast ? 'top-14 left-4' : 'bottom-3 left-3'
                }`}
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-status-ok" />
                <span>{toastMsg}</span>
              </div>
            )}

            {/* ===================== MODE DIFFUSION SPACEX (WEBCAST HUD) ===================== */}
            {isWebcast && (
              <WebcastHud
                frame={currentFrame}
                frames={fullFrames}
                currentIdx={activeIdx}
                markers={markers}
                vehicle={vehicle}
                targetPad={targetPad}
                mission={mission}
                customProfiles={customProfiles}
                site={site}
                outcome={outcome}
                wsConnected={wsConnected}
                isReplay={isReplay}
                isPlaying={isPlaying}
                speed={speed}
                cameraMode={cameraMode}
                pipEnabled={pipEnabled}
                onTogglePip={() => setPipEnabled((v) => !v)}
                audioOn={audioOn}
                audioVolume={prefs.audioVolume}
                units={prefs.units}
                onSelectMission={handleSelectMissionFromWebcast}
                onOpenStudio={() => setStudioOpen(true)}
                onSwitchToEngineer={() => setUiMode('engineer')}
                onCameraChange={setCameraMode}
                onTogglePlay={handleTogglePlay}
                onStartLive={handleStartLive}
                onSpeedChange={handleSpeedChange}
                onSeek={handleSeekFrame}
                onToggleAudio={handleToggleAudio}
                onVolumeChange={(v) => setPrefs((p) => ({ ...p, audioVolume: v }))}
                onInjectGust={triggerGust}
                onInjectEngineOut={triggerEngineOut}
                onInjectGnss={triggerGnssLoss}
                onInjectDivert={triggerDivert}
              />
            )}

            {/* ===================== ENGINEER SINGLE-ROW VIEWPORT TOOLBAR ===================== */}
            {!isWebcast && prefs.visibleModules.viewportBar && (
              <div className="pointer-events-none absolute top-2.5 right-2.5 left-2.5 flex items-center justify-between gap-2">
                <div className="pointer-events-auto flex max-w-[54%] flex-nowrap items-center gap-0.5 overflow-x-auto rounded-lg border border-border-default bg-surface/90 p-1 backdrop-blur-sm">
                  {(
                    [
                      ['director', 'Auto'],
                      ['pad', 'Pont'],
                      ['onboard', 'Bord'],
                      ['track', 'Suivi'],
                      ['nozzle', 'Tuyère'],
                      ['free', 'Libre'],
                    ] as Array<[CameraMode, string]>
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setCameraMode(m)}
                      className={`h-6 shrink-0 rounded px-2 text-[11px] font-medium transition-colors ${
                        cameraMode === m
                          ? 'bg-accent text-accent-fg'
                          : 'text-text-secondary hover:bg-hover hover:text-text-primary'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="pointer-events-auto flex shrink-0 flex-nowrap items-center gap-1">
                  <div className="flex items-center rounded-lg border border-border-default bg-surface/90 p-1 backdrop-blur-sm">
                    <button
                      type="button"
                      onClick={() => {
                        setSite('asds');
                        setMission((prev) => ({
                          ...prev,
                          site: 'asds',
                          hop: false,
                          enforceDeckBounds: true,
                        }));
                      }}
                      className={`h-6 rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        site === 'asds' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      ASDS
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSite('lz1');
                        setMission((prev) => ({
                          ...prev,
                          site: 'lz1',
                          enforceDeckBounds: false,
                        }));
                      }}
                      className={`h-6 rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        site === 'lz1' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      LZ-1
                    </button>
                  </div>

                  <div className="flex items-center rounded-lg border border-border-default bg-surface/90 p-1 backdrop-blur-sm">
                    <button
                      type="button"
                      onClick={() => setSky('golden')}
                      title="Crépuscule Golden Hour"
                      aria-label="Crépuscule Golden Hour"
                      className={`flex h-6 w-6 items-center justify-center rounded transition-colors ${
                        sky === 'golden' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Sunset size={12} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSky('night')}
                      title="Nuit Opérationnelle"
                      aria-label="Nuit Opérationnelle"
                      className={`flex h-6 w-6 items-center justify-center rounded transition-colors ${
                        sky === 'night' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Moon size={12} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSky('day')}
                      title="Jour Clair"
                      aria-label="Jour Clair"
                      className={`flex h-6 w-6 items-center justify-center rounded transition-colors ${
                        sky === 'day' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Sun size={12} strokeWidth={1.75} />
                    </button>
                  </div>

                  <div className="hidden items-center gap-0.5 rounded-lg border border-border-default bg-surface/90 p-1 backdrop-blur-sm sm:flex">
                    <button
                      type="button"
                      onClick={() => setShowEngineering((v) => !v)}
                      title="Couche GNC (Grille / Cône / Plan LCvx) [E]"
                      className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        showEngineering ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Grid size={11} strokeWidth={1.75} />
                      <span>GNC</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowGhostEskf((v) => !v)}
                      title="Fantôme ESKF & Ellipsoïde 3σ [G]"
                      className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        showGhostEskf ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Eye size={11} strokeWidth={1.75} />
                      <span>ESKF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowVectors((v) => !v)}
                      title="Vecteurs Vent, Aéro, Vitesse & Poussée [V]"
                      className={`flex h-6 items-center justify-center rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        showVectors ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Compass size={11} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMcBundle((v) => !v)}
                      title="Faisceau 3D Monte-Carlo 100×"
                      className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        showMcBundle ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Crosshair size={11} strokeWidth={1.75} />
                      <span>MC</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPipEnabled((v) => !v)}
                      title="Double Caméra Picture-in-Picture [P]"
                      className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] font-medium transition-colors ${
                        pipEnabled ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <PictureInPicture2 size={11} strokeWidth={1.75} />
                      <span>PiP</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      const order: QualityPreset[] = ['cinema', 'balanced', 'performance'];
                      setQuality(order[(order.indexOf(quality) + 1) % order.length]);
                    }}
                    title="Qualité de rendu 3D (cliquer pour basculer)"
                    className="hidden h-8 items-center rounded-lg border border-border-default bg-surface/90 px-2 font-mono text-[10px] text-text-secondary backdrop-blur-sm hover:bg-hover hover:text-text-primary md:flex"
                  >
                    {quality === 'cinema' ? 'HD' : quality === 'balanced' ? 'STD' : 'PERF'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setCinemaMode((v) => !v)}
                    title={cinemaMode ? 'Quitter Mode Cinéma (F / Esc)' : 'Mode Cinéma Plein Écran (F)'}
                    aria-label={cinemaMode ? 'Quitter Mode Cinéma' : 'Activer Mode Cinéma'}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-default bg-surface/90 text-text-secondary backdrop-blur-sm transition-colors hover:bg-hover hover:text-text-primary"
                  >
                    {cinemaMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                  </button>
                </div>
              </div>
            )}

            {/* Optical Zoom Pill in Pont (Pad) Camera Mode (also works via mouse wheel / double-click reset) */}
            {cameraMode === 'pad' && !cinemaMode && (
              <div
                className={`pointer-events-auto absolute z-25 flex items-center gap-1 rounded-lg border border-border-default bg-surface/90 p-1 font-mono text-[10.5px] backdrop-blur-md ${
                  isWebcast ? 'top-14 right-4' : 'bottom-3 right-3'
                }`}
                style={!isWebcast && prefs.visibleModules.fpsMonitor ? { bottom: 38 } : undefined}
              >
                <button
                  type="button"
                  onClick={() => setPadZoom((z) => Math.max(0.5, Number((z / 1.25).toFixed(2))))}
                  title="Dézoomer caméra Pont (ou molette bas)"
                  aria-label="Dézoomer caméra Pont"
                  className="flex h-6 w-6 items-center justify-center rounded bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => setPadZoom(1.0)}
                  title="Réinitialiser zoom optique Pont (1.0× · double-clic sur la scène)"
                  className="h-6 rounded px-2 tabular-nums text-text-primary hover:bg-hover"
                >
                  PONT {padZoom.toFixed(1)}×
                </button>
                <button
                  type="button"
                  onClick={() => setPadZoom((z) => Math.min(5.0, Number((z * 1.25).toFixed(2))))}
                  title="Zoomer caméra Pont (ou molette haut)"
                  aria-label="Zoomer caméra Pont"
                  className="flex h-6 w-6 items-center justify-center rounded bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary"
                >
                  +
                </button>
              </div>
            )}

            {/* Startup / Refresh Centered 3D Welcome CTA -> Opens Mission Studio */}
            {showWelcomeCta && !studioOpen && !settingsOpen && !paletteOpen && !cinemaMode && (
              <div className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center p-4">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setStudioInitialTab('profiles');
                    setStudioOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setStudioInitialTab('profiles');
                      setStudioOpen(true);
                    }
                  }}
                  className="group pointer-events-auto relative flex max-w-[400px] cursor-pointer flex-col items-center rounded-xl border border-white/15 bg-black/78 px-7 py-5 text-center shadow-2xl backdrop-blur-md transition-all hover:border-accent/80 hover:bg-black/86 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <button
                    type="button"
                    aria-label="Fermer l'invite"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowWelcomeCta(false);
                    }}
                    className="absolute top-2.5 right-2.5 flex h-6 w-6 items-center justify-center rounded text-text-muted opacity-70 transition-colors hover:bg-white/10 hover:text-white hover:opacity-100"
                  >
                    <X size={13} />
                  </button>
                  <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[10px] tracking-[0.18em] text-accent uppercase">
                    <SlidersHorizontal size={11} strokeWidth={2} />
                    <span>Mission Studio · 6-DoF SIL</span>
                  </div>
                  <div className="text-[16px] font-semibold tracking-tight text-white">
                    Choisissez un profil de rentrée
                  </div>
                  <p className="mt-1 text-[12px] text-slate-300">
                    Cliquez pour ouvrir le Mission Studio, configurer vos ergols, Grid Fins ou Entry Burn et lancer le vol
                  </p>
                  <div className="mt-3.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-[12px] font-semibold text-accent-fg transition-colors group-hover:bg-accent-hover">
                    <Play size={11} fill="currentColor" />
                    <span>Ouvrir le Mission Studio</span>
                  </div>
                </div>
              </div>
            )}

            {/* Non-intrusive Start CTA when Engineer Mode starts paused on showcase frame (hidden when startup prompt is up) */}
            {!showWelcomeCta && !isWebcast && !cinemaMode && !isPlaying && isReplay && replayIdx > 0 && replayIdx < replayFrames.length - 1 && (
              <div className="pointer-events-none absolute right-0 bottom-4 left-0 flex justify-center">
                <button
                  type="button"
                  onClick={wsConnected ? handleStartLive : handleTogglePlay}
                  className="pointer-events-auto flex h-8 items-center gap-2 rounded-full bg-accent px-4 text-[12px] font-semibold text-accent-fg shadow-lg transition-colors hover:bg-accent-hover"
                >
                  <Play size={12} fill="currentColor" />
                  <span>{wsConnected ? 'Lancer le vol SIL en direct' : 'Démarrer le replay 3D'}</span>
                </button>
              </div>
            )}

            {/* Optional WebGL FPS / Frame-Time Monitor */}
            {prefs.visibleModules.fpsMonitor && (
              <div className="pointer-events-none absolute right-2.5 bottom-2.5 z-30 rounded-md border border-border-default bg-surface/85 px-2 py-1 font-mono text-[10.5px] tabular-nums text-text-secondary">
                {fpsStats.fps.toFixed(0)} FPS · {fpsStats.ms.toFixed(1)} ms
              </div>
            )}

            {/* Minimal HUD in Engineer Cinema Mode */}
            {!isWebcast && cinemaMode && currentFrame && (
              <div className="pointer-events-none absolute right-0 bottom-5 left-0 flex justify-center px-4">
                <div className="pointer-events-auto flex items-center gap-5 rounded-xl border border-border-default bg-surface/85 px-5 py-2.5 font-mono tabular-nums backdrop-blur-md">
                  <div>
                    <div className="text-[9.5px] uppercase text-text-muted">ALTITUDE</div>
                    <div className="text-[16px] font-semibold text-text-primary">
                      {currentFrame.truth.agl.toFixed(1)} <span className="text-[11px] text-text-muted">m</span>
                    </div>
                  </div>
                  <div className="h-7 w-px bg-border-default" />
                  <div>
                    <div className="text-[9.5px] uppercase text-text-muted">VITESSE</div>
                    <div className="text-[16px] font-semibold text-text-primary">
                      {Math.hypot(
                        currentFrame.truth.vel[0],
                        currentFrame.truth.vel[1],
                        currentFrame.truth.vel[2]
                      ).toFixed(1)}{' '}
                      <span className="text-[11px] text-text-muted">m/s</span>
                    </div>
                  </div>
                  <div className="h-7 w-px bg-border-default" />
                  <div>
                    <div className="text-[9.5px] uppercase text-text-muted">POUSSÉE</div>
                    <div className="text-[16px] font-semibold text-accent">
                      {(currentFrame.truth.throttle * 100).toFixed(0)}%
                    </div>
                  </div>
                  <div className="h-7 w-px bg-border-default" />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTogglePlay}
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-primary hover:bg-hover"
                    >
                      {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCinemaMode(false)}
                      className="h-7 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-secondary hover:text-text-primary"
                    >
                      Esc
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Drag & Drop Overlay */}
            {dragOver && (
              <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-canvas/85">
                <div className="text-center">
                  <div className="text-[14px] font-semibold text-text-primary">
                    Déposez un vol, un profil de mission ou un Monte-Carlo (.json)
                  </div>
                  <div className="mt-1 text-[12px] text-text-secondary">
                    Lecture et analyse 100 % locale et hors-ligne
                  </div>
                </div>
              </div>
            )}
          </div>

          {!isWebcast && !cinemaMode && prefs.visibleModules.phaseTimeline && (
            <MissionTimeline
              mode={currentFrame?.fsw.mode || 'STANDBY'}
              isReplay={isReplay}
              isPlaying={isPlaying}
              frames={fullFrames}
              currentIdx={activeIdx}
              markers={markers}
              onSeek={handleSeekFrame}
              onStep={(delta) => handleSeekFrame(activeIdx + delta)}
              onTogglePlay={handleTogglePlay}
            />
          )}
        </main>

        {!isWebcast && !cinemaMode && rightOpen && (
          <aside className="hidden w-[364px] shrink-0 border-l border-border-default bg-surface xl:block">
            {rightPanelContent}
          </aside>
        )}

        {/* Mobile Left Drawer */}
        {!isWebcast && mobileLeftOpen && (
          <div
            className="fixed inset-0 z-30 flex bg-canvas/70 lg:hidden"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setMobileLeftOpen(false);
            }}
          >
            <div className="flex h-full w-[304px] max-w-[86vw] flex-col border-r border-border-default bg-surface">
              <div className="flex h-11 items-center justify-between border-b border-border-default px-3">
                <span className="text-[12.5px] font-semibold text-text-primary">Instruments &amp; Mission</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileLeftOpen(false);
                      setStudioOpen(true);
                    }}
                    className="h-6 rounded border border-border-default bg-elevated px-2 text-[11px] text-text-primary"
                  >
                    Mission
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileLeftOpen(false)}
                    aria-label="Fermer"
                    className="text-text-muted hover:text-text-primary"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1">{leftPanelContent}</div>
            </div>
          </div>
        )}

        {/* Mobile Right Drawer */}
        {!isWebcast && mobileRightOpen && (
          <div
            className="fixed inset-0 z-30 flex justify-end bg-canvas/70 xl:hidden"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setMobileRightOpen(false);
            }}
          >
            <div className="flex h-full w-[356px] max-w-[90vw] flex-col border-l border-border-default bg-surface">
              <div className="flex h-11 items-center justify-between border-b border-border-default px-3">
                <span className="text-[12.5px] font-semibold text-text-primary">Télémétrie &amp; Analyse</span>
                <button
                  type="button"
                  onClick={() => setMobileRightOpen(false)}
                  aria-label="Fermer"
                  className="text-text-muted hover:text-text-primary"
                >
                  <X size={15} />
                </button>
              </div>
              <div className="min-h-0 flex-1">{rightPanelContent}</div>
            </div>
          </div>
        )}
      </div>

      {/* ===================== KEYBOARD SHORTCUTS OVERLAY (?) ===================== */}
      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 px-4"
          role="dialog"
          aria-modal="true"
          aria-label="Raccourcis clavier"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShortcutsOpen(false);
          }}
        >
          <div className="w-full max-w-[440px] overflow-hidden rounded-xl border border-border-strong bg-elevated">
            <div className="flex h-11 items-center justify-between border-b border-border-default px-4">
              <span className="text-[13px] font-semibold text-text-primary">Raccourcis Clavier (AZERTY / QWERTY)</span>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                className="text-text-muted hover:text-text-primary"
              >
                <X size={14} />
              </button>
            </div>
            <div className="divide-y divide-border-subtle p-3 text-[12px]">
              {[
                ['W', 'Basculer Webcast SpaceX / Ingénieur GNC'],
                ['Espace', 'Lecture / Pause'],
                ['R', 'Lancer / Relancer le vol'],
                ['1 – 6', 'Changer de caméra (Auto, Pont, Bord, Suivi, Tuyère, Libre)'],
                ['P', 'Activer / Masquer Double Caméra PiP'],
                ['Shift + Clic', 'Déporter la cible LCvx directement dans la scène 3D'],
                ['← / →', 'Image précédente / suivante (Replay)'],
                ['M', 'Activer / Couper audio moteur 60 FPS'],
                ['E / G / V', 'Afficher GNC / Fantôme ESKF / Vecteurs 3D'],
                ['F', 'Mode Cinéma plein écran'],
                ['Ctrl + K', 'Palette de commandes'],
                ['Ctrl + ,', 'Paramètres du logiciel'],
              ].map(([k, desc]) => (
                <div key={k} className="flex items-center justify-between gap-3 py-1.5">
                  <span className="text-text-secondary">{desc}</span>
                  <kbd className="kbd-badge shrink-0">{k}</kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================== MODALS ===================== */}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={commandItems} />
      <MissionStudioModal
        open={studioOpen}
        initialTab={studioInitialTab}
        onClose={() => setStudioOpen(false)}
        mission={mission}
        onChange={updateMissionProfile}
        customProfiles={customProfiles}
        onSaveProfile={saveCustomProfile}
        onDeleteProfile={deleteCustomProfile}
        onLaunch={handleStartLive}
        wsConnected={wsConnected}
        onLoadDemo={(k) => void loadDemo(k, false)}
        onImportJsonFile={handleImportJsonFile}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        prefs={prefs}
        onChange={(next) => {
          setPrefs(next);
          if (next.uiMode !== prefs.uiMode) setUiMode(next.uiMode);
          if (next.simulation.defaultCamera !== prefs.simulation.defaultCamera) {
            setCameraMode(next.simulation.defaultCamera);
          }
          if (next.simulation.defaultSky !== prefs.simulation.defaultSky) {
            setSky(next.simulation.defaultSky);
          }
          if (next.simulation.defaultQuality !== prefs.simulation.defaultQuality) {
            setQuality(next.simulation.defaultQuality);
          }
          if (next.simulation.defaultSpeed !== prefs.simulation.defaultSpeed) {
            handleSpeedChange(next.simulation.defaultSpeed);
          }
        }}
        onReset={resetPreferences}
        wsConnected={wsConnected}
        onReconnect={() => setWsAttempt((a) => a + 1)}
        gpuRenderer={gpuRenderer}
        fpsStats={fpsStats}
        onTestAudio={() => audioRef.current?.playTestTone()}
      />
      <InstallModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        canNativeInstall={installPrompt !== null}
        isStandalone={isStandalone}
        onTriggerNativeInstall={handleTriggerNativeInstall}
      />
    </div>
  );
};
