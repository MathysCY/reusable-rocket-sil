import { useCallback, useEffect, useState } from 'react';
import { AccentPreset, AppPreferences, MissionProfile, ThemePreset } from '../types';
import { normalizeMissionProfile } from './missionProfiles';

const PREFS_KEY = 'rocket_sil_prefs_v4';
const PROFILES_KEY = 'rocket_sil_custom_profiles_v4';

export function getDefaultWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export function getDefaultPreferences(): AppPreferences {
  return {
    uiMode: 'engineer',
    theme: 'obsidian',
    accent: 'blue',
    density: 'compact',
    radiusStyle: 'balanced',
    units: 'si',
    telemetryDecimals: 2,
    audioVolume: 65,
    audioMix: {
      engine: 100,
      aero: 100,
      rcs: 100,
    },
    simulation: {
      defaultSpeed: 1,
      defaultCamera: 'director',
      defaultSky: 'golden',
      defaultQuality: 'cinema',
      autoExpandTelemetry: true,
      showStartupPrompt: true,
    },
    visibleModules: {
      adi: true,
      tvcScope: true,
      propellantBar: true,
      secondaryTelemetry: true,
      liveFaults: true,
      eventLog: true,
      phaseTimeline: true,
      viewportBar: true,
      fpsMonitor: false,
    },
    visibleCharts: {
      altVz: true,
      eskfPos: true,
      eskfHealth: true,
      propTwr: true,
      tvcAtt: true,
      aeroMach: true,
      loadsContact: true,
      qAlphaThermal: true,
      eskfNees: true,
      propInternal: true,
    },
    render3d: {
      fov: 44,
      cameraShake: 75,
      bloomIntensity: 100,
      vignetteEnabled: true,
      showIipReticle: true,
      groundParticles: true,
      shadows: true,
    },
    sil: {
      wsUrl: getDefaultWsUrl(),
      jitterBufferMs: 110,
      hudRefreshHz: 10,
    },
  };
}

const THEME_PALETTES: Record<
  ThemePreset,
  { canvas: string; surface: string; elevated: string; hover: string; active: string }
> = {
  obsidian: {
    canvas: '#090a0c',
    surface: '#111317',
    elevated: '#171a20',
    hover: '#1e222a',
    active: '#252a34',
  },
  carbon: {
    canvas: '#040506',
    surface: '#0b0c0e',
    elevated: '#121418',
    hover: '#1a1d24',
    active: '#22262f',
  },
  graphite: {
    canvas: '#101216',
    surface: '#16191f',
    elevated: '#1e222a',
    hover: '#262b35',
    active: '#2e3440',
  },
  midnight: {
    canvas: '#050811',
    surface: '#0b101d',
    elevated: '#12192c',
    hover: '#1a233b',
    active: '#222f4d',
  },
};

const ACCENT_PALETTES: Record<
  AccentPreset,
  { accent: string; hover: string; muted: string; fg: string }
> = {
  blue: {
    accent: '#3b82f6',
    hover: '#60a5fa',
    muted: 'rgba(59, 130, 246, 0.14)',
    fg: '#ffffff',
  },
  mono: {
    accent: '#e5e7eb',
    hover: '#ffffff',
    muted: 'rgba(229, 231, 235, 0.12)',
    fg: '#090a0c',
  },
  amber: {
    accent: '#e59a24',
    hover: '#f5b041',
    muted: 'rgba(229, 154, 36, 0.15)',
    fg: '#090a0c',
  },
  emerald: {
    accent: '#10b981',
    hover: '#34d399',
    muted: 'rgba(16, 185, 129, 0.14)',
    fg: '#04120c',
  },
  crimson: {
    accent: '#ef4444',
    hover: '#f87171',
    muted: 'rgba(239, 68, 68, 0.14)',
    fg: '#ffffff',
  },
};

export function applyPreferencesToDocument(prefs: AppPreferences): void {
  const root = document.documentElement;
  const tp = THEME_PALETTES[prefs.theme] || THEME_PALETTES.obsidian;
  const ap = ACCENT_PALETTES[prefs.accent] || ACCENT_PALETTES.blue;

  root.style.setProperty('--bg-canvas', tp.canvas);
  root.style.setProperty('--bg-surface', tp.surface);
  root.style.setProperty('--bg-elevated', tp.elevated);
  root.style.setProperty('--bg-hover', tp.hover);
  root.style.setProperty('--bg-active', tp.active);

  root.style.setProperty('--accent', ap.accent);
  root.style.setProperty('--accent-hover', ap.hover);
  root.style.setProperty('--accent-muted', ap.muted);
  root.style.setProperty('--accent-fg', ap.fg);
  root.style.setProperty('--chart-primary', ap.accent);

  root.dataset.density = prefs.density;
  root.dataset.radius = prefs.radiusStyle;
}

function loadSavedPreferences(): AppPreferences {
  const def = getDefaultPreferences();
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return def;
    const p = JSON.parse(raw) as Partial<AppPreferences>;
    return {
      ...def,
      ...p,
      // Always start in Engineer GNC view by default on launch
      uiMode: 'engineer',
      audioMix: { ...def.audioMix, ...(p.audioMix || {}) },
      simulation: { ...def.simulation, ...(p.simulation || {}) },
      visibleModules: { ...def.visibleModules, ...(p.visibleModules || {}) },
      visibleCharts: { ...def.visibleCharts, ...(p.visibleCharts || {}) },
      render3d: { ...def.render3d, ...(p.render3d || {}) },
      sil: { ...def.sil, ...(p.sil || {}) },
    };
  } catch {
    return def;
  }
}

function loadSavedCustomProfiles(): MissionProfile[] {
  try {
    const raw = window.localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((x) => normalizeMissionProfile(x)) : [];
  } catch {
    return [];
  }
}

export function useAppPreferences() {
  const [prefs, setPrefs] = useState<AppPreferences>(loadSavedPreferences);
  const [customProfiles, setCustomProfiles] = useState<MissionProfile[]>(loadSavedCustomProfiles);

  useEffect(() => {
    applyPreferencesToDocument(prefs);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage quota errors
    }
  }, [prefs]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PROFILES_KEY, JSON.stringify(customProfiles));
    } catch {
      // ignore
    }
  }, [customProfiles]);

  const resetPreferences = useCallback(() => {
    setPrefs(getDefaultPreferences());
  }, []);

  const saveCustomProfile = useCallback((profile: MissionProfile) => {
    setCustomProfiles((prev) => {
      const clean: MissionProfile = { ...normalizeMissionProfile(profile), builtin: false };
      const idx = prev.findIndex((p) => p.id === clean.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = clean;
        return next;
      }
      return [clean, ...prev];
    });
  }, []);

  const deleteCustomProfile = useCallback((id: string) => {
    setCustomProfiles((prev) => prev.filter((p) => p.id !== id));
  }, []);

  return {
    prefs,
    setPrefs,
    resetPreferences,
    customProfiles,
    saveCustomProfile,
    deleteCustomProfile,
  };
}
