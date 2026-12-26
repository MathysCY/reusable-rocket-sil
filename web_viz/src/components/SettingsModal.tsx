import React, { useEffect, useState } from 'react';
import {
  Cpu,
  Download,
  Eye,
  LucideIcon,
  Palette,
  RotateCcw,
  Settings,
  Sliders,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import {
  AccentPreset,
  AppPreferences,
  ThemePreset,
  VisibleCharts,
  VisibleModules,
} from '../types';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  prefs: AppPreferences;
  onChange: (next: AppPreferences) => void;
  onReset: () => void;
  wsConnected: boolean;
  onReconnect: () => void;
}

type SettingsTab = 'appearance' | 'modules' | 'render3d' | 'system';

const THEMES: Array<{ key: ThemePreset; label: string; desc: string; swatchBg: string; swatchSurf: string }> = [
  { key: 'obsidian', label: 'Obsidian Pro', desc: 'Charbon mat équilibré', swatchBg: '#090a0c', swatchSurf: '#111317' },
  { key: 'carbon', label: 'Carbon OLED', desc: 'Noir profond haute contraste', swatchBg: '#040506', swatchSurf: '#0b0c0e' },
  { key: 'graphite', label: 'Graphite Studio', desc: 'Ardoise technique douce', swatchBg: '#101216', swatchSurf: '#181c22' },
];

const ACCENTS: Array<{ key: AccentPreset; label: string; hex: string }> = [
  { key: 'blue', label: 'Bleu Télémétrie', hex: '#3b82f6' },
  { key: 'mono', label: 'Monochrome Avionique', hex: '#e5e7eb' },
  { key: 'amber', label: 'Ambre Instrument', hex: '#e59a24' },
  { key: 'emerald', label: 'Émeraude Radar', hex: '#10b981' },
  { key: 'crimson', label: 'Corail Alerte', hex: '#ef4444' },
];

const MODULE_LABELS: Array<{ key: keyof VisibleModules; label: string; hint: string }> = [
  { key: 'adi', label: 'Horizon Artificiel (ADI)', hint: 'Indicateur vectoriel pitch / roll' },
  { key: 'tvcScope', label: 'Scope Cardan TVC', hint: 'Déflexion réelle vs commandée δy / δz' },
  { key: 'propellantBar', label: 'Jauge Ergols & Δv', hint: 'Carburant restant et Δv Tsiolkovski' },
  { key: 'secondaryTelemetry', label: 'Table Télémétrie Avancée', hint: 'TWR, débit, Mach, AoA, biais IMU, NIS' },
  { key: 'liveFaults', label: 'Panneau Perturbations Live', hint: 'Rafale, GNSS, Radar, TVC, Poussée, Divert' },
  { key: 'eventLog', label: 'Journal Événements', hint: 'Flux horodaté des événements SIL' },
  { key: 'phaseTimeline', label: 'Frise Phases Mission', hint: 'Stepper et curseur temporel en bas' },
  { key: 'viewportBar', label: 'Barre Flottante 3D', hint: 'Caméras, site, ciel et qualité sur le 3D' },
  { key: 'fpsMonitor', label: 'Moniteur FPS / Frame-Time', hint: 'Compteur WebGL discret en bas à droite' },
];

