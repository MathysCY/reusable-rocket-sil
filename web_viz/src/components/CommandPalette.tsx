import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  shortcut?: string;
  disabled?: boolean;
  action: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onClose, items }) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q) ||
        (it.hint && it.hint.toLowerCase().includes(q))
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter' && filtered[activeIdx] && !filtered[activeIdx].disabled) {
      e.preventDefault();
      filtered[activeIdx].action();
      onClose();
    }
  };

  // Group filtered items preserving order
  const groups: Array<{ name: string; rows: Array<{ item: CommandItem; flatIndex: number }> }> = [];
  filtered.forEach((item, flatIndex) => {
    let grp = groups.find((g) => g.name === item.group);
    if (!grp) {
      grp = { name: item.group, rows: [] };
      groups.push(grp);
    }
    grp.rows.push({ item, flatIndex });
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-canvas/75 px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Palette de commandes"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="w-full max-w-[540px] overflow-hidden rounded-xl border border-border-strong bg-elevated">
        {/* Search bar */}
        <div className="flex h-11 items-center gap-2.5 border-b border-border-default px-3.5">
          <Search size={15} strokeWidth={1.75} className="shrink-0 text-text-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher une action, caméra, perturbation ou export..."
            className="w-full bg-transparent text-[13.5px] text-text-primary placeholder:text-text-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="flex h-6 w-6 items-center justify-center rounded text-text-muted transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        {/* Command list */}
        <div className="max-h-[380px] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-text-muted">
              Aucune commande ne correspond à « {query} ».
            </div>
          ) : (
            groups.map((grp) => (
              <div key={grp.name} className="mb-1.5 last:mb-0">
                <div className="px-2.5 py-1 text-[10.5px] font-medium uppercase tracking-wider text-text-muted">
                  {grp.name}
                </div>
                {grp.rows.map(({ item, flatIndex }) => {
                  const selected = flatIndex === activeIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={item.disabled}
                      onMouseEnter={() => setActiveIdx(flatIndex)}
                      onClick={() => {
                        if (!item.disabled) {
                          item.action();
                          onClose();
                        }
                      }}
                      className={`flex h-8 w-full items-center justify-between gap-3 rounded-md px-2.5 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        selected ? 'bg-active text-text-primary' : 'text-text-secondary hover:bg-hover'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-text-primary">{item.label}</span>
                        {item.hint && <span className="truncate text-[11.5px] text-text-muted">{item.hint}</span>}
                      </div>
                      {item.shortcut && <kbd className="kbd-badge shrink-0">{item.shortcut}</kbd>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer hints */}
        <div className="flex items-center justify-between border-t border-border-subtle bg-surface px-3.5 py-2 text-[11px] text-text-muted">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="kbd-badge mr-1">↑↓</kbd>Naviguer
            </span>
            <span>
              <kbd className="kbd-badge mr-1">↵</kbd>Exécuter
            </span>
          </div>
          <span>
            <kbd className="kbd-badge mr-1">Esc</kbd>Fermer
          </span>
        </div>
      </div>
    </div>
  );
};
