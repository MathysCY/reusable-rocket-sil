import React, { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Compass,
  Download,
  Flame,
  FolderOpen,
  LucideIcon,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
  Wind,
  X,
} from 'lucide-react';
import { MissionProfile } from '../types';
import {
  BUILTIN_PROFILES,
  computeMissionFeasibility,
  DEFAULT_MISSION,
} from '../state/missionProfiles';

export type StudioTab = 'profiles' | 'vehicle' | 'initial' | 'atmosphere' | 'demos';

interface MissionStudioModalProps {
  open: boolean;
  initialTab?: StudioTab;
  onClose: () => void;
  mission: MissionProfile;
  onChange: (next: MissionProfile) => void;
  customProfiles: MissionProfile[];
  onSaveProfile: (p: MissionProfile) => void;
  onDeleteProfile: (id: string) => void;
  onLaunch: () => void;
  wsConnected: boolean;
  onLoadDemo: (demoKey: 'orbital_lcvx' | 'hopper_hop' | 'mc_100') => void;
  onImportJsonFile: (file: File) => void;
}

export const MissionStudioModal: React.FC<MissionStudioModalProps> = ({
  open,
  initialTab = 'profiles',
  onClose,
  mission,
  onChange,
  customProfiles,
  onSaveProfile,
  onDeleteProfile,
  onLaunch,
  wsConnected,
  onLoadDemo,
  onImportJsonFile,
}) => {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [saveName, setSaveName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const feasibility = useMemo(() => computeMissionFeasibility(mission), [mission]);

  // Only reset active tab when the modal transitions from closed -> open (NEVER on parent re-renders!)
  useEffect(() => {
    if (open) {
      setTab(initialTab);
    } else {
      setConfirmDeleteId(null);
      setConfirmReset(false);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const set = <K extends keyof MissionProfile>(key: K, value: MissionProfile[K]) => {
    onChange({ ...mission, [key]: value });
  };

  const switchVehicleType = (p: 'orbital' | 'hopper') => {
    if (p === mission.profile) return;
    if (p === 'hopper') {
      onChange({
        ...mission,
        profile: 'hopper',
        dryMassKg: 4500,
        initialPropellantKg: 3200,
        minThrottle: 0.22,
        initAltM: 1000,
        initXM: 160,
        initYM: -110,
        initVzMs: -55,
      });
    } else {
      onChange({
        ...mission,
        profile: 'orbital',
        hop: false,
        dryMassKg: 25000,
        initialPropellantKg: 7500,
        minThrottle: 0.45,
        initAltM: 1500,
        initXM: 140,
        initYM: -90,
        initVzMs: -85,
      });
    }
  };

  const propMin = mission.profile === 'orbital' ? 2800 : 700;
  const propMax = mission.profile === 'orbital' ? 52000 : 5000;
  const propNominal = mission.profile === 'orbital' ? 7500 : 3200;

  const handleSaveAs = () => {
    const trimmed = saveName.trim() || `${mission.name} (Perso)`;
    const id = `custom-${Date.now()}`;
    const next: MissionProfile = {
      ...mission,
      id,
      name: trimmed,
      description: `${mission.profile === 'orbital' ? 'Orbital' : 'Hopper'} · ${mission.initialPropellantKg} kg · ${mission.initAltM} m · Vent ${mission.windSpeed.toFixed(1)} m/s`,
      builtin: false,
    };
    onSaveProfile(next);
    onChange(next);
    setSaveName('');
  };

  const exportProfileJson = () => {
    const blob = new Blob([JSON.stringify(mission, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mission_${mission.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const navItems: Array<{ key: StudioTab; label: string; icon: LucideIcon }> = [
    { key: 'profiles', label: 'Profils', icon: BookmarkPlus },
    { key: 'vehicle', label: 'Ergols & Véhicule', icon: Flame },
    { key: 'initial', label: 'Conditions 6-DoF', icon: Compass },
    { key: 'atmosphere', label: 'Vent & Pannes', icon: Wind },
    { key: 'demos', label: 'Démos & Import', icon: FolderOpen },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Mission Studio — Configuration de vol SIL"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(650px,92dvh)] w-full max-w-[820px] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface">
        {/* Header */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-default px-4">
          <div className="flex min-w-0 items-center gap-2">
            <SlidersHorizontal size={14} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden="true" />
            <h2 className="truncate text-[13.5px] font-semibold text-text-primary">
              Mission Studio — {mission.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer Mission Studio"
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        {/* Live Pre-Flight Feasibility Strip (Δv, TWR, Hoverslam, Fuel Margin) */}
        <div className="grid shrink-0 grid-cols-2 divide-y divide-border-subtle border-b border-border-default bg-elevated font-mono text-[11px] tabular-nums sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-3.5 py-2">
            <div className="font-sans text-[10px] uppercase tracking-wider text-text-muted">Δv Disponible</div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="text-[13.5px] font-semibold text-text-primary">
                {feasibility.deltaVMs.toFixed(0)} m/s
              </span>
              <span className="text-[10px] text-text-muted">/ ~{feasibility.estimatedNeedDv.toFixed(0)}</span>
            </div>
          </div>
          <div className="px-3.5 py-2">
            <div className="font-sans text-[10px] uppercase tracking-wider text-text-muted">Marge Carburant</div>
            <div className="mt-0.5 flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  feasibility.fuelStatus === 'ok'
                    ? 'bg-status-ok'
                    : feasibility.fuelStatus === 'tight'
                      ? 'bg-status-warn'
                      : 'bg-status-danger'
                }`}
              />
              <span className="text-[12.5px] font-semibold text-text-primary">
                {feasibility.fuelStatus === 'ok'
                  ? 'NOMINALE'
                  : feasibility.fuelStatus === 'tight'
                    ? 'SERRÉE'
                    : 'CRITIQUE'}
              </span>
            </div>
          </div>
          <div className="px-3.5 py-2">
            <div className="font-sans text-[10px] uppercase tracking-wider text-text-muted">TWR Init / Min Sec</div>
            <div className="mt-0.5 text-[13px] font-semibold text-text-primary">
              {feasibility.twrInit.toFixed(2)} · {feasibility.twrMinDry.toFixed(2)}
            </div>
          </div>
          <div className="px-3.5 py-2">
            <div className="font-sans text-[10px] uppercase tracking-wider text-text-muted">Régime &amp; Aéro GNC</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] font-semibold">
              <span className="text-accent">{feasibility.isHoverslam ? 'HOVERSLAM' : 'HOVER'}</span>
              <span className="text-text-muted">·</span>
              <span className={feasibility.gridFinActive ? 'text-status-ok' : 'text-status-warn'}>
                {feasibility.gridFinActive ? 'FINS ON' : 'FINS OFF'}
              </span>
            </div>
          </div>
        </div>

        {/* Body: Sidebar Nav + Content */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-border-default bg-canvas p-2 sm:w-[196px] sm:flex-col sm:border-r sm:border-b-0">
            {navItems.map((it) => {
              const Icon = it.icon;
              const active = tab === it.key;
              return (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => setTab(it.key)}
                  className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] font-medium transition-colors ${
                    active
                      ? 'bg-active text-text-primary'
                      : 'text-text-secondary hover:bg-hover hover:text-text-primary'
                  }`}
                >
                  <Icon
                    size={14}
                    strokeWidth={1.75}
                    className={active ? 'text-accent' : 'text-text-muted'}
                  />
                  <span>{it.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto p-4">
            {/* TAB 1: PROFILES LIBRARY */}
            {tab === 'profiles' && (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Profils d'ingénierie intégrés
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {BUILTIN_PROFILES.map((p) => {
                      const sel = mission.id === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => onChange({ ...p })}
                          className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                            sel
                              ? 'border-accent bg-accent-muted'
                              : 'border-border-default bg-elevated hover:border-border-strong hover:bg-hover'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[12.5px] font-semibold text-text-primary">{p.name}</span>
                            <span className="shrink-0 font-mono text-[10px] uppercase text-text-muted">
                              {p.initAltM >= 10000 ? `${(p.initAltM / 1000).toFixed(0)}km · ` : ''}
                              {p.burnProfile}
                            </span>
                          </div>
                          <div className="mt-1 line-clamp-2 text-[11px] text-text-secondary">{p.description}</div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[9.5px] text-text-muted">
                            <span className="rounded bg-surface px-1.5 py-0.5 uppercase">
                              {p.hop ? 'HOP LZ-1' : p.site === 'asds' ? 'ASDS' : 'LZ-1'}
                            </span>
                            <span className="rounded bg-surface px-1.5 py-0.5 uppercase">{p.guidance}</span>
                            {p.startFromMeco && (
                              <span className="rounded bg-accent/20 px-1.5 py-0.5 font-semibold text-accent">RTLS 68 KM</span>
                            )}
                            {p.enableEntryBurn && (
                              <span className="rounded bg-accent-muted px-1.5 py-0.5 text-accent">ENTRY BURN</span>
                            )}
                            {(p.hasGridFins ?? p.profile === 'orbital') && p.profile === 'orbital' && (
                              <span className="rounded bg-surface px-1.5 py-0.5 text-status-ok">GRID FINS</span>
                            )}
                            {(p.schedFinJamS ?? -1) >= 0 && (
                              <span className="rounded bg-status-warn/15 px-1.5 py-0.5 text-status-warn">FTCS CRS-16</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Save Current Configuration as Custom Profile */}
                <div className="border-t border-border-subtle pt-3.5">
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Mes profils personnalisés ({customProfiles.length})
                  </div>
                  <div className="mb-2.5 flex gap-1.5">
                    <input
                      type="text"
                      value={saveName}
                      onChange={(e) => setSaveName(e.target.value)}
                      placeholder="Nom du nouveau profil (ex. RTLS Vent 20 m/s)..."
                      className="h-8 min-w-0 flex-1 rounded-md border border-border-default bg-elevated px-2.5 text-[12px] text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleSaveAs}
                      className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-strong bg-elevated px-3 text-[12px] font-medium text-text-primary hover:bg-hover"
                    >
                      <BookmarkPlus size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>Sauvegarder</span>
                    </button>
                    <button
                      type="button"
                      onClick={exportProfileJson}
                      title="Exporter ce profil en JSON"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border-default bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary"
                    >
                      <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>

                  {customProfiles.length === 0 ? (
                    <div className="rounded-lg border border-border-subtle bg-canvas px-3 py-4 text-center text-[12px] text-text-muted">
                      Aucun profil personnalisé enregistré. Ajustez vos ergols ou conditions et cliquez sur Sauvegarder.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {customProfiles.map((cp) => (
                        <div
                          key={cp.id}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                            mission.id === cp.id
                              ? 'border-accent bg-accent-muted'
                              : 'border-border-default bg-elevated'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onChange({ ...cp })}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="truncate text-[12.5px] font-medium text-text-primary">{cp.name}</div>
                            <div className="truncate font-mono text-[10.5px] text-text-muted">{cp.description}</div>
                          </button>
                          {confirmDeleteId === cp.id ? (
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteProfile(cp.id);
                                setConfirmDeleteId(null);
                              }}
                              className="h-6 rounded border border-status-danger/40 bg-status-danger/15 px-2 text-[11px] font-medium text-status-danger"
                            >
                              Supprimer
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(cp.id)}
                              aria-label={`Supprimer ${cp.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded text-text-muted hover:bg-hover hover:text-status-danger"
                            >
                              <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: PROPELLANT & VEHICLE */}
            {tab === 'vehicle' && (
              <div className="space-y-4">
                {/* Vehicle, Guidance & Burn Profile segmented selectors */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Lanceur
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                      <button
                        type="button"
                        onClick={() => switchVehicleType('orbital')}
                        className={`h-7 rounded text-[11.5px] font-medium transition-colors ${
                          mission.profile === 'orbital'
                            ? 'bg-active text-text-primary'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        Orbital 42m
                      </button>
                      <button
                        type="button"
                        onClick={() => switchVehicleType('hopper')}
                        className={`h-7 rounded text-[11.5px] font-medium transition-colors ${
                          mission.profile === 'hopper'
                            ? 'bg-active text-text-primary'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        Hopper 18m
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Guidage
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                      <button
                        type="button"
                        onClick={() => set('guidance', 'lcvx')}
                        className={`h-7 rounded text-[11.5px] font-medium transition-colors ${
                          mission.guidance === 'lcvx'
                            ? 'bg-active text-text-primary'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        LCvx SOCP
                      </button>
                      <button
                        type="button"
                        onClick={() => set('guidance', 'zemzev')}
                        className={`h-7 rounded text-[11.5px] font-medium transition-colors ${
                          mission.guidance === 'zemzev'
                            ? 'bg-active text-text-primary'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        ZEM/ZEV
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Profil de Tir
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                      <button
                        type="button"
                        onClick={() => set('burnProfile', '1-eng')}
                        className={`h-7 rounded text-[11.5px] font-medium transition-colors ${
                          mission.burnProfile === '1-eng'
                            ? 'bg-active text-text-primary'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        1 Moteur
                      </button>
                      <button
                        type="button"
                        disabled={mission.profile !== 'orbital'}
                        onClick={() => set('burnProfile', '1-3-1')}
                        className={`h-7 rounded text-[11.5px] font-medium transition-colors disabled:opacity-40 ${
                          mission.burnProfile === '1-3-1' && mission.profile === 'orbital'
                            ? 'bg-active text-text-primary'
                            : 'text-text-muted hover:text-text-primary'
                        }`}
                      >
                        1-3-1 Slam
                      </button>
                    </div>
                  </div>
                </div>

                {/* Landing Site Selector (Static ASDS Barge vs Land LZ-1) */}
                <div className="rounded-lg border border-border-default bg-elevated p-3">
                  <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Zone d'atterrissage
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                    <button
                      type="button"
                      disabled={mission.hop}
                      onClick={() => onChange({ ...mission, site: 'asds', seaState: 0, enforceDeckBounds: true })}
                      className={`h-7 rounded text-[11.5px] font-medium disabled:opacity-40 ${
                        mission.site === 'asds' && !mission.hop
                          ? 'bg-active text-text-primary'
                          : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      Barge ASDS-01 (Fixe)
                    </button>
                    <button
                      type="button"
                      onClick={() => onChange({ ...mission, site: 'lz1', seaState: 0, enforceDeckBounds: false })}
                      className={`h-7 rounded text-[11.5px] font-medium ${
                        mission.site === 'lz1' || mission.hop
                          ? 'bg-active text-text-primary'
                          : 'text-text-muted hover:text-text-primary'
                      }`}
                    >
                      Terre LZ-1 (Cap Canaveral)
                    </button>
                  </div>
                </div>

                {/* INITIAL PROPELLANT (ERGOLS RESTANTS AU DÉPART) */}
                <div className="rounded-lg border border-border-default bg-elevated p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div>
                      <label htmlFor="ms-prop" className="text-[12.5px] font-semibold text-text-primary">
                        Ergols restants initiaux (LOX / RP-1)
                      </label>
                      <div className="text-[11px] text-text-muted">
                        Détermine la masse totale, la position du CG, le tenseur d'inertie et le Δv disponible
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="ms-prop"
                        type="number"
                        min={propMin}
                        max={propMax}
                        step={100}
                        value={mission.initialPropellantKg}
                        onChange={(e) =>
                          set(
                            'initialPropellantKg',
                            Math.max(propMin, Math.min(propMax, Number(e.target.value) || propNominal))
                          )
                        }
                        className="h-8 w-24 rounded-md border border-border-default bg-surface px-2 text-right font-mono text-[12.5px] tabular-nums text-text-primary focus:border-accent focus:outline-none"
                      />
                      <span className="font-mono text-[11.5px] text-text-muted">kg</span>
                    </div>
                  </div>

                  <input
                    type="range"
                    min={propMin}
                    max={propMax}
                    step={100}
                    value={mission.initialPropellantKg}
                    onChange={(e) => set('initialPropellantKg', Number(e.target.value))}
                    aria-label="Curseur ergols restants initiaux"
                    className="pro-range w-full"
                  />

                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {[
                      { label: 'Critique (50%)', val: Math.round(propNominal * 0.5) },
                      { label: 'Serré (56%)', val: Math.round(propNominal * 0.56) },
                      { label: 'Nominal (100%)', val: propNominal },
                      { label: 'Lourd (135%)', val: Math.round(propNominal * 1.35) },
                    ].map((q) => (
                      <button
                        key={q.label}
                        type="button"
                        onClick={() => set('initialPropellantKg', q.val)}
                        className={`h-6 rounded border px-2 font-mono text-[10.5px] transition-colors ${
                          Math.abs(mission.initialPropellantKg - q.val) < 60
                            ? 'border-accent bg-accent-muted text-text-primary'
                            : 'border-border-default bg-surface text-text-secondary hover:bg-hover'
                        }`}
                      >
                        {q.label} · {q.val} kg
                      </button>
                    ))}
                  </div>
                </div>

                {/* Dry Mass, Min Throttle & Switches */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-border-default bg-elevated p-3">
                    <div className="mb-1 flex justify-between text-[12px]">
                      <label htmlFor="ms-dry" className="text-text-secondary">
                        Masse sèche structure
                      </label>
                      <span className="font-mono tabular-nums text-text-primary">{mission.dryMassKg} kg</span>
                    </div>
                    <input
                      id="ms-dry"
                      type="range"
                      min={mission.profile === 'orbital' ? 18000 : 2800}
                      max={mission.profile === 'orbital' ? 34000 : 7000}
                      step={250}
                      value={mission.dryMassKg}
                      onChange={(e) => set('dryMassKg', Number(e.target.value))}
                      className="pro-range w-full"
                    />
                  </div>

                  <div className="rounded-lg border border-border-default bg-elevated p-3">
                    <div className="mb-1 flex justify-between text-[12px]">
                      <label htmlFor="ms-thmin" className="text-text-secondary">
                        Poussée min moteur (Throttle)
                      </label>
                      <span className="font-mono tabular-nums text-text-primary">
                        {(mission.minThrottle * 100).toFixed(0)} %
                      </span>
                    </div>
                    <input
                      id="ms-thmin"
                      type="range"
                      min={0.15}
                      max={0.62}
                      step={0.01}
                      value={mission.minThrottle}
                      onChange={(e) => set('minThrottle', Number(e.target.value))}
                      className="pro-range w-full"
                    />
                  </div>
                </div>

                {/* Active GNC, Aerodynamics & Propulsion Subsystems */}
                <div className="rounded-lg border border-border-default bg-elevated p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Sous-systèmes GNC &amp; Aérodynamique (Physique 6-DoF)
                    </span>
                    <span className="font-mono text-[10px] text-text-muted">
                      Train F9 · Garde tuyère 1,9 m
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {mission.profile === 'orbital' && (
                      <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.hasGridFins ?? true}
                          onChange={(e) => set('hasGridFins', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Grid Fins Titane (Guidage Aéro Haute Alt.)</span>
                      </label>
                    )}
                    {mission.profile === 'hopper' && (
                      <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.hop}
                          onChange={(e) => set('hop', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Mode Vol Hop VTVL</span>
                      </label>
                    )}
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={Boolean(mission.enableEntryBurn)}
                        disabled={mission.profile !== 'orbital'}
                        onChange={(e) => set('enableEntryBurn', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Entry Burn Supersonique (SRP)</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.offshoreAbortEnabled}
                        onChange={(e) => set('offshoreAbortEnabled', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Pad-Save Offshore FDIR</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.enableFlexMode ?? true}
                        onChange={(e) => set('enableFlexMode', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Flexion Structurale 3 Hz</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.enableNotchFilter ?? true}
                        onChange={(e) => set('enableNotchFilter', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Filtre Biquad Notch</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.enableTrn ?? true}
                        onChange={(e) => set('enableTrn', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Caméra Optique TRN</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.enableSlosh ?? true}
                        onChange={(e) => set('enableSlosh', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Ballottement LOX/RP-1</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.enableAirData ?? true}
                        onChange={(e) => set('enableAirData', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Sondes Air-Data (Vent/Mach)</span>
                    </label>
                    <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface px-2.5 text-[11.5px] text-text-primary">
                      <input
                        type="checkbox"
                        checked={mission.perfectSensors}
                        onChange={(e) => set('perfectSensors', e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Capteurs idéaux</span>
                    </label>
                  </div>

                  {/* Phase 3A High-Fidelity 400 Hz Plant Physics Models */}
                  <div className="border-t border-border-subtle pt-2.5">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[10.5px] font-medium uppercase tracking-wider text-text-muted">
                        Modèles Plant Physique Haute Fidélité (400 Hz)
                      </span>
                      <span className="font-mono text-[9.5px] text-accent">WGS-84 · 0–120 km</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <label className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border-default bg-surface px-2 text-[11px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.enableGroundEffect ?? true}
                          onChange={(e) => set('enableGroundEffect', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Effet de Sol &lt;30 m</span>
                      </label>
                      <label className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border-default bg-surface px-2 text-[11px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.enableFinWakeShadow ?? true}
                          onChange={(e) => set('enableFinWakeShadow', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Sillage Grid Fins</span>
                      </label>
                      <label className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border-default bg-surface px-2 text-[11px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.enableTurbopumpPogo ?? true}
                          onChange={(e) => set('enableTurbopumpPogo', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Turbopompe / He / POGO</span>
                      </label>
                      <label className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border-default bg-surface px-2 text-[11px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.enableSphericalEarth ?? true}
                          onChange={(e) => set('enableSphericalEarth', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Terre WGS-84 &amp; Coriolis</span>
                      </label>
                      <label className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border-default bg-surface px-2 text-[11px] text-text-primary">
                        <input
                          type="checkbox"
                          checked={mission.enableHighFidelitySensors ?? true}
                          onChange={(e) => set('enableHighFidelitySensors', e.target.checked)}
                          className="accent-accent"
                        />
                        <span>Capteurs HF (IMU 3×3 · Plasma · Panache)</span>
                      </label>
                    </div>
                  </div>

                  {/* Dedicated Supersonic Entry Burn Corridor Sliders */}
                  {mission.profile === 'orbital' && mission.enableEntryBurn && (
                    <div className="grid grid-cols-1 gap-3 border-t border-border-subtle pt-2.5 sm:grid-cols-2">
                      <div>
                        <div className="mb-1 flex justify-between text-[11.5px]">
                          <label htmlFor="ms-eb-alt" className="text-text-secondary">
                            Altitude d'allumage Entry Burn
                          </label>
                          <span className="font-mono tabular-nums text-text-primary">
                            {(mission.entryBurnStartAltM ?? 15500).toFixed(0)} m
                          </span>
                        </div>
                        <input
                          id="ms-eb-alt"
                          type="range"
                          min={8000}
                          max={24000}
                          step={200}
                          value={mission.entryBurnStartAltM ?? 15500}
                          onChange={(e) => set('entryBurnStartAltM', Number(e.target.value))}
                          className="pro-range w-full"
                        />
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between text-[11.5px]">
                          <label htmlFor="ms-eb-mach" className="text-text-secondary">
                            Mach d'extinction Entry Burn
                          </label>
                          <span className="font-mono tabular-nums text-text-primary">
                            M {(mission.entryBurnStopMach ?? 1.5).toFixed(2)}
                          </span>
                        </div>
                        <input
                          id="ms-eb-mach"
                          type="range"
                          min={1.1}
                          max={2.0}
                          step={0.05}
                          value={mission.entryBurnStopMach ?? 1.5}
                          onChange={(e) => set('entryBurnStopMach', Number(e.target.value))}
                          className="pro-range w-full"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 3: INITIAL 6-DOF CONDITIONS */}
            {tab === 'initial' && (
              <div className="space-y-4">
                {mission.hop && mission.profile === 'hopper' ? (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-border-default bg-elevated p-3">
                      <div className="mb-1 flex justify-between text-[12px]">
                        <label htmlFor="ms-apogee" className="text-text-secondary">
                          Altitude d'apogée Hop
                        </label>
                        <span className="font-mono tabular-nums text-text-primary">{mission.hopApogeeM} m</span>
                      </div>
                      <input
                        id="ms-apogee"
                        type="range"
                        min={200}
                        max={1400}
                        step={25}
                        value={mission.hopApogeeM}
                        onChange={(e) => set('hopApogeeM', Number(e.target.value))}
                        className="pro-range w-full"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-lg border border-border-default bg-elevated p-3">
                        <div className="mb-1 flex justify-between text-[12px]">
                          <label htmlFor="ms-tx" className="text-text-secondary">
                            Pad cible Est (X)
                          </label>
                          <span className="font-mono tabular-nums text-text-primary">{mission.hopTargetXM} m</span>
                        </div>
                        <input
                          id="ms-tx"
                          type="range"
                          min={-220}
                          max={220}
                          step={10}
                          value={mission.hopTargetXM}
                          onChange={(e) => set('hopTargetXM', Number(e.target.value))}
                          className="pro-range w-full"
                        />
                      </div>
                      <div className="rounded-lg border border-border-default bg-elevated p-3">
                        <div className="mb-1 flex justify-between text-[12px]">
                          <label htmlFor="ms-ty" className="text-text-secondary">
                            Pad cible Nord (Y)
                          </label>
                          <span className="font-mono tabular-nums text-text-primary">{mission.hopTargetYM} m</span>
                        </div>
                        <input
                          id="ms-ty"
                          type="range"
                          min={-220}
                          max={220}
                          step={10}
                          value={mission.hopTargetYM}
                          onChange={(e) => set('hopTargetYM', Number(e.target.value))}
                          className="pro-range w-full"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {mission.profile === 'orbital' && (
                      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border-default bg-elevated p-2.5">
                        <span className="mr-1 text-[10.5px] font-medium uppercase tracking-wider text-text-muted">
                          Couloirs rapides :
                        </span>
                        {[
                          {
                            label: 'Approche 1,5 km',
                            patch: { startFromMeco: false, initAltM: 1500, initXM: 140, initYM: -90, initVxMs: -14, initVyMs: 9, initVzMs: -85, initTiltDeg: -6, enableEntryBurn: false, burnProfile: '1-eng' as const, initialPropellantKg: 7500 },
                          },
                          {
                            label: 'Haute Énergie 2,6 km',
                            patch: { startFromMeco: false, initAltM: 2650, initXM: 205, initYM: -130, initVxMs: -19, initVyMs: 12, initVzMs: -145, initTiltDeg: -6, enableEntryBurn: false, burnProfile: '1-3-1' as const, initialPropellantKg: 10200 },
                          },
                          {
                            label: 'Stratosphère 18 km (M2,3)',
                            patch: { startFromMeco: false, initAltM: 18000, initXM: 1650, initYM: -950, initVxMs: -76, initVyMs: 44, initVzMs: -680, initTiltDeg: -4, enableEntryBurn: true, entryBurnStartAltM: 15800, entryBurnStopMach: 1.55, burnProfile: '1-3-1' as const, initialPropellantKg: 19500 },
                          },
                          {
                            label: 'RTLS Espace 68 km (MECO)',
                            patch: { startFromMeco: true, site: 'lz1' as const, initAltM: 68000, initXM: 22000, initYM: -1200, initVxMs: 420, initVyMs: -12, initVzMs: 380, initTiltDeg: 48, enableEntryBurn: true, entryBurnStartAltM: 22000, entryBurnStopMach: 1.55, enableSphericalEarth: true, burnProfile: '1-3-1' as const, initialPropellantKg: 38000 },
                          },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => onChange({ ...mission, ...preset.patch })}
                            className="h-6 rounded border border-border-default bg-surface px-2 font-mono text-[10.5px] text-text-secondary transition-colors hover:border-accent hover:bg-hover hover:text-text-primary"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {[
                        { id: 'alt', label: 'Altitude d’entrée AGL', key: 'initAltM' as const, min: 650, max: 80000, step: 250, unit: 'm' },
                        { id: 'vz', label: 'Vitesse verticale Vz', key: 'initVzMs' as const, min: -750, max: 550, step: 5, unit: 'm/s' },
                        { id: 'ix', label: 'Déport Est initial (X)', key: 'initXM' as const, min: -30000, max: 30000, step: 50, unit: 'm' },
                        { id: 'iy', label: 'Déport Nord initial (Y)', key: 'initYM' as const, min: -10000, max: 10000, step: 50, unit: 'm' },
                        { id: 'vx', label: 'Vitesse Est initiale (Vx)', key: 'initVxMs' as const, min: -600, max: 600, step: 5, unit: 'm/s' },
                        { id: 'vy', label: 'Vitesse Nord initiale (Vy)', key: 'initVyMs' as const, min: -250, max: 250, step: 5, unit: 'm/s' },
                        { id: 'tilt', label: 'Inclinaison initiale (Pitch)', key: 'initTiltDeg' as const, min: -65, max: 65, step: 1, unit: '°' },
                      ].map((s) => (
                        <div key={s.id} className="rounded-lg border border-border-default bg-elevated p-3">
                          <div className="mb-1 flex justify-between text-[12px]">
                            <label htmlFor={`ms-${s.id}`} className="text-text-secondary">
                              {s.label}
                            </label>
                            <span className="font-mono tabular-nums text-text-primary">
                              {mission[s.key]} {s.unit}
                            </span>
                          </div>
                          <input
                            id={`ms-${s.id}`}
                            type="range"
                            min={s.min}
                            max={s.max}
                            step={s.step}
                            value={mission[s.key]}
                            onChange={(e) => set(s.key, Number(e.target.value))}
                            className="pro-range w-full"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: ATMOSPHERE, WIND & SCHEDULED / LIVE FAULTS */}
            {tab === 'atmosphere' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    { id: 'ws', label: 'Vent moyen au sol', key: 'windSpeed' as const, min: 0, max: 25, step: 0.5, unit: 'm/s' },
                    { id: 'wd', label: 'Azimut vent (ENU)', key: 'windDirDeg' as const, min: -180, max: 180, step: 5, unit: '°' },
                    { id: 'sh', label: 'Cisaillement d’altitude', key: 'windShearPerKm' as const, min: 0, max: 22, step: 0.5, unit: 'm/s/km' },
                    { id: 'tb', label: 'Turbulence Dryden σ', key: 'turbulenceIntensity' as const, min: 0, max: 5, step: 0.2, unit: 'm/s' },
                  ].map((s) => (
                    <div key={s.id} className="rounded-lg border border-border-default bg-elevated p-3">
                      <div className="mb-1 flex justify-between text-[12px]">
                        <label htmlFor={`ms-${s.id}`} className="text-text-secondary">
                          {s.label}
                        </label>
                        <span className="font-mono tabular-nums text-text-primary">
                          {mission[s.key].toFixed(1)} {s.unit}
                        </span>
                      </div>
                      <input
                        id={`ms-${s.id}`}
                        type="range"
                        min={s.min}
                        max={s.max}
                        step={s.step}
                        value={mission[s.key]}
                        onChange={(e) => set(s.key, Number(e.target.value))}
                        className="pro-range w-full"
                      />
                    </div>
                  ))}
                </div>

                {/* Scheduled Automated Faults */}
                <div className="rounded-lg border border-border-default bg-elevated p-3 space-y-2.5">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Pannes programmées (déclenchement automatique en vol)
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Rafale programmée</span>
                        <input
                          type="checkbox"
                          checked={mission.schedGustStartS >= 0}
                          onChange={(e) => set('schedGustStartS', e.target.checked ? 11 : -1)}
                          className="accent-accent"
                        />
                      </label>
                      {mission.schedGustStartS >= 0 && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            T+ (s)
                            <input
                              type="number"
                              min={0}
                              max={30}
                              step={1}
                              value={mission.schedGustStartS}
                              onChange={(e) => set('schedGustStartS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                          <label className="text-text-muted">
                            Pic (m/s)
                            <input
                              type="number"
                              min={4}
                              max={30}
                              step={1}
                              value={mission.schedGustAmp}
                              onChange={(e) => set('schedGustAmp', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Blackout GNSS</span>
                        <input
                          type="checkbox"
                          checked={mission.schedGnssStartS >= 0}
                          onChange={(e) => set('schedGnssStartS', e.target.checked ? 7 : -1)}
                          className="accent-accent"
                        />
                      </label>
                      {mission.schedGnssStartS >= 0 && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            T+ (s)
                            <input
                              type="number"
                              min={0}
                              max={30}
                              step={1}
                              value={mission.schedGnssStartS}
                              onChange={(e) => set('schedGnssStartS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                          <label className="text-text-muted">
                            Durée (s)
                            <input
                              type="number"
                              min={1}
                              max={18}
                              step={1}
                              value={mission.schedGnssDurS}
                              onChange={(e) => set('schedGnssDurS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Panne Moteur Ext.</span>
                        <input
                          type="checkbox"
                          checked={mission.schedEngineOutS >= 0}
                          onChange={(e) => set('schedEngineOutS', e.target.checked ? 8.8 : -1)}
                          className="accent-accent"
                        />
                      </label>
                      {mission.schedEngineOutS >= 0 && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            T+ (s)
                            <input
                              type="number"
                              min={1}
                              max={25}
                              step={0.2}
                              value={mission.schedEngineOutS}
                              onChange={(e) => set('schedEngineOutS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                          <label className="text-text-muted">
                            Moteur #
                            <input
                              type="number"
                              min={1}
                              max={8}
                              step={1}
                              value={mission.schedEngineOutIdx}
                              onChange={(e) => set('schedEngineOutIdx', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Grippage Fin (CRS-16)</span>
                        <input
                          type="checkbox"
                          checked={(mission.schedFinJamS ?? -1) >= 0}
                          onChange={(e) => set('schedFinJamS', e.target.checked ? 4.5 : -1)}
                          className="accent-accent"
                        />
                      </label>
                      {(mission.schedFinJamS ?? -1) >= 0 && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            T+ (s)
                            <input
                              type="number"
                              min={0}
                              max={60}
                              step={0.5}
                              value={mission.schedFinJamS ?? 4.5}
                              onChange={(e) => set('schedFinJamS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                          <label className="text-text-muted">
                            Angle (°)
                            <input
                              type="number"
                              min={-20}
                              max={20}
                              step={1}
                              value={mission.schedFinJamDeg ?? 14}
                              onChange={(e) => set('schedFinJamDeg', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Fuite Hydraulique</span>
                        <input
                          type="checkbox"
                          checked={(mission.schedHydLeakS ?? -1) >= 0}
                          onChange={(e) => set('schedHydLeakS', e.target.checked ? 4.5 : -1)}
                          className="accent-accent"
                        />
                      </label>
                      {(mission.schedHydLeakS ?? -1) >= 0 && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            T+ (s)
                            <input
                              type="number"
                              min={0}
                              max={60}
                              step={0.5}
                              value={mission.schedHydLeakS ?? 4.5}
                              onChange={(e) => set('schedHydLeakS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                          <label className="text-text-muted">
                            bar/s
                            <input
                              type="number"
                              min={2}
                              max={50}
                              step={2}
                              value={mission.schedHydLeakRate ?? 14}
                              onChange={(e) => set('schedHydLeakRate', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Instabilité POGO</span>
                        <input
                          type="checkbox"
                          checked={(mission.schedPogoFaultS ?? -1) >= 0}
                          onChange={(e) => set('schedPogoFaultS', e.target.checked ? 6.0 : -1)}
                          className="accent-accent"
                        />
                      </label>
                      {(mission.schedPogoFaultS ?? -1) >= 0 && (
                        <div className="pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            Début T+ (s)
                            <input
                              type="number"
                              min={0}
                              max={60}
                              step={0.5}
                              value={mission.schedPogoFaultS ?? 6.0}
                              onChange={(e) => set('schedPogoFaultS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border-subtle bg-surface p-2.5">
                      <label className="flex cursor-pointer items-center justify-between text-[12px] text-text-primary">
                        <span>Panne IMU-B (TMR)</span>
                        <input
                          type="checkbox"
                          checked={(mission.schedImuFaultS ?? -1) >= 0}
                          onChange={(e) =>
                            onChange({
                              ...mission,
                              schedImuFaultS: e.target.checked ? 3.5 : -1,
                              schedImuFaultCh: 1,
                              schedImuFaultType: 1,
                            })
                          }
                          className="accent-accent"
                        />
                      </label>
                      {(mission.schedImuFaultS ?? -1) >= 0 && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px]">
                          <label className="text-text-muted">
                            T+ (s)
                            <input
                              type="number"
                              min={0}
                              max={120}
                              step={0.5}
                              value={mission.schedImuFaultS ?? 3.5}
                              onChange={(e) => set('schedImuFaultS', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-2 text-text-primary"
                            />
                          </label>
                          <label className="text-text-muted">
                            Type
                            <select
                              value={mission.schedImuFaultType ?? 1}
                              onChange={(e) => set('schedImuFaultType', Number(e.target.value))}
                              className="mt-0.5 h-7 w-full rounded border border-border-default bg-elevated px-1.5 text-text-primary"
                            >
                              <option value={1}>Runaway</option>
                              <option value={2}>Figée</option>
                            </select>
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Live Fault Defaults & Seed */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <label className="text-[11px] text-text-secondary">
                    Seed RNG
                    <input
                      type="number"
                      value={mission.seed}
                      onChange={(e) => set('seed', Math.max(1, Number(e.target.value) || 42))}
                      className="mt-1 h-8 w-full rounded-md border border-border-default bg-elevated px-2 font-mono text-[12px] text-text-primary"
                    />
                  </label>
                  <label className="text-[11px] text-text-secondary">
                    Rafale live (m/s)
                    <input
                      type="number"
                      min={2}
                      max={35}
                      value={mission.gustAmp}
                      onChange={(e) => set('gustAmp', Number(e.target.value))}
                      className="mt-1 h-8 w-full rounded-md border border-border-default bg-elevated px-2 font-mono text-[12px] text-text-primary"
                    />
                  </label>
                  <label className="text-[11px] text-text-secondary">
                    Perte poussée (%)
                    <input
                      type="number"
                      min={5}
                      max={35}
                      value={mission.thrustLossPct}
                      onChange={(e) => set('thrustLossPct', Number(e.target.value))}
                      className="mt-1 h-8 w-full rounded-md border border-border-default bg-elevated px-2 font-mono text-[12px] text-text-primary"
                    />
                  </label>
                  <label className="text-[11px] text-text-secondary">
                    Biais TVC δy (°)
                    <input
                      type="number"
                      min={-4}
                      max={4}
                      step={0.2}
                      value={mission.tvcBiasY}
                      onChange={(e) => set('tvcBiasY', Number(e.target.value))}
                      className="mt-1 h-8 w-full rounded-md border border-border-default bg-elevated px-2 font-mono text-[12px] text-text-primary"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* TAB 5: OFFLINE DEMOS & IMPORT */}
            {tab === 'demos' && (
              <div className="space-y-3">
                <div className="text-[11px] font-medium uppercase tracking-wider text-text-muted">
                  Vols de démonstration embarqués (100 % hors-ligne)
                </div>
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onLoadDemo('orbital_lcvx');
                      onClose();
                    }}
                    className="flex h-10 w-full items-center justify-between rounded-lg border border-border-default bg-elevated px-3 text-left transition-colors hover:bg-hover"
                  >
                    <div>
                      <div className="text-[12.5px] font-medium text-text-primary">Orbital Booster — Hoverslam 1-3-1 ASDS</div>
                      <div className="text-[11px] text-text-muted">42 m · Train F9 · Grid Fins Actives · ECOS SOCP</div>
                    </div>
                    <span className="font-mono text-[11px] text-status-ok">PASS · 1-3-1</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onLoadDemo('hopper_hop');
                      onClose();
                    }}
                    className="flex h-10 w-full items-center justify-between rounded-lg border border-border-default bg-elevated px-3 text-left transition-colors hover:bg-hover"
                  >
                    <div>
                      <div className="text-[12.5px] font-medium text-text-primary">VTVL Hopper — Vol Hop 600 m</div>
                      <div className="text-[11px] text-text-muted">Décollage pad · Apogée · Déport latéral</div>
                    </div>
                    <span className="font-mono text-[11px] text-status-ok">PASS · VTVL</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onLoadDemo('mc_100');
                      onClose();
                    }}
                    className="flex h-10 w-full items-center justify-between rounded-lg border border-border-default bg-elevated px-3 text-left transition-colors hover:bg-hover"
                  >
                    <div>
                      <div className="text-[12.5px] font-medium text-text-primary">Campagne Monte-Carlo 100×</div>
                      <div className="text-[11px] text-text-muted">Dispersion CEP50 0.83 m · CEP95 2.18 m</div>
                    </div>
                    <span className="font-mono text-[11px] text-status-ok">100 / 100</span>
                  </button>
                </div>

                <label className="mt-3 flex h-16 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-border-strong bg-canvas text-[12px] text-text-secondary transition-colors hover:border-accent hover:text-text-primary">
                  <span className="flex items-center gap-2 font-medium">
                    <Upload size={14} strokeWidth={1.75} aria-hidden="true" />
                    Importer un vol, profil ou campagne Monte-Carlo (.json)
                  </span>
                  <span className="mt-0.5 text-[11px] text-text-muted">
                    Ou glissez-déposez directement le fichier sur le viewport 3D
                  </span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        onImportJsonFile(f);
                        onClose();
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-default bg-elevated px-4 py-2.5">
          {!confirmReset ? (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="flex h-8 items-center gap-1.5 rounded-md border border-border-default px-2.5 text-[12px] text-text-secondary hover:bg-hover hover:text-text-primary"
            >
              <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Nominal</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onChange({ ...DEFAULT_MISSION });
                setConfirmReset(false);
              }}
              className="h-8 rounded-md border border-status-danger/40 bg-status-danger/15 px-2.5 text-[12px] font-medium text-status-danger"
            >
              Confirmer reset
            </button>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-md border border-border-default px-3 text-[12px] text-text-secondary hover:bg-hover hover:text-text-primary"
            >
              Fermer
            </button>
            <button
              type="button"
              disabled={!wsConnected}
              title={
                wsConnected
                  ? 'Lancer ce scénario sur le moteur C++20 400 Hz'
                  : 'Mode autonome : lancez .\\launch_desktop_app.ps1 pour activer le moteur SIL C++20'
              }
              onClick={() => {
                onLaunch();
                onClose();
              }}
              className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-medium text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>Appliquer &amp; Lancer Vol SIL</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
