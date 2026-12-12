import { useMemo, useState } from 'react';
import { History, X } from 'lucide-react';
import type { TradeRecord } from '../../shared/types.ts';

interface HistoryModalProps {
  open: boolean;
  trades: TradeRecord[];
  currency: string;
  onClose: () => void;
}

type HistoryFilter = 'ALL' | 'WIN' | 'LOSS' | 'EQUAL';

function formatOutcomeLabel(status: TradeRecord['status']): string {
  switch (status) {
    case 'WIN':
      return 'Vitória';
    case 'LOSS':
      return 'Derrota';
    case 'EQUAL':
      return 'Empate';
    case 'REJECTED':
      return 'Rejeitada';
    default:
      return status;
  }
}

export function HistoryModal({ open, trades, currency, onClose }: HistoryModalProps) {
  const [filter, setFilter] = useState<HistoryFilter>('ALL');

  const filtered = useMemo(() => {
    const settled = trades.filter(
      (t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL' || t.status === 'REJECTED',
    );
    if (filter === 'ALL') return settled;
    return settled.filter((t) => t.status === filter);
  }, [trades, filter]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="full-history-modal-title"
        className="w-full max-w-4xl max-h-[88vh] terminal-panel rounded-xl overflow-hidden shadow-2xl flex flex-col"
      >
        <div className="px-5 py-4 border-b border-[rgba(85,125,105,0.22)] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#00FF88]" />
            <div>
              <h2
                id="full-history-modal-title"
                className="font-display text-base font-semibold text-[#EAF7F0]"
              >
                Histórico Completo de Operações
              </h2>
              <p className="text-[11px] text-[#82958B] tabular-nums">
                {filtered.length} registo(s) sincronizado(s) da conta selecionada
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-[rgba(85,125,105,0.24)] bg-[#0a100e] p-0.5">
              {(
                [
                  { id: 'ALL', label: 'Todas' },
                  { id: 'WIN', label: 'Vitórias' },
                  { id: 'LOSS', label: 'Derrotas' },
                  { id: 'EQUAL', label: 'Empates' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilter(item.id)}
                  className={`min-h-[34px] px-2.5 rounded-md text-[11px] font-medium transition-colors ${
                    filter === item.id
                      ? 'bg-[#00FF88] text-[#050807] font-semibold'
                      : 'text-[#82958B] hover:text-[#EAF7F0]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar histórico"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#82958B] hover:text-[#EAF7F0] hover:bg-[#101a16]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#82958B]">
              Nenhuma operação registada para este filtro na conta atual.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[rgba(85,125,105,0.22)] text-[11px] font-mono uppercase tracking-wider text-[#82958B]">
                    <th className="py-2.5 pr-3 font-medium">ID</th>
                    <th className="py-2.5 px-3 font-medium">Ativo</th>
                    <th className="py-2.5 px-3 font-medium">Direção</th>
                    <th className="py-2.5 px-3 font-medium text-right">Investimento</th>
                    <th className="py-2.5 px-3 font-medium">Resultado</th>
                    <th className="py-2.5 px-3 font-medium text-right">Financeiro</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Horário</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgba(85,125,105,0.14)] text-xs font-mono tabular-nums">
                  {filtered.map((trade) => {
                    const brokerId = trade.brokerOrderId || trade.brokerPositionId || trade.id.slice(0, 8);
                    const outcomeColor =
                      trade.status === 'WIN'
                        ? 'text-[#00FF88]'
                        : trade.status === 'LOSS' || trade.status === 'REJECTED'
                          ? 'text-[#FF4655]'
                          : 'text-[#82958B]';
                    const profitPrefix = trade.profit > 0 ? '+' : '';
                    return (
                      <tr key={trade.id} className="hover:bg-[#101a16]/60">
                        <td className="py-2.5 pr-3 text-[#82958B]">#{brokerId}</td>
                        <td className="py-2.5 px-3 font-semibold text-[#EAF7F0]">{trade.asset}</td>
                        <td
                          className={`py-2.5 px-3 font-semibold ${
                            trade.direction === 'CALL' ? 'text-[#00FF88]' : 'text-[#FF4655]'
                          }`}
                        >
                          {trade.direction}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#EAF7F0]">
                          {trade.amount.toFixed(2)} {currency}
                        </td>
                        <td className={`py-2.5 px-3 font-semibold ${outcomeColor}`}>
                          {formatOutcomeLabel(trade.status)}
                        </td>
                        <td className={`py-2.5 px-3 text-right font-semibold ${outcomeColor}`}>
                          {profitPrefix}
                          {trade.profit.toFixed(2)} {currency}
                        </td>
                        <td className="py-2.5 pl-3 text-right text-[#82958B]">
                          {new Date(trade.closedAt ?? trade.openedAt).toLocaleString('pt-PT', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