const CHART_LABELS: Array<{ key: keyof VisibleCharts; label: string }> = [
  { key: 'altVz', label: 'Altitude AGL & Vitesse Vz' },
  { key: 'eskfPos', label: 'ESKF Erreur Position vs 3σ' },
  { key: 'eskfHealth', label: 'Santé ESKF (NIS χ² & Biais IMU)' },
  { key: 'propTwr', label: 'Poussée Moteur & TWR' },
  { key: 'tvcAtt', label: 'Cardan TVC & Inclinaison' },
  { key: 'aeroMach', label: 'Aéro : Max-Q, Mach & AoA' },
  { key: 'loadsContact', label: 'Charge G & Effort Contact Jambes (kN)' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  prefs,
  onChange,
  onReset,
  wsConnected,
  onReconnect,
}) => {
  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirmReset(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const toggleModule = (k: keyof VisibleModules) => {
    onChange({
      ...prefs,
      visibleModules: { ...prefs.visibleModules, [k]: !prefs.visibleModules[k] },
    });
  };

  const toggleChart = (k: keyof VisibleCharts) => {
    onChange({
      ...prefs,
      visibleCharts: { ...prefs.visibleCharts, [k]: !prefs.visibleCharts[k] },
    });
  };

  const exportPrefs = () => {
    const blob = new Blob([JSON.stringify(prefs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rocket_sil_preferences.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importPrefs = (file: File) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const parsed = JSON.parse(String(r.result)) as Partial<AppPreferences>;
        onChange({
          ...prefs,
          ...parsed,
          visibleModules: { ...prefs.visibleModules, ...(parsed.visibleModules || {}) },
          visibleCharts: { ...prefs.visibleCharts, ...(parsed.visibleCharts || {}) },
          render3d: { ...prefs.render3d, ...(parsed.render3d || {}) },
          sil: { ...prefs.sil, ...(parsed.sil || {}) },
        });
      } catch {
        // ignore invalid json
      }
    };
    r.readAsText(file);
  };

  const tabs: Array<{ key: SettingsTab; label: string; icon: LucideIcon }> = [
    { key: 'appearance', label: 'Style & Thème', icon: Palette },
    { key: 'modules', label: 'Affichage & Modules', icon: Eye },
    { key: 'render3d', label: 'Rendu 3D & Caméra', icon: Sliders },
    { key: 'system', label: 'SIL & Préférences', icon: Cpu },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Paramètres du Control Room"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(620px,90dvh)] w-full max-w-[780px] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface">
        {/* Header */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-default px-4">
          <div className="flex items-center gap-2">
            <Settings size={14} strokeWidth={1.75} className="text-accent" aria-hidden="true" />
            <h2 className="text-[13.5px] font-semibold text-text-primary">Paramètres du logiciel</h2>
            <kbd className="kbd-badge ml-1">Ctrl ,</kbd>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer les paramètres"
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-border-default bg-canvas p-2 sm:w-[196px] sm:flex-col sm:border-r sm:border-b-0">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] font-medium transition-colors ${
                    active ? 'bg-active text-text-primary' : 'text-text-secondary hover:bg-hover hover:text-text-primary'
                  }`}
                >
                  <Icon size={14} strokeWidth={1.75} className={active ? 'text-accent' : 'text-text-muted'} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto p-4">
            {/* TAB 1: APPEARANCE & STYLE */}
            {tab === 'appearance' && (
              <div className="space-y-5">
                <div>
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Surface sombre
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {THEMES.map((th) => {
                      const active = prefs.theme === th.key;
                      return (
                        <button
                          key={th.key}
                          type="button"
                          onClick={() => onChange({ ...prefs, theme: th.key })}
                          className={`rounded-lg border p-2.5 text-left transition-colors ${
                            active
                              ? 'border-accent bg-accent-muted'
                              : 'border-border-default bg-elevated hover:border-border-strong'
                          }`}
                        >
                          <div className="mb-2 flex h-7 overflow-hidden rounded border border-border-default">
                            <span className="flex-1" style={{ backgroundColor: th.swatchBg }} />
                            <span className="flex-1" style={{ backgroundColor: th.swatchSurf }} />
                          </div>
                          <div className="text-[12.5px] font-medium text-text-primary">{th.label}</div>
                          <div className="text-[10.5px] text-text-muted">{th.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Couleur d'accent unique
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ACCENTS.map((ac) => {
                      const active = prefs.accent === ac.key;
                      return (
                        <button
                          key={ac.key}
                          type="button"
                          onClick={() => onChange({ ...prefs, accent: ac.key })}
                          className={`flex h-8 items-center gap-2 rounded-md border px-2.5 text-[12px] font-medium transition-colors ${
                            active
                              ? 'border-accent bg-active text-text-primary'
                              : 'border-border-default bg-elevated text-text-secondary hover:bg-hover hover:text-text-primary'
                          }`}
                        >
                          <span
                            className="h-3 w-3 rounded-full border border-border-strong"
                            style={{ backgroundColor: ac.hex }}
                          />
                          <span>{ac.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Géométrie / Rayons
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                      <button
                        type="button"
                        onClick={() => onChange({ ...prefs, radiusStyle: 'sharp' })}
                        className={`h-7 rounded text-[11.5px] font-medium ${
                          prefs.radiusStyle === 'sharp' ? 'bg-active text-text-primary' : 'text-text-muted'
                        }`}
                      >
                        Anguleux
                      </button>
                      <button
                        type="button"
                        onClick={() => onChange({ ...prefs, radiusStyle: 'balanced' })}
                        className={`h-7 rounded text-[11.5px] font-medium ${
                          prefs.radiusStyle === 'balanced' ? 'bg-active text-text-primary' : 'text-text-muted'
                        }`}
                      >
                        Équilibré
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Densité
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                      <button
                        type="button"
                        onClick={() => onChange({ ...prefs, density: 'compact' })}
                        className={`h-7 rounded text-[11.5px] font-medium ${
                          prefs.density === 'compact' ? 'bg-active text-text-primary' : 'text-text-muted'
                        }`}
                      >
                        Compact
                      </button>
                      <button
                        type="button"
                        onClick={() => onChange({ ...prefs, density: 'standard' })}
                        className={`h-7 rounded text-[11.5px] font-medium ${
                          prefs.density === 'standard' ? 'bg-active text-text-primary' : 'text-text-muted'
                        }`}
                      >
                        Standard
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                      Unités
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-border-default bg-canvas p-1">
                      <button
                        type="button"
                        onClick={() => onChange({ ...prefs, units: 'si' })}
                        className={`h-7 rounded text-[11.5px] font-medium ${
                          prefs.units === 'si' ? 'bg-active text-text-primary' : 'text-text-muted'
                        }`}
                      >
                        SI (m/s)
                      </button>
                      <button
                        type="button"
                        onClick={() => onChange({ ...prefs, units: 'flight' })}
                        className={`h-7 rounded text-[11.5px] font-medium ${
                          prefs.units === 'flight' ? 'bg-active text-text-primary' : 'text-text-muted'
                        }`}
                      >
                        Vol (km/h)
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: VISIBILITY & MODULES */}
            {tab === 'modules' && (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Éléments de l'espace de travail
                  </div>
                  <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-default bg-elevated">
                    {MODULE_LABELS.map((m) => (
                      <label
                        key={m.key}
                        className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 transition-colors hover:bg-hover"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-text-primary">{m.label}</div>
                          <div className="truncate text-[11px] text-text-muted">{m.hint}</div>
                        </div>
                        <input
                          type="checkbox"
                          checked={prefs.visibleModules[m.key]}
                          onChange={() => toggleModule(m.key)}
                          className="h-4 w-4 shrink-0 accent-accent"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    Courbes affichées dans l'onglet Télémétrie
                  </div>
                  <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-default bg-elevated">
                    {CHART_LABELS.map((c) => (
                      <label
                        key={c.key}
                        className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 transition-colors hover:bg-hover"
                      >
                        <span className="text-[12.5px] text-text-primary">{c.label}</span>
                        <input
                          type="checkbox"
                          checked={prefs.visibleCharts[c.key]}
                          onChange={() => toggleChart(c.key)}
                          className="h-4 w-4 shrink-0 accent-accent"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: 3D RENDERING & CAMERA */}
            {tab === 'render3d' && (
              <div className="space-y-4">
                <div className="rounded-lg border border-border-default bg-elevated p-3.5">
                  <div className="mb-1 flex justify-between text-[12.5px]">
                    <label htmlFor="set-fov" className="font-medium text-text-primary">
                      Champ de vision caméra (FOV)
                    </label>
                    <span className="font-mono tabular-nums text-text-secondary">{prefs.render3d.fov}°</span>
                  </div>
                  <input
                    id="set-fov"
                    type="range"
                    min={32}
                    max={64}
                    step={2}
                    value={prefs.render3d.fov}
                    onChange={(e) =>
                      onChange({
                        ...prefs,
                        render3d: { ...prefs.render3d, fov: Number(e.target.value) },
                      })
                    }
                    className="pro-range w-full"
                  />
                </div>

                <div className="rounded-lg border border-border-default bg-elevated p-3.5">
                  <div className="mb-1 flex justify-between text-[12.5px]">
                    <label htmlFor="set-shake" className="font-medium text-text-primary">
                      Tremblement acoustique caméra (Pad / Tuyère)
                    </label>
                    <span className="font-mono tabular-nums text-text-secondary">{prefs.render3d.cameraShake} %</span>
                  </div>
                  <input
                    id="set-shake"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={prefs.render3d.cameraShake}
                    onChange={(e) =>
                      onChange({
                        ...prefs,
                        render3d: { ...prefs.render3d, cameraShake: Number(e.target.value) },
                      })
                    }
                    className="pro-range w-full"
                  />
                </div>

                <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-default bg-elevated">
                  <label className="flex cursor-pointer items-center justify-between px-3.5 py-2.5 hover:bg-hover">
                    <div>
                      <div className="text-[12.5px] font-medium text-text-primary">Particules sol &amp; vapeur LOX</div>
                      <div className="text-[11px] text-text-muted">Nuage d'impingement sous 80 m AGL</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={prefs.render3d.groundParticles}
                      onChange={(e) =>
                        onChange({
                          ...prefs,
                          render3d: { ...prefs.render3d, groundParticles: e.target.checked },
                        })
                      }
                      className="h-4 w-4 accent-accent"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between px-3.5 py-2.5 hover:bg-hover">
                    <div>
                      <div className="text-[12.5px] font-medium text-text-primary">Ombres dynamiques projetées</div>
                      <div className="text-[11px] text-text-muted">Désactiver pour gagner des FPS sur GPU intégré</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={prefs.render3d.shadows}
                      onChange={(e) =>
                        onChange({
                          ...prefs,
                          render3d: { ...prefs.render3d, shadows: e.target.checked },
                        })
                      }
                      className="h-4 w-4 accent-accent"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* TAB 4: SYSTEM, SIL BRIDGE & IMPORT/EXPORT */}
            {tab === 'system' && (
              <div className="space-y-4">
                <div className="rounded-lg border border-border-default bg-elevated p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-text-muted">
                    <span>Pont WebSocket SIL C++20</span>
                    <span className={wsConnected ? 'text-status-ok' : 'text-text-muted'}>
                      {wsConnected ? 'CONNECTÉ' : 'HORS-LIGNE'}
                    </span>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={prefs.sil.wsUrl}
                      onChange={(e) =>
                        onChange({ ...prefs, sil: { ...prefs.sil, wsUrl: e.target.value } })
                      }
                      className="h-8 min-w-0 flex-1 rounded-md border border-border-default bg-surface px-2.5 font-mono text-[11.5px] text-text-primary focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={onReconnect}
                      className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-default bg-surface px-3 text-[12px] font-medium text-text-primary hover:bg-hover"
                    >
                      <Wifi size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>Relier</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-border-default bg-elevated p-3">
                    <div className="mb-1 flex justify-between text-[12px]">
                      <label htmlFor="set-jitter" className="text-text-secondary">
                        Tampon de gigue SIL Live
                      </label>
                      <span className="font-mono tabular-nums text-text-primary">{prefs.sil.jitterBufferMs} ms</span>
                    </div>
                    <input
                      id="set-jitter"
                      type="range"
                      min={60}
                      max={220}
                      step={10}
                      value={prefs.sil.jitterBufferMs}
                      onChange={(e) =>
                        onChange({
                          ...prefs,
                          sil: { ...prefs.sil, jitterBufferMs: Number(e.target.value) },
                        })
                      }
                      className="pro-range w-full"
                    />
                  </div>

                  <div className="rounded-lg border border-border-default bg-elevated p-3">
                    <div className="mb-1.5 text-[12px] text-text-secondary">Cadence HUD &amp; Courbes</div>
                    <div className="grid grid-cols-3 gap-1 rounded border border-border-default bg-canvas p-1">
                      {([5, 10, 20] as const).map((hz) => (
                        <button
                          key={hz}
                          type="button"
                          onClick={() => onChange({ ...prefs, sil: { ...prefs.sil, hudRefreshHz: hz } })}
                          className={`h-6 rounded font-mono text-[11px] ${
                            prefs.sil.hudRefreshHz === hz
                              ? 'bg-active text-text-primary'
                              : 'text-text-muted hover:text-text-primary'
                          }`}
                        >
                          {hz} Hz
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 border-t border-border-subtle pt-3">
                  <button
                    type="button"
                    onClick={exportPrefs}
                    className="flex h-8 items-center gap-1.5 rounded-md border border-border-default bg-elevated px-3 text-[12px] text-text-primary hover:bg-hover"
                  >
                    <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>Exporter préférences (.json)</span>
                  </button>
                  <label className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border-default bg-elevated px-3 text-[12px] text-text-primary hover:bg-hover">
                    <Upload size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>Importer préférences</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) importPrefs(f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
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
              <span>Réinitialiser les préférences</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onReset();
                setConfirmReset(false);
              }}
              className="h-8 rounded-md border border-status-danger/40 bg-status-danger/15 px-3 text-[12px] font-medium text-status-danger"
            >
              Confirmer reset usine
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md bg-accent px-4 text-[12px] font-medium text-accent-fg hover:bg-accent-hover"
          >
            Terminé
          </button>
        </div>
      </div>
    </div>
  );
};
