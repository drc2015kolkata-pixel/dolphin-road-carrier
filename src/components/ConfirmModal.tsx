import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { speakVoiceAction } from '../lib/voicePilot';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'primary',
  onConfirm,
  onCancel,
}) => {
  const handleConfirmWithVoice = () => {
    speakVoiceAction('yes');
    onConfirm();
  };

  const handleCancelWithVoice = () => {
    speakVoiceAction('no');
    onCancel();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'y' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        handleConfirmWithVoice();
      } else if ((k === 'n' && !e.ctrlKey && !e.altKey && !e.metaKey) || e.key === 'Escape') {
        e.preventDefault();
        handleCancelWithVoice();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onConfirm, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <AlertTriangle
              className={`w-5 h-5 ${variant === 'danger' ? 'text-red-600' : 'text-blue-700'}`}
            />
            <h3 className="text-base font-bold text-slate-900">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded-md text-slate-500 hover:bg-slate-200/70 transition-colors cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 py-4 text-sm text-slate-700 leading-relaxed">{description}</div>
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 bg-slate-50 border-t border-slate-200">
          <span className="text-[11px] font-bold text-slate-500">Press [Y] Yes · [N] / Esc No</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancelWithVoice}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              [N] {cancelLabel}
            </button>
            <button
              type="button"
              onClick={handleConfirmWithVoice}
              className={`px-4 py-2 text-sm font-semibold text-white rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                variant === 'danger'
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-blue-700 hover:bg-blue-800'
              }`}
            >
              [Y] {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
