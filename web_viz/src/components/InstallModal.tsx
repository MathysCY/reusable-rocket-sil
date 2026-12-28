import React, { useEffect } from 'react';
import { CheckCircle2, Download, Laptop, WifiOff, X } from 'lucide-react';

interface InstallModalProps {
  open: boolean;
  onClose: () => void;
  canNativeInstall: boolean;
  isStandalone: boolean;
  onTriggerNativeInstall: () => Promise<void>;
}

export const InstallModal: React.FC<InstallModalProps> = ({
  open,
  onClose,
  canNativeInstall,
  isStandalone,
  onTriggerNativeInstall,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 px-4"
      role="dialog"
      aria-modal="true"
      aria-label="Installer Rocket SIL Control Room"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[460px] overflow-hidden rounded-xl border border-border-strong bg-elevated">
        <div className="flex h-11 items-center justify-between border-b border-border-default px-4">
          <div className="flex items-center gap-2">
            <Laptop size={15} strokeWidth={1.75} className="text-accent" aria-hidden="true" />
            <h2 className="text-[13.5px] font-semibold text-text-primary">Application Bureau &amp; Mode Hors-Ligne</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-3.5 p-4 text-[13px] text-text-secondary">
          {isStandalone ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-status-ok/30 bg-status-ok/10 p-3 text-text-primary">
              <CheckCircle2 size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-status-ok" aria-hidden="true" />
              <div>
                <div className="font-medium">Application déjà exécutée en mode bureau autonome</div>
                <p className="mt-0.5 text-[12px] text-text-secondary">
                  Le Service Worker met en cache l'interface 3D et les vols de démonstration pour un démarrage instantané.
                </p>
              </div>
            </div>
          ) : (
            <p className="leading-relaxed">
              Installez <strong className="font-semibold text-text-primary">Rocket SIL Control Room</strong> en tant que
              Progressive Web App (PWA) native sur votre bureau Windows, macOS ou Linux sans barre d'adresse.
            </p>
          )}

          <div className="space-y-2 rounded-lg border border-border-default bg-surface p-3 text-[12px]">
            <div className="flex items-center gap-2 font-medium text-text-primary">
              <WifiOff size={14} strokeWidth={1.75} className="text-accent" aria-hidden="true" />
              <span>Fonctionnement hybride Live + Hors-Ligne</span>
            </div>
            <ul className="list-disc space-y-1 pl-4 text-text-secondary">
              <li>
                <strong className="text-text-primary">Hors-ligne :</strong> replay 3D PBR des vols embarqués, inspection
                Monte-Carlo 100×, import JSON, export CSV/PNG/WebM.
              </li>
              <li>
                <strong className="text-text-primary">SIL Live :</strong> connexion automatique au serveur C++20
                (<code className="font-mono text-[11px] text-text-primary">.\launch_desktop_app.ps1</code> sur le port{' '}
                <code className="font-mono text-[11px]">8765</code>).
              </li>
            </ul>
          </div>

          {!isStandalone && !canNativeInstall && (
            <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-[12px] text-text-secondary">
              <div className="mb-1 font-medium text-text-primary">Installation manuelle dans Chrome / Edge :</div>
              Cliquez sur l'icône <span className="font-mono text-text-primary">Installer l'application</span> dans la
              barre d'adresse du navigateur (ou menu <span className="font-mono">Applications → Installer ce site</span>),
              ou lancez <code className="font-mono text-[11px] text-text-primary">.\launch_desktop_app.ps1</code>.
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border-default bg-surface px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md border border-border-default px-3 text-[12px] font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            Fermer
          </button>
          {!isStandalone && canNativeInstall && (
            <button
              type="button"
              onClick={() => void onTriggerNativeInstall()}
              className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Download size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Installer sur cet appareil</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
