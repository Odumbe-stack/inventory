import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, X } from 'lucide-react';

interface WorkspacePanelContextValue {
  hostEl: HTMLElement | null;
  setHostEl: (el: HTMLElement | null) => void;
  activePanelId: string | null;
  hasActivePanel: boolean;
  registerPanel: (id: string) => void;
  unregisterPanel: (id: string) => void;
}

const WorkspacePanelContext = createContext<WorkspacePanelContextValue | null>(null);

export function WorkspacePanelProvider({ children }: { children: React.ReactNode }) {
  const [hostEl, setHostEl] = useState<HTMLElement | null>(null);
  const [stack, setStack] = useState<string[]>([]);

  const registerPanel = useCallback((id: string) => {
    setStack((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const unregisterPanel = useCallback((id: string) => {
    setStack((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : prev));
  }, []);

  const activePanelId = stack.length > 0 ? stack[stack.length - 1] : null;
  const hasActivePanel = stack.length > 0;

  const value = useMemo(
    () => ({
      hostEl,
      setHostEl,
      activePanelId,
      hasActivePanel,
      registerPanel,
      unregisterPanel,
    }),
    [hostEl, activePanelId, hasActivePanel, registerPanel, unregisterPanel]
  );

  return (
    <WorkspacePanelContext.Provider value={value}>
      {children}
    </WorkspacePanelContext.Provider>
  );
}

export function useWorkspacePanel() {
  return useContext(WorkspacePanelContext);
}

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: React.ReactNode;
}

const INLINE_WIDTH_MAP: Record<string, string> = {
  'max-w-xs': 'max-w-md',
  'max-w-sm': 'max-w-lg',
  'max-w-md': 'max-w-2xl',
  'max-w-lg': 'max-w-2xl',
  'max-w-xl': 'max-w-3xl',
  'max-w-2xl': 'max-w-4xl',
  'max-w-3xl': 'max-w-5xl',
  'max-w-4xl': 'w-full',
  'max-w-5xl': 'w-full',
  'max-w-6xl': 'w-full',
  'max-w-7xl': 'w-full',
};

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-xl',
  children,
}: ModalProps) {
  const panelId = useId();
  const ctx = useWorkspacePanel();
  const registerPanel = ctx?.registerPanel;
  const unregisterPanel = ctx?.unregisterPanel;
  const hostEl = ctx?.hostEl ?? null;
  const isTopmost = !ctx || ctx.activePanelId === panelId;

  useLayoutEffect(() => {
    if (!open || !registerPanel || !unregisterPanel) return;
    registerPanel(panelId);
    return () => {
      unregisterPanel(panelId);
    };
  }, [open, panelId, registerPanel, unregisterPanel]);

  useLayoutEffect(() => {
    if (!open || !isTopmost) return;
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0 });
    }
    if (hostEl) {
      hostEl.scrollTop = 0;
    }
  }, [open, isTopmost, hostEl]);

  useEffect(() => {
    if (!open || !isTopmost) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, isTopmost, onClose]);

  if (!open) return null;

  const inlineWidth = INLINE_WIDTH_MAP[maxWidth] || 'w-full';

  const panelContent = (
    <div
      className={`print-modal-root w-full ${isTopmost ? '' : 'hidden'}`}
      role="region"
      aria-label={title}
    >
      <div
        className={`print-modal-card w-full ${inlineWidth} mx-auto bg-white border border-slate-200 rounded-xl`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 bg-slate-50/70 border-b border-slate-200 rounded-t-xl">
          <div className="flex items-start gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="mt-0.5 inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors shrink-0"
              aria-label="Back"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>
            <div className="min-w-0">
              <h2 className="text-lg font-display font-semibold text-slate-900">{title}</h2>
              {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-100 transition-colors shrink-0"
            aria-label="Close panel"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="print-modal-body p-6">{children}</div>
      </div>
    </div>
  );

  if (hostEl) {
    return createPortal(panelContent, hostEl);
  }

  return panelContent;
}

