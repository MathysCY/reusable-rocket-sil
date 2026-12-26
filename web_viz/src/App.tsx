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
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Radar,
  Radio,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sun,
  Sunset,
  Target,
  TrendingDown,
  Video,
  Volume2,
  VolumeX,
  Wind,
  Wrench,
  X,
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
  Vec3Tuple,
  VehicleMeta,
} from './types';
import { BUILTIN_PROFILES, DEFAULT_MISSION, missionToWsPayload } from './state/missionProfiles';
import { useAppPreferences } from './state/useAppPreferences';
import { PlaybackEngineState, RocketScene } from './scene/RocketScene';
import { TelemetryPlots } from './telemetry/TelemetryPlots';
import { GlideSlopeChart } from './telemetry/GlideSlopeChart';
import { QualificationCard } from './telemetry/QualificationCard';
import { MonteCarloPanel } from './telemetry/MonteCarloPanel';
import { ComparePanel } from './telemetry/ComparePanel';
import { FlightInstruments } from './components/FlightInstruments';
import { MissionTimeline } from './components/MissionTimeline';
import { CommandItem, CommandPalette } from './components/CommandPalette';
import { MissionStudioModal } from './components/MissionStudioModal';
import { SettingsModal } from './components/SettingsModal';
import { InstallModal } from './components/InstallModal';
import { RocketAudioEngine } from './utils/audioEngine';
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
  initial_propellant_kg: 7500,
  height_m: 42,
  diameter_m: 3.7,
  leg_span_radius_m: 5.5,
  leg_touchdown_z_m: -1.2,
  max_thrust_vac_n: 850000,
  min_throttle: 0.45,
  isp_vac_s: 311,
  isp_sl_s: 282,
};

const FDIR_GNSS = 1 << 0;
const FDIR_TILT = 1 << 1;
const FDIR_FUEL = 1 << 2;
const FDIR_LCVX = 1 << 3;

function nowClock(): string {
  return new Date().toTimeString().slice(0, 8);
}

