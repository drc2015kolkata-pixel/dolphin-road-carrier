import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw, Wrench } from 'lucide-react';
import { revokeThermalMemoryCooledUrls } from '../lib/selfHealing';

interface Props {
  children: ReactNode;
  compact?: boolean;
  sectionLabel?: string;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error.message || 'Unexpected application error.',
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, errorInfo);
  }

  private handleSafeRepairAndRetry = () => {
    try {
      revokeThermalMemoryCooledUrls();
      localStorage.removeItem('drc_erp_ui_pref_v1');
    } catch {
      // Ignore storage cleanup errors
    }
    this.setState({ hasError: false, errorMessage: '' });
  };

  public render() {
    if (this.state.hasError) {
      let friendlyDetail = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage) as {
          error?: string;
          operationType?: string;
          path?: string;
        };
        if (parsed.error) {
          friendlyDetail = `${parsed.error} (Operation: ${parsed.operationType || 'unknown'}, Path: ${parsed.path || 'unknown'})`;
        }
      } catch {
        // Keep raw error message
      }

      if (this.props.compact) {
        return (
          <div className="my-3 bg-white rounded-xl border border-amber-300 shadow-sm p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-amber-900 min-w-0">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-sm font-bold">
                    {this.props.sectionLabel
                      ? `${this.props.sectionLabel} — Silent Watchdog Recovery`
                      : 'Section Auto-Recovery Triggered'}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 break-words">{friendlyDetail}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={this.handleSafeRepairAndRetry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors cursor-pointer shrink-0"
              >
                <Wrench className="w-3.5 h-3.5" />
                Restore Section
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white rounded-xl border border-red-200 shadow-sm p-6">
            <div className="flex items-center gap-3 text-red-700 mb-3">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h2 className="text-lg font-bold">Application Recovery Required</h2>
            </div>
            <p className="text-sm text-slate-700 mb-4 break-words">{friendlyDetail}</p>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={this.handleSafeRepairAndRetry}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition-colors cursor-pointer"
              >
                <Wrench className="w-4 h-4" />
                Auto-Fix & Resume
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-700 text-white text-sm font-semibold hover:bg-blue-800 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                Reload Application
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
