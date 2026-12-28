import React from 'react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { TelemetryFrame, TimelineMarker } from '../types';

interface MissionTimelineProps {
  mode: string;
  isReplay: boolean;
  isPlaying: boolean;
  frames: TelemetryFrame[];
  currentIdx: number;
  markers: TimelineMarker[];
  onSeek: (idx: number) => void;
  onStep: (delta: number) => void;
  onTogglePlay: () => void;
}

const BASE_PHASES = [
  { key: 'COAST_DESCENT', label: 'Balistique' },
  { key: 'POWERED_DESCENT', label: 'Freinage' },
  { key: 'TERMINAL_GUIDANCE', label: 'Terminal' },
  { key: 'TOUCHDOWN_SHUTDOWN', label: 'Contact' },
  { key: 'LANDED', label: 'Posé' },
];

const ENTRY_PHASES = [
  { key: 'ENTRY_BURN', label: 'Entry Burn' },
  ...BASE_PHASES,
];

const RTLS_SPACE_PHASES = [
  { key: 'STAGE_SEP', label: 'MECO/Sep' },
  { key: 'FLIP_MANEUVER', label: 'Flip 180°' },
  { key: 'BOOSTBACK_BURN', label: 'Boostback' },
  { key: 'EXOATMO_COAST', label: 'Apogée' },
  { key: 'ENTRY_BURN', label: 'Entry Burn' },
  { key: 'COAST_DESCENT', label: 'Grid Fins' },
  { key: 'POWERED_DESCENT', label: 'Hoverslam' },
  { key: 'LANDED', label: 'Posé LZ-1' },
];

function getPhaseIndex(mode: string, phases: typeof BASE_PHASES): number {
  if (mode === 'BOOST_HOP') return 0;
  const idx = phases.findIndex((p) => p.key === mode);
  if (idx >= 0) return idx;
  if (mode === 'TERMINAL_GUIDANCE' || mode === 'TOUCHDOWN_SHUTDOWN') {
    const pwr = phases.findIndex((p) => p.key === 'POWERED_DESCENT');
    if (pwr >= 0) return pwr;
  }
  return -1;
}

export const MissionTimeline: React.FC<MissionTimelineProps> = ({
  mode,
  isReplay,
  isPlaying,
  frames,
  currentIdx,
  markers,
  onSeek,
  onStep,
  onTogglePlay,
}) => {
  const isSpaceRtls =
    mode === 'STAGE_SEP' ||
    mode === 'FLIP_MANEUVER' ||
    mode === 'BOOSTBACK_BURN' ||
    mode === 'EXOATMO_COAST' ||
    frames.some((fr) => fr.fsw.mode === 'STAGE_SEP' || fr.fsw.mode === 'BOOSTBACK_BURN');
  const hasEntryBurn = mode === 'ENTRY_BURN' || frames.some((fr) => fr.fsw.mode === 'ENTRY_BURN');
  const PHASES = isSpaceRtls ? RTLS_SPACE_PHASES : hasEntryBurn ? ENTRY_PHASES : BASE_PHASES;
  const activePhase = getPhaseIndex(mode, PHASES);
  const total = frames.length;
  const currentT = total > 0 ? frames[Math.min(currentIdx, total - 1)].t : 0;
  const maxT = total > 0 ? frames[total - 1].t : 0;

  return (
    <div className="flex flex-col gap-1.5 border-t border-border-default bg-surface/95 px-3 py-2">
      {/* Phase stepper row */}
      <div className="flex min-w-0 items-center justify-between gap-2">
        {/* Compact active phase pill on narrow mobile viewports (zero horizontal scroll) */}
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-text-primary sm:hidden">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
          <span className="truncate">
            {activePhase >= 0 ? `${activePhase + 1}/${PHASES.length} · ${PHASES[activePhase].label}` : mode}
          </span>
        </div>

        {/* Full 5-phase stepper on tablet & desktop */}
        <div className="hidden min-w-0 items-center gap-1 sm:flex">
          {PHASES.map((p, idx) => {
            const done = activePhase > idx;
            const current = activePhase === idx;
            return (
              <React.Fragment key={p.key}>
                <div
                  className={`flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    current
                      ? 'bg-accent-muted text-text-primary'
                      : done
                        ? 'text-text-secondary'
                        : 'text-text-muted'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      current
                        ? 'bg-accent'
                        : done
                          ? 'bg-status-ok'
                          : 'bg-border-strong'
                    }`}
                  />
                  <span>{p.label}</span>
                </div>
                {idx < PHASES.length - 1 && (
                  <span className="h-px w-3 shrink-0 bg-border-default" aria-hidden="true" />
                )}
              </React.Fragment>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-text-secondary">
          <span className="uppercase text-text-muted">{isReplay ? 'REPLAY' : 'SIL LIVE'}</span>
          <span className="text-text-primary">T+{currentT.toFixed(2)}s</span>
          {isReplay && total > 0 && <span className="text-text-muted">/ {maxT.toFixed(2)}s</span>}
        </div>
      </div>

      {/* Interactive Scrubber with auto-detected event markers (available during & after EVERY flight!) */}
      {total > 1 && (
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onStep(-1)}
              aria-label="Frame précédente"
              title="Frame précédente (←)"
              className="flex h-6 w-6 items-center justify-center rounded border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Lecture'}
              title="Lecture / Pause (Espace)"
              className="flex h-6 w-6 items-center justify-center rounded border border-border-default bg-elevated text-text-primary transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {isPlaying ? (
                <Pause size={12} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Play size={12} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onStep(1)}
              aria-label="Frame suivante"
              title="Frame suivante (→)"
              className="flex h-6 w-6 items-center justify-center rounded border border-border-default bg-elevated text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div className="relative flex flex-1 items-center py-1.5">
            <input
              type="range"
              min={0}
              max={total - 1}
              value={Math.min(currentIdx, total - 1)}
              onChange={(e) => onSeek(Number(e.target.value))}
              aria-label="Curseur temporel du vol"
              className="pro-range w-full"
            />
            {/* Clickable phase / event markers */}
            {markers.map((m) => {
              const pct = (m.index / Math.max(1, total - 1)) * 100;
              const dotClass =
                m.kind === 'fault'
                  ? 'bg-status-danger'
                  : m.kind === 'touchdown'
                    ? 'bg-status-ok'
                    : m.kind === 'ignition' || m.kind === 'entry_burn' || m.kind === 'boostback'
                      ? 'bg-status-warn'
                      : m.kind === 'sonic_boom' || m.kind === 'flip'
                        ? 'bg-white'
                        : 'bg-accent';
              return (
                <button
                  key={`${m.kind}-${m.index}`}
                  type="button"
                  onClick={() => onSeek(m.index)}
                  style={{ left: `${pct}%` }}
                  title={`${m.label} (T+${m.t.toFixed(2)}s)`}
                  className="group absolute -bottom-1 -translate-x-1/2 p-0.5 focus-visible:outline-none"
                >
                  <span className={`block h-1.5 w-1.5 rounded-full ${dotClass} transition-transform group-hover:scale-150`} />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