function findShowcaseFrameIndex(frames: TelemetryFrame[]): number {
  if (frames.length < 10) return 0;
  const idx = frames.findIndex((f) => f.truth.throttle > 0.3 && f.truth.agl < 170 && f.truth.agl > 35);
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
  const audioRef = useRef<RocketAudioEngine | null>(null);
  const recorderRef = useRef<CanvasVideoRecorder | null>(null);
  const eventCounterRef = useRef(1);

  // Zero-rerender 60-144 FPS WebGL animation refs
  const smoothFrameRef = useRef<TelemetryFrame | null>(null);
  const liveHistoryRef = useRef<TelemetryFrame[]>([]);
  const lastLiveHudFlushRef = useRef(0);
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

  const handleCanvasReady = useCallback((el: HTMLCanvasElement) => {
    canvasRef.current = el;
  }, []);

  // Connection & PWA state
  const [wsConnected, setWsConnected] = useState(false);
  const [wsAttempt, setWsAttempt] = useState(0);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);

  // Mission & Simulation State
  const [mission, setMission] = useState<MissionProfile>(DEFAULT_MISSION);
  const [speed, setSpeed] = useState(1.0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isReplay, setIsReplay] = useState(false);
  const [vehicle, setVehicle] = useState<VehicleMeta>(DEFAULT_VEHICLE);
  const [targetPad, setTargetPad] = useState<Vec3Tuple>([0, 0, 0]);
  const [history, setHistory] = useState<TelemetryFrame[]>([]);
  const [replayFrames, setReplayFrames] = useState<TelemetryFrame[]>([]);
  const [replayIdx, setReplayIdx] = useState(0);
  const [outcome, setOutcome] = useState<FlightOutcome | null>(null);

  // 3D Viewport Visual Settings
  const [cameraMode, setCameraMode] = useState<CameraMode>('track');
  const [site, setSite] = useState<LandingSite>('asds');
  const [sky, setSky] = useState<SkyPreset>('golden');
  const [quality, setQuality] = useState<QualityPreset>('cinema');
  const [showEngineering, setShowEngineering] = useState(false);
  const [showGhostEskf, setShowGhostEskf] = useState(false);
  const [showVectors, setShowVectors] = useState(false);
  const [showMcBundle, setShowMcBundle] = useState(false);

  // Panels, Modals & FPS
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [mobileLeftOpen, setMobileLeftOpen] = useState(false);
  const [mobileRightOpen, setMobileRightOpen] = useState(false);
  const [cinemaMode, setCinemaMode] = useState(false);
  const [rightTab, setRightTab] = useState<'telemetry' | 'profile' | 'montecarlo' | 'compare'>('telemetry');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [fpsStats, setFpsStats] = useState<{ fps: number; ms: number }>({ fps: 60, ms: 16.6 });

  // Audio & Capture
  const [audioOn, setAudioOn] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  // Monte-Carlo, Compare, Errors, Logs
  const [mcData, setMcData] = useState<MonteCarloData | null>(null);
  const [mcLoading, setMcLoading] = useState(false);
  const [selectedMcRunId, setSelectedMcRunId] = useState<number | null>(null);

  const [compareData, setCompareData] = useState<CompareData | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [showCompareOverlay, setShowCompareOverlay] = useState(true);
  const [compareActiveSide, setCompareActiveSide] = useState<'lcvx' | 'zemzev'>('lcvx');

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [eventLog, setEventLog] = useState<EventEntry[]>([
    { id: 0, timeLabel: nowClock(), level: 'info', text: 'Control Room SIL v3 initialisé.' },
  ]);

  const pushEvent = useCallback((text: string, level: EventEntry['level'] = 'info', simTime?: number) => {
    const id = eventCounterRef.current++;
    setEventLog((prev) => [{ id, timeLabel: nowClock(), simTime, level, text }, ...prev].slice(0, 16));
  }, []);

  const handleFpsSample = useCallback((fps: number, ms: number) => {
    setFpsStats({ fps, ms });
  }, []);

  // Init audio & recorder
  useEffect(() => {
    audioRef.current = new RocketAudioEngine();
    recorderRef.current = new CanvasVideoRecorder();
    return () => {
      audioRef.current?.dispose();
      recorderRef.current?.stop();
    };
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
      setVehicle(bundle.vehicle);
      setTargetPad(bundle.target_pad || [0, 0, 0]);
      setReplayFrames(bundle.frames);
      setOutcome(bundle.outcome || null);
      setIsReplay(true);
      const startIdx = startPausedAtShowcase ? findShowcaseFrameIndex(bundle.frames) : 0;
      setReplayPosition(bundle.frames, startIdx, !startPausedAtShowcase);
      pushEvent(
        `${label} chargé (${bundle.frames.length} frames${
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
          label: 'Démo Orbital LCvx',
        },
        hopper_hop: {
          api: '/api/demo/flight_hopper_hop.json',
          staticPath: '/demos/flight_hopper_hop.json',
          label: 'Démo Hopper 500 m',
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
            setRightTab('montecarlo');
            pushEvent(`Campagne Monte-Carlo (${data.summary.total_runs}×) chargée.`, 'ok');
          }
        } else {
          if (demoKey === 'orbital_lcvx') setMission({ ...BUILTIN_PROFILES[0] });
          else if (demoKey === 'hopper_hop') setMission({ ...BUILTIN_PROFILES[5] });
          loadFlightBundle(data as FlightBundle, map.label, initial);
        }
      } catch {
        if (!initial) setErrorBanner(`Impossible de charger ${map.label}.`);
      }
    },
    [loadFlightBundle, pushEvent]
  );

  useEffect(() => {
    void loadDemo('orbital_lcvx', true);
    void loadDemo('mc_100', true);
  }, [loadDemo]);

  // WebSocket bridge to SIL C++20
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
      setIsPlaying((prev) => (isReplay ? prev : false));
      setMcLoading(false);
      setCompareLoading(false);
    };

    ws.onerror = () => {};

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'init_ack') {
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
          setOutcome(null);
          setIsReplay(false);
          setIsPlaying(true);
          setErrorBanner(null);
          pushEvent(
            `Vol SIL démarré (${msg.vehicle.name} · ${msg.vehicle.initial_propellant_kg.toFixed(0)} kg · ${msg.guidance})`,
            'info'
          );
        } else if (msg.type === 'frame') {
          const fr: TelemetryFrame = msg.frame;
          const now = performance.now();
          const pb = playbackRef.current;

          pb.liveQueue.push(fr);
          if (!smoothFrameRef.current) smoothFrameRef.current = fr;
          liveHistoryRef.current.push(fr);

          const hudMs = Math.max(45, 1000 / Math.max(4, prefs.sil.hudRefreshHz));
          if (!msg.active || liveHistoryRef.current.length === 1 || now - lastLiveHudFlushRef.current >= hudMs) {
            lastLiveHudFlushRef.current = now;
            setHistory([...liveHistoryRef.current]);
          }

          if (!msg.active) {
            pb.liveEnded = true;
            pb.isPlaying = false;
            setIsPlaying(false);
            if (msg.outcome) {
              setOutcome(msg.outcome);
              pushEvent(
                msg.outcome.success
                  ? `PASS — Posé à ${msg.outcome.pos_error_m.toFixed(2)} m (Vz=${msg.outcome.vz_touchdown_m_s.toFixed(2)} m/s)`
                  : `FAIL (${msg.outcome.failure_reason}) — err=${msg.outcome.pos_error_m.toFixed(2)} m`,
                msg.outcome.success ? 'ok' : 'danger',
                fr.t
              );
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
        } else if (msg.type === 'error') {
          setMcLoading(false);
          setCompareLoading(false);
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
  }, [prefs.sil.wsUrl, prefs.sil.hudRefreshHz, wsAttempt, pushEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    playbackRef.current.speed = speed;
  }, [speed]);

  const handleReplayUiSync = useCallback((index: number, finished: boolean) => {
    setReplayIdx(index);
    if (finished) setIsPlaying(false);
  }, []);

  const sendWs = useCallback((payload: object) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const handleStartLive = useCallback(() => {
    if (!wsConnected) {
      if (replayFrames.length > 0) {
        setIsReplay(true);
        setReplayPosition(replayFrames, 0, true);
        pushEvent('Mode Autonome : redémarrage du replay actif.', 'info');
      }
      return;
    }
    setShowMcBundle(false);
    setIsReplay(false);
    sendWs({
      type: 'start',
      ...missionToWsPayload(mission, speed),
    });
  }, [wsConnected, replayFrames, setReplayPosition, sendWs, mission, speed, pushEvent]);

  const handleTogglePlay = useCallback(() => {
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
      pushEvent(`Calcul Monte-Carlo ${runs}× lancé (${mission.profile} · ${mission.guidance})...`, 'info');
      sendWs({
        type: 'run_mc',
        profile: mission.profile,
        guidance: mission.guidance,
        runs,
        seed: 20261221,
      });
    },
    [wsConnected, mission, sendWs, pushEvent]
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
            setRightTab('montecarlo');
            setErrorBanner(null);
            pushEvent(`Import Monte-Carlo (${parsed.summary.total_runs}×) : ${file.name}`, 'ok');
          } else if (parsed.frames && parsed.vehicle) {
            setErrorBanner(null);
            loadFlightBundle(parsed as FlightBundle, file.name, false);
          } else if (parsed.initialPropellantKg && parsed.profile) {
            const p = { ...(parsed as MissionProfile), id: `import-${Date.now()}`, builtin: false };
            saveCustomProfile(p);
            setMission(p);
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
    [loadFlightBundle, saveCustomProfile, pushEvent]
  );

  const handleToggleAudio = useCallback(() => {
    if (!audioRef.current) return;
    const next = audioRef.current.setEnabled(!audioOn);
    setAudioOn(next);
    pushEvent(next ? 'Audio moteur WebAudio activé.' : 'Audio moteur coupé.', 'info');
  }, [audioOn, pushEvent]);

  const handleSnapshot = useCallback(() => {
    const ok = captureCanvasPng(canvasRef.current, `${vehicle.name}_${site}`);
    if (ok) pushEvent('Capture HD PNG téléchargée.', 'ok');
    else setErrorBanner('Impossible de capturer le viewport WebGL.');
  }, [vehicle.name, site, pushEvent]);

  const handleToggleRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (isRecording) {
      rec.stop();
      setIsRecording(false);
      pushEvent('Vidéo WebM enregistrée et téléchargée.', 'ok');
    } else if (canvasRef.current) {
      const started = rec.start(canvasRef.current);
      if (started) {
        setIsRecording(true);
        pushEvent('Enregistrement vidéo WebM démarré (VP8 30 FPS).', 'warn');
      } else {
        setErrorBanner('Enregistrement vidéo MediaRecorder indisponible.');
      }
    }
  }, [isRecording, pushEvent]);

  // Derived active frames & markers
  const activeFrames = useMemo(
    () => (isReplay ? replayFrames.slice(0, replayIdx + 1) : history),
    [isReplay, replayFrames, replayIdx, history]
  );
  const currentFrame = activeFrames.length > 0 ? activeFrames[activeFrames.length - 1] : null;
  const markers = useMemo(
    () => (isReplay ? extractTimelineMarkers(replayFrames) : []),
    [isReplay, replayFrames]
  );

  const compareTrail = useMemo(() => {
    if (!compareData || !showCompareOverlay) return undefined;
    const other = compareActiveSide === 'lcvx' ? compareData.zemzev.frames : compareData.lcvx.frames;
    return other.map((f) => f.truth.nozzle_pos);
  }, [compareData, showCompareOverlay, compareActiveSide]);

  useEffect(() => {
    if (!audioRef.current) return;
    if (currentFrame) {
      audioRef.current.update(
        currentFrame.truth.throttle,
        currentFrame.truth.agl,
        currentFrame.truth.rcs_nm,
        currentFrame.truth.legs_contact,
        isPlaying
      );
    } else {
      audioRef.current.update(0, 1000, 0, 0, false);
    }
  }, [currentFrame, isPlaying]);

  // Global keyboard shortcuts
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
        if (cinemaMode) setCinemaMode(false);
        setMobileLeftOpen(false);
        setMobileRightOpen(false);
        return;
      }

      if (paletteOpen || studioOpen || settingsOpen || installModalOpen) return;

      const k = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === 'ArrowLeft' && isReplay) {
        e.preventDefault();
        setReplayPosition(replayFrames, replayIdx - 1, false);
      } else if (e.key === 'ArrowRight' && isReplay) {
        e.preventDefault();
        setReplayPosition(replayFrames, replayIdx + 1, false);
      } else if (k === '1') setCameraMode('track');
      else if (k === '2') setCameraMode('pad');
      else if (k === '3') setCameraMode('onboard');
      else if (k === '4') setCameraMode('nozzle');
      else if (k === '5') setCameraMode('drone');
      else if (k === '6') setCameraMode('free');
      else if (k === 'f') setCinemaMode((v) => !v);
      else if (k === '[') setLeftOpen((v) => !v);
      else if (k === ']') setRightOpen((v) => !v);
      else if (k === 'g') setShowGhostEskf((v) => !v);
      else if (k === 'v') setShowVectors((v) => !v);
      else if (k === 'e') setShowEngineering((v) => !v);
      else if (k === 'm') handleToggleAudio();
      else if (k === 'r') handleStartLive();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    cinemaMode,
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
        id: 'open-studio',
        group: 'Mission & Configuration',
        label: 'Ouvrir Mission Studio (Ergols, Profils, 6-DoF)',
        hint: `${mission.initialPropellantKg} kg`,
        action: () => setStudioOpen(true),
      },
      {
        id: 'open-settings',
        group: 'Mission & Configuration',
        label: 'Ouvrir Paramètres (Thème, Modules, Rendu)',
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
        hint: 'C++ 12 threads',
        disabled: !wsConnected,
        action: () => handleRunMc(100),
      },
      {
        id: 'run-compare',
        group: 'Analyse GNC',
        label: 'Comparer A/B : LCvx vs ZEM/ZEV',
        hint: `${mission.initialPropellantKg} kg · Seed #${mission.seed}`,
        disabled: !wsConnected,
        action: handleRunCompare,
      },
      {
        id: 'inject-divert',
        group: 'Perturbations Live',
        label: 'Déport Cible en Vol (Pad Divert +22 m)',
        disabled: !canInjectFault,
        action: () => sendWs({ type: 'set_target_pad', x: targetPad[0] + 18, y: targetPad[1] - 12 }),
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
        id: 'cam-1',
        group: 'Caméras 3D',
        label: 'Caméra Suivi Orbite',
        shortcut: '1',
        action: () => setCameraMode('track'),
      },
      {
        id: 'cam-2',
        group: 'Caméras 3D',
        label: 'Caméra Sol Téléobjectif (Pad)',
        shortcut: '2',
        action: () => setCameraMode('pad'),
      },
      {
        id: 'cam-3',
        group: 'Caméras 3D',
        label: 'Caméra Embarquée Interstage',
        shortcut: '3',
        action: () => setCameraMode('onboard'),
      },
      {
        id: 'cam-4',
        group: 'Caméras 3D',
        label: 'Caméra Tuyère / Jambes TVC',
        shortcut: '4',
        action: () => setCameraMode('nozzle'),
      },
      {
        id: 'cam-5',
        group: 'Caméras 3D',
        label: 'Caméra Drone Cinéma',
        shortcut: '5',
        action: () => setCameraMode('drone'),
      },
      {
        id: 'theme-mono',
        group: 'Apparence',
        label: 'Style : Monochrome Avionique (Carbon OLED)',
        action: () => setPrefs((p) => ({ ...p, theme: 'carbon', accent: 'mono', radiusStyle: 'sharp' })),
      },
      {
        id: 'theme-blue',
        group: 'Apparence',
        label: 'Style : Obsidian Pro (Bleu Télémétrie)',
        action: () => setPrefs((p) => ({ ...p, theme: 'obsidian', accent: 'blue', radiusStyle: 'balanced' })),
      },
      {
        id: 'toggle-fps',
        group: 'Apparence',
        label: prefs.visibleModules.fpsMonitor ? 'Masquer Moniteur FPS' : 'Afficher Moniteur FPS WebGL',
        action: () =>
          setPrefs((p) => ({
            ...p,
            visibleModules: { ...p.visibleModules, fpsMonitor: !p.visibleModules.fpsMonitor },
          })),
      },
      {
        id: 'toggle-cinema',
        group: 'Apparence',
        label: cinemaMode ? 'Quitter Mode Cinéma' : 'Activer Mode Cinéma Plein Écran',
        shortcut: 'F',
        action: () => setCinemaMode((v) => !v),
      },
      {
        id: 'toggle-audio',
        group: 'Audio & Export',
        label: audioOn ? 'Couper Audio Moteur' : 'Activer Audio Moteur WebAudio',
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
        id: 'install-pwa',
        group: 'Application',
        label: 'Installer Rocket SIL en Application Bureau (PWA)',
        action: () => setInstallModalOpen(true),
      },
    ],
    [
      mission,
      wsConnected,
      isPlaying,
      canInjectFault,
      targetPad,
      prefs.visibleModules.fpsMonitor,
      cinemaMode,
      audioOn,
      isRecording,
      handleStartLive,
      handleTogglePlay,
      handleRunMc,
      handleRunCompare,
      sendWs,
      setPrefs,
      handleToggleAudio,
      handleSnapshot,
      handleToggleRecording,
    ]
  );

  // Left Panel Content (Avionics Instruments + 6 Live Faults + Event Console)
  const leftPanelContent = (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      <FlightInstruments
        frame={currentFrame}
        vehicle={vehicle}
        targetPad={targetPad}
        units={prefs.units}
        visible={prefs.visibleModules}
      />

      {/* Active FDIR Warning Flags */}
      {currentFrame && currentFrame.fsw.fdir !== 0 && (
        <div className="flex flex-wrap gap-1.5">
          {(currentFrame.fsw.fdir & FDIR_GNSS) !== 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-status-warn/35 bg-status-warn/10 px-2 py-0.5 font-mono text-[10px] text-status-warn">
              <span className="h-1.5 w-1.5 rounded-full bg-status-warn" /> GNSS LOST
            </span>
          )}
          {(currentFrame.fsw.fdir & FDIR_TILT) !== 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-status-danger/35 bg-status-danger/10 px-2 py-0.5 font-mono text-[10px] text-status-danger">
              <span className="h-1.5 w-1.5 rounded-full bg-status-danger" /> HIGH TILT
            </span>
          )}
          {(currentFrame.fsw.fdir & FDIR_FUEL) !== 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-status-warn/35 bg-status-warn/10 px-2 py-0.5 font-mono text-[10px] text-status-warn">
              <span className="h-1.5 w-1.5 rounded-full bg-status-warn" /> LOW PROP
            </span>
          )}
          {(currentFrame.fsw.fdir & FDIR_LCVX) !== 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-accent/35 bg-accent-muted px-2 py-0.5 font-mono text-[10px] text-accent">
              LCVX FB
            </span>
          )}
        </div>
      )}

      {/* 6 Live SIL Perturbations & Divert */}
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
              onClick={() => {
                const rad = (mission.windDirDeg * Math.PI) / 180;
                sendWs({
                  type: 'inject_gust',
                  vx: mission.gustAmp * Math.cos(rad),
                  vy: mission.gustAmp * Math.sin(rad),
                  duration_s: mission.gustDuration,
                });
              }}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Wind size={12} strokeWidth={1.75} className="shrink-0 text-status-warn" aria-hidden="true" />
              <span className="truncate">Rafale +{mission.gustAmp}</span>
            </button>

            <button
              type="button"
              disabled={!canInjectFault}
              onClick={() => sendWs({ type: 'inject_gnss_dropout', duration_s: mission.gnssDropoutDuration })}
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
              <span className="truncate">TVC {mission.tvcBiasY >= 0 ? '+' : ''}{mission.tvcBiasY}°</span>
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
              onClick={() => sendWs({ type: 'set_target_pad', x: targetPad[0] + 18, y: targetPad[1] - 12 })}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11px] text-text-primary transition-colors hover:border-accent hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Target size={12} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate">Divert +22m</span>
            </button>
          </div>
        </div>
      )}

      {/* Compact Qualification Pill (click opens full Scorecard tab) */}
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
          <div className="max-h-[90px] space-y-1 overflow-y-auto">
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

  // Right Inspector Panel (4 Pro Tabs)
  const rightPanelContent = (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="grid shrink-0 grid-cols-4 gap-1 border-b border-border-default p-1.5">
        {[
          { key: 'telemetry' as const, label: 'Courbes', icon: Activity },
          { key: 'profile' as const, label: 'Qualif', icon: TrendingDown },
          { key: 'montecarlo' as const, label: 'MC 100×', icon: BarChart3 },
          { key: 'compare' as const, label: 'A/B', icon: GitCompareArrows },
        ].map((t) => {
          const Icon = t.icon;
          const active = rightTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setRightTab(t.key)}
              className={`flex h-7 items-center justify-center gap-1 rounded-md text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                active
                  ? 'bg-active text-text-primary'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <Icon size={12} strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {rightTab === 'telemetry' && (
          <TelemetryPlots
            history={activeFrames}
            vehicle={vehicle}
            visibleCharts={prefs.visibleCharts}
            onSeekIdx={isReplay ? (idx) => setReplayPosition(replayFrames, idx, false) : undefined}
            onStartFlight={handleStartLive}
          />
        )}
        {rightTab === 'profile' && (
          <div className="space-y-3">
            <GlideSlopeChart history={activeFrames} targetPad={targetPad} />
            <QualificationCard
              outcome={outcome}
              vehicle={vehicle}
              guidance={currentFrame?.fsw.guidance || mission.guidance.toUpperCase()}
            />
          </div>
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
          {activeFrames.length} frames · {vehicle.name}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={activeFrames.length === 0}
            onClick={() => exportTelemetryCsv(activeFrames, vehicle.name)}
            className="flex h-6 items-center gap-1 rounded border border-border-default bg-surface px-2 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-40"
          >
            <FileSpreadsheet size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            disabled={activeFrames.length === 0}
            onClick={() =>
              exportFlightJson(activeFrames, vehicle, targetPad, mission.guidance.toUpperCase(), outcome)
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
      {/* ===================== CLEAN PRO TOPBAR (44px, ZERO NATIVE OS SELECTS) ===================== */}
      {!cinemaMode && (
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border-default bg-surface px-2.5">
          {/* Left: Sidebar Toggle, Brand & SIL Status */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (window.innerWidth < 1024) setMobileLeftOpen((v) => !v);
                else setLeftOpen((v) => !v);
              }}
              aria-label="Afficher ou masquer les instruments"
              title="Instruments ([)"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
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
              onClick={() => {
                if (!wsConnected) setWsAttempt((a) => a + 1);
                else setSettingsOpen(true);
              }}
              title={wsConnected ? 'Banc SIL C++20 connecté' : 'Mode autonome hors-ligne — cliquer pour relier'}
              className="hidden h-6 shrink-0 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 font-mono text-[10.5px] text-text-secondary transition-colors hover:bg-hover sm:inline-flex"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${wsConnected ? 'bg-status-ok' : 'bg-text-muted'}`}
              />
              <span>{wsConnected ? 'SIL LIVE' : 'AUTONOME'}</span>
            </button>
          </div>

          {/* Center: Mission Selector Pill + Quick Guidance Toggle + Command Palette */}
          <div className="hidden min-w-0 items-center gap-1.5 md:flex">
            <button
              type="button"
              onClick={() => setStudioOpen(true)}
              title="Ouvrir Mission Studio (Ergols, Profils, Conditions 6-DoF)"
              className="flex h-7 max-w-[280px] items-center gap-2 rounded-md border border-border-default bg-elevated px-2.5 text-[12px] text-text-primary transition-colors hover:border-border-strong hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <SlidersHorizontal size={12} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate font-medium">{mission.name}</span>
              <span className="hidden shrink-0 font-mono text-[10.5px] tabular-nums text-text-muted xl:inline">
                {mission.initialPropellantKg} kg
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
              className="flex h-7 items-center gap-2 rounded-md border border-border-default bg-elevated px-2 text-[12px] text-text-muted transition-colors hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Command size={12} strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden lg:inline">Commandes</span>
              <kbd className="kbd-badge">Ctrl K</kbd>
            </button>
          </div>

          {/* Right: Playback, Media, Settings, Install & Primary Launch CTA */}
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="hidden items-center rounded-md border border-border-default bg-elevated p-0.5 sm:flex">
              {[0.5, 1, 2].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => handleSpeedChange(s)}
                  className={`h-5.5 rounded px-1.5 font-mono text-[11px] tabular-nums transition-colors ${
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
              className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {isPlaying ? <Pause size={13} strokeWidth={1.75} aria-hidden="true" /> : <Play size={13} strokeWidth={1.75} aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={handleToggleAudio}
              aria-label={audioOn ? 'Couper audio moteur' : 'Activer audio moteur'}
              title="Audio moteur WebAudio (M)"
              className={`hidden h-7 w-7 items-center justify-center rounded-md border transition-colors sm:flex ${
                audioOn
                  ? 'border-accent bg-accent-muted text-text-primary'
                  : 'border-border-default bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              {audioOn ? <Volume2 size={13} strokeWidth={1.75} aria-hidden="true" /> : <VolumeX size={13} strokeWidth={1.75} aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={handleSnapshot}
              aria-label="Capture photo HD PNG"
              title="Capture HD PNG"
              className="hidden h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary lg:flex"
            >
              <Camera size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleToggleRecording}
              aria-label={isRecording ? 'Arrêter enregistrement vidéo' : 'Enregistrer vidéo WebM'}
              title={isRecording ? 'Arrêter enregistrement' : 'Enregistrer vidéo WebM'}
              className={`hidden h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors lg:flex ${
                isRecording
                  ? 'border-status-danger bg-status-danger/15 text-status-danger'
                  : 'border-border-default bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <Video size={13} strokeWidth={1.75} aria-hidden="true" />
              {isRecording && <span className="font-mono">REC</span>}
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Paramètres du logiciel"
              title="Paramètres (Ctrl+,)"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Settings size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>

            {!isStandalone && (
              <button
                type="button"
                onClick={() => setInstallModalOpen(true)}
                title="Installer la Web App sur votre bureau"
                className="hidden h-7 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-2 text-[11.5px] font-medium text-text-secondary transition-colors hover:border-border-strong hover:bg-hover hover:text-text-primary xl:flex"
              >
                <Download size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>Installer</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleStartLive}
              className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />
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
              className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <PanelRight size={14} strokeWidth={1.75} aria-hidden="true" />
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
            <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0 text-status-danger" aria-hidden="true" />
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
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* ===================== MAIN WORKSPACE ===================== */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!cinemaMode && leftOpen && (
          <aside className="hidden w-[290px] shrink-0 border-r border-border-default bg-surface lg:block">
            {leftPanelContent}
          </aside>
        )}

        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
          <div className="relative min-h-0 flex-1">
            <RocketScene
              frameRef={smoothFrameRef}
              playbackRef={playbackRef}
              onReplayUiSync={handleReplayUiSync}
              compareTrail={compareTrail}
              vehicle={vehicle}
              targetPad={targetPad}
              cameraMode={cameraMode}
              site={site}
              sky={sky}
              quality={quality}
              fov={prefs.render3d.fov}
              cameraShakeScale={prefs.render3d.cameraShake / 100}
              showGroundParticles={prefs.render3d.groundParticles}
              shadowsEnabled={prefs.render3d.shadows}
              jitterBufferMs={prefs.sil.jitterBufferMs}
              hudRefreshHz={prefs.sil.hudRefreshHz}
              fpsMonitorEnabled={prefs.visibleModules.fpsMonitor}
              onFpsSample={handleFpsSample}
              showEngineering={showEngineering}
              showGhostEskf={showGhostEskf}
              showVectors={showVectors}
              showMcBundle={showMcBundle}
              mcData={mcData}
              selectedMcRunId={selectedMcRunId}
              onCanvasReady={handleCanvasReady}
            />

            {/* Floating 3D Viewport Controls (toggleable via Settings) */}
            {prefs.visibleModules.viewportBar && (
              <div className="pointer-events-none absolute top-2.5 right-2.5 left-2.5 flex flex-wrap items-start justify-between gap-2">
                <div className="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border-default bg-surface/90 p-1">
                  {(
                    [
                      ['track', 'Suivi'],
                      ['pad', 'Pad'],
                      ['onboard', 'Interstage'],
                      ['nozzle', 'Tuyère'],
                      ['drone', 'Drone'],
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

                <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center rounded-lg border border-border-default bg-surface/90 p-1">
                    <button
                      type="button"
                      onClick={() => setSite('asds')}
                      className={`h-6 rounded px-2 text-[11px] font-medium transition-colors ${
                        site === 'asds' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      ASDS
                    </button>
                    <button
                      type="button"
                      onClick={() => setSite('lz1')}
                      className={`h-6 rounded px-2 text-[11px] font-medium transition-colors ${
                        site === 'lz1' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      LZ-1
                    </button>
                  </div>

                  <div className="flex items-center rounded-lg border border-border-default bg-surface/90 p-1">
                    <button
                      type="button"
                      onClick={() => setSky('golden')}
                      title="Crépuscule Golden Hour"
                      aria-label="Crépuscule Golden Hour"
                      className={`flex h-6 w-6 items-center justify-center rounded transition-colors ${
                        sky === 'golden' ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Sunset size={13} strokeWidth={1.75} aria-hidden="true" />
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
                      <Moon size={13} strokeWidth={1.75} aria-hidden="true" />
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
                      <Sun size={13} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="hidden items-center gap-0.5 rounded-lg border border-border-default bg-surface/90 p-1 sm:flex">
                    <button
                      type="button"
                      onClick={() => setShowEngineering((v) => !v)}
                      title="Couche GNC (Grille / Plan LCvx / Traces) [E]"
                      className={`flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors ${
                        showEngineering ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Grid size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>GNC</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowGhostEskf((v) => !v)}
                      title="Fantôme ESKF & Ellipsoïde 3σ [G]"
                      className={`flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors ${
                        showGhostEskf ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Eye size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>ESKF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowVectors((v) => !v)}
                      title="Vecteurs Vent & Aéro [V]"
                      className={`flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors ${
                        showVectors ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Compass size={12} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMcBundle((v) => !v)}
                      title="Faisceau 3D Monte-Carlo 100×"
                      className={`flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors ${
                        showMcBundle ? 'bg-accent-muted text-text-primary' : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      <Crosshair size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>MC</span>
                    </button>
                  </div>

                  <div
                    className="hidden items-center rounded-lg border border-border-default bg-surface/90 p-1 md:flex"
                    role="group"
                    aria-label="Qualité de rendu 3D"
                  >
                    {(
                      [
                        ['cinema', 'Cinéma'],
                        ['balanced', 'Équilibré'],
                        ['performance', 'Perf'],
                      ] as Array<[QualityPreset, string]>
                    ).map(([q, label]) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setQuality(q)}
                        className={`h-6 rounded px-2 text-[11px] font-medium transition-colors ${
                          quality === q ? 'bg-active text-text-primary' : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => setCinemaMode((v) => !v)}
                    title={cinemaMode ? 'Quitter Mode Cinéma (F / Esc)' : 'Mode Cinéma Plein Écran (F)'}
                    aria-label={cinemaMode ? 'Quitter Mode Cinéma' : 'Activer Mode Cinéma'}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-default bg-surface/90 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                  >
                    {cinemaMode ? (
                      <Minimize2 size={13} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={13} strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Optional WebGL FPS / Frame-Time Monitor */}
            {prefs.visibleModules.fpsMonitor && (
              <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-md border border-border-default bg-surface/85 px-2 py-1 font-mono text-[10.5px] tabular-nums text-text-secondary">
                {fpsStats.fps.toFixed(0)} FPS · {fpsStats.ms.toFixed(1)} ms
              </div>
            )}

            {/* Minimal Webcast HUD in Cinema Mode */}
            {cinemaMode && currentFrame && (
              <div className="pointer-events-none absolute right-0 bottom-5 left-0 flex justify-center px-4">
                <div className="pointer-events-auto flex items-center gap-5 rounded-xl border border-border-default bg-surface/85 px-5 py-2.5 font-mono tabular-nums">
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
              <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-canvas/85">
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

          {!cinemaMode && prefs.visibleModules.phaseTimeline && (
            <MissionTimeline
              mode={currentFrame?.fsw.mode || 'STANDBY'}
              isReplay={isReplay}
              isPlaying={isPlaying}
              frames={isReplay ? replayFrames : history}
              currentIdx={isReplay ? replayIdx : Math.max(0, history.length - 1)}
              markers={markers}
              onSeek={(idx) => setReplayPosition(replayFrames, idx, false)}
              onStep={(delta) => setReplayPosition(replayFrames, replayIdx + delta, false)}
              onTogglePlay={handleTogglePlay}
            />
          )}
        </main>

        {!cinemaMode && rightOpen && (
          <aside className="hidden w-[360px] shrink-0 border-l border-border-default bg-surface xl:block">
            {rightPanelContent}
          </aside>
        )}

        {/* Mobile Left Drawer */}
        {mobileLeftOpen && (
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
        {mobileRightOpen && (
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

      {/* ===================== MODALS ===================== */}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={commandItems} />
      <MissionStudioModal
        open={studioOpen}
        onClose={() => setStudioOpen(false)}
        mission={mission}
        onChange={setMission}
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
        onChange={setPrefs}
        onReset={resetPreferences}
        wsConnected={wsConnected}
        onReconnect={() => setWsAttempt((a) => a + 1)}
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
