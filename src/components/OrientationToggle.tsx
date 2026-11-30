import React from 'react';
import { PrintOrientation } from '../lib/printOrientation';

interface OrientationToggleProps {
  value: PrintOrientation;
  onChange: (next: PrintOrientation) => void;
  compact?: boolean;
  className?: string;
}

export const OrientationToggle: React.FC<OrientationToggleProps> = ({
  value,
  onChange,
  compact = false,
  className = '',
}) => {
  return (
    <div
      className={`inline-flex items-center rounded-lg border border-slate-300 bg-slate-100 p-0.5 shadow-sm no-print ${className}`}
      role="group"
      aria-label="A4 Page Orientation"
      title="Switch A4 Print & PDF Layout between Portrait and Landscape"
    >
      <button
        type="button"
        onClick={() => onChange('p')}
        className={`rounded-md font-bold transition-colors cursor-pointer ${
          compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1 text-[11px]'
        } ${
          value === 'p'
            ? 'bg-slate-900 text-white shadow-sm'
            : 'text-slate-600 hover:bg-white hover:text-slate-900'
        }`}
      >
        Portrait
      </button>
      <button
        type="button"
        onClick={() => onChange('l')}
        className={`rounded-md font-bold transition-colors cursor-pointer ${
          compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1 text-[11px]'
        } ${
          value === 'l'
            ? 'bg-slate-900 text-white shadow-sm'
            : 'text-slate-600 hover:bg-white hover:text-slate-900'
        }`}
      >
        Landscape
      </button>
    </div>
  );
};
