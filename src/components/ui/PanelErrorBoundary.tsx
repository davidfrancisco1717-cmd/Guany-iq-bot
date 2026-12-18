import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface PanelErrorBoundaryProps {
  label?: string;
  onRecover?: () => void;
  children: ReactNode;
}

interface PanelErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class PanelErrorBoundary extends Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  state: PanelErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: Error): PanelErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Erro de renderização no componente visual.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[UI Recovery] ${this.props.label || 'Painel'}:`, error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onRecover?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="rounded-xl border border-[#F5C451]/45 bg-[var(--theme-bg-panel)] p-5 text-[var(--theme-text-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-[#F5C451] shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <p className="font-display text-sm font-bold text-[#F5C451]">
                Recuperação Visual — {this.props.label || 'Painel'}
              </p>
              <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                Ocorreu uma falha isolada na renderização gráfica. A ligação à corretora e o estado do robô permanecem intactos.
              </p>
              {this.state.errorMessage && (
                <p className="font-mono text-[11px] text-[var(--theme-text-muted)] truncate">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={this.handleReset}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[var(--theme-btn-start)] hover:brightness-110 text-[var(--theme-btn-start-text)] font-display text-xs font-extrabold tracking-wide inline-flex items-center justify-center gap-2 shrink-0 transition-all"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Recuperar Painel</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
