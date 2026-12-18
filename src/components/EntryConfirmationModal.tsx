import { useEffect, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, CheckCircle2, Clock, ShieldCheck, XCircle } from 'lucide-react';
import type { PendingEntryOpportunity } from '../../shared/types.ts';
import { formatExpirationLabel } from '../utils/timeframeLabels.ts';
import { useBrokerTheme } from '../context/ThemeContext.tsx';

interface EntryConfirmationModalProps {
  opportunity: PendingEntryOpportunity | null;
  currency: string;
  busy: boolean;
  onConfirm: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
}

export function EntryConfirmationModal({
  opportunity,
  currency,
  busy,
  onConfirm,
  onReject,
}: EntryConfirmationModalProps) {
  const { theme } = useBrokerTheme();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!opportunity) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [opportunity?.id]);

  if (!opportunity) return null;

  const remainingSec = Math.max(0, Math.ceil((opportunity.expiresAt - nowMs) / 1000));
  const isCall = opportunity.direction === 'CALL';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="entry-confirm-title"
        style={{ borderColor: theme.borderAccent }}
        className="w-full max-w-lg terminal-panel rounded-xl overflow-hidden shadow-2xl border"
      >
        <div className="px-5 py-4 border-b border-[var(--theme-border-muted)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5" style={{ color: theme.accentNeon }} />
            <div>
              <h2
                id="entry-confirm-title"
                className="font-display text-base font-semibold text-[var(--theme-text-primary)]"
              >
                Confirmação de Entrada
              </h2>
              <p className="text-[11px] text-[var(--theme-text-muted)]">
                Motor {opportunity.strategyName} · A aguardar sua decisão
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 font-mono text-xs text-[#F5C451] tabular-nums">
            <Clock className="w-3.5 h-3.5" />
            <span>{remainingSec}s</span>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] rounded-lg p-3.5">
            <div>
              <span className="block text-[10px] uppercase tracking-wider text-[var(--theme-text-muted)]">Ativo</span>
              <span className="font-mono text-sm font-bold text-[var(--theme-text-primary)] mt-0.5 block">
                {opportunity.asset}
              </span>
            </div>

            <div>
              <span className="block text-[10px] uppercase tracking-wider text-[var(--theme-text-muted)]">Direção</span>
              <span
                className={`inline-flex items-center gap-1 font-mono text-sm font-bold mt-0.5 ${
                  isCall ? 'text-[#00FF91]' : 'text-[#FF4655]'
                }`}
              >
                {isCall ? (
                  <ArrowUpRight className="w-4 h-4" />
                ) : (
                  <ArrowDownRight className="w-4 h-4" />
                )}
                {opportunity.direction}
              </span>
            </div>

            <div>
              <span className="block text-[10px] uppercase tracking-wider text-[var(--theme-text-muted)]">Valor</span>
              <span className="font-mono text-sm font-semibold text-[var(--theme-text-primary)] mt-0.5 block tabular-nums">
                {opportunity.amount.toFixed(2)} {currency}
              </span>
            </div>

            <div>
              <span className="block text-[10px] uppercase tracking-wider text-[var(--theme-text-muted)]">Expiração</span>
              <span className="font-mono text-sm font-semibold text-[var(--theme-text-primary)] mt-0.5 block">
                {formatExpirationLabel(opportunity.durationMinutes)}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--theme-text-muted)]">
                Validade técnica (confluência)
              </span>
              <span
                className="font-mono font-bold tabular-nums"
                style={{ color: theme.textAccent }}
              >
                {opportunity.qualityScore} / 100
                {opportunity.payoutPercent !== null ? ` · Payout ${opportunity.payoutPercent}%` : ''}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[var(--theme-bg-elevated)] overflow-hidden">
              <div
                className="h-full transition-all"
                style={{
                  width: `${Math.min(100, Math.max(5, opportunity.qualityScore))}%`,
                  backgroundColor: theme.accent,
                }}
              />
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[var(--theme-bg-surface)] border border-[var(--theme-border-muted)] space-y-1.5">
            <span className="block text-[10px] font-mono uppercase tracking-wider text-[var(--theme-text-muted)]">
              Motivo técnico ({opportunity.strategyName})
            </span>
            <p className="text-xs text-[var(--theme-text-primary)] leading-relaxed">{opportunity.technicalReason}</p>
            {opportunity.internalModulesUsed.length > 0 && (
              <p className="text-[11px] font-mono text-[var(--theme-text-muted)] pt-0.5">
                Módulos: {opportunity.internalModulesUsed.join(' · ')}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onReject(opportunity.id)}
              className="min-h-[48px] px-4 py-2.5 rounded-lg border border-[#FF4655]/50 bg-[#FF4655]/12 hover:bg-[#FF4655]/20 text-[#FF8A94] text-xs font-bold tracking-wide flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <XCircle className="w-4 h-4" />
              <span>REJEITAR ENTRADA</span>
            </button>

            <button
              type="button"
              disabled={busy || remainingSec === 0}
              onClick={() => void onConfirm(opportunity.id)}
              style={{
                backgroundColor: theme.buttonStartBg,
                color: theme.buttonStartText,
                boxShadow: `0 0 18px ${theme.glowColor}`,
              }}
              className="min-h-[48px] px-4 py-2.5 rounded-lg hover:brightness-110 text-xs font-bold tracking-wide flex items-center justify-center gap-2 disabled:opacity-50 transition-all"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{busy ? 'A enviar...' : 'CONFIRMAR ENTRADA'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
