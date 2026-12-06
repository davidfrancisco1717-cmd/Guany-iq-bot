import { useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, X } from 'lucide-react';
import type { BotConfig, BrokerBalance } from '../../shared/types.ts';

interface RealAccountModalProps {
  open: boolean;
  demoValidated: boolean;
  realBalance: BrokerBalance | undefined;
  config: BotConfig;
  onValidateDemo: () => Promise<void>;
  onConfirmReal: (confirmPhrase: string) => Promise<void>;
  onClose: () => void;
}

export function RealAccountModal({
  open,
  demoValidated,
  realBalance,
  config,
  onValidateDemo,
  onConfirmReal,
  onClose,
}: RealAccountModalProps) {
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onConfirmReal(confirmPhrase);
      setConfirmPhrase('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao confirmar conta REAL.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="real-account-modal-title"
        className="w-full max-w-lg bg-[#101512] border border-[#25332B] rounded-lg overflow-hidden shadow-2xl"
      >
        <div className="px-6 py-4 border-b border-[#25332B] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-5 h-5 text-[#F5C451]" />
            <h3
              id="real-account-modal-title"
              className="font-display text-base font-semibold text-[#F2F7F4]"
            >
              Ativação da Conta REAL
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="text-[#8C9B92] hover:text-[#F2F7F4] p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="p-3.5 rounded-lg bg-[#F5C451]/10 border border-[#F5C451]/35 text-xs text-[#F5C451] leading-relaxed flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              A conta REAL utiliza capital financeiro verdadeiro. As operações automáticas podem resultar em perda financeira.
              Verifique todos os limites de risco antes de prosseguir.
            </span>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-[#161E19] border border-[#25332B]">
              <span className="text-[#F2F7F4]">1. Validação em Conta DEMO (PRACTICE)</span>
              {demoValidated ? (
                <span className="text-[#00D68F] font-medium flex items-center gap-1 shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Concluída
                </span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onValidateDemo();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="min-h-[36px] px-3 py-1.5 rounded bg-[#00D68F] hover:bg-[#00A86B] text-[#080B0A] font-semibold shrink-0"
                >
                  Confirmar Teste DEMO
                </button>
              )}
            </div>

            <div className="p-3 rounded-lg bg-[#161E19] border border-[#25332B] space-y-1.5">
              <p className="text-[#F2F7F4] font-medium">2. Limites de Risco Ativos</p>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-[#8C9B92] tabular-nums">
                <span>Entrada Fixa: {config.stakeAmount.toFixed(2)}</span>
                <span>Stop Loss Diário: {config.dailyLossLimit.toFixed(2)}</span>
                <span>Take Profit Diário: {config.dailyProfitTarget.toFixed(2)}</span>
                <span>Máx. Operações/Dia: {config.maxDailyTrades}</span>
              </div>
              {realBalance && (
                <p className="font-mono text-[11px] text-[#F2F7F4] pt-1 tabular-nums">
                  Saldo REAL detetado: {realBalance.amount.toFixed(2)} {realBalance.currency}
                </p>
              )}
            </div>
          </div>

          {error && (
            <p className="text-xs text-[#FF4D5A] bg-[#FF4D5A]/12 border border-[#FF4D5A]/40 rounded-lg p-3">
              {error}
            </p>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#F2F7F4] mb-1.5">
                Escreva <code className="font-mono text-[#00D68F]">CONFIRMAR REAL</code> para desbloquear a conta real:
              </label>
              <input
                type="text"
                required
                disabled={!demoValidated || busy}
                value={confirmPhrase}
                onChange={(e) => setConfirmPhrase(e.target.value)}
                placeholder="CONFIRMAR REAL"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4] placeholder-[#8C9B92]/60 focus:outline-none focus:border-[#00D68F] disabled:opacity-40"
              />
            </div>

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[#25332B] bg-[#161E19] text-xs font-medium text-[#8C9B92] hover:text-[#F2F7F4]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={!demoValidated || busy || confirmPhrase.trim().toUpperCase() !== 'CONFIRMAR REAL'}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[#FF4D5A] hover:bg-[#FF4D5A]/90 disabled:opacity-40 text-xs font-semibold text-white transition-colors"
              >
                {busy ? 'A ativar...' : 'Desbloquear Conta REAL'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
