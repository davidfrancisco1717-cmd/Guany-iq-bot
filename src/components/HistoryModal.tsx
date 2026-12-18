import { useMemo, useState } from 'react';
import { History, X } from 'lucide-react';
import { normalizeMarketType } from '../../shared/market.ts';
import type { ForexPositionRecord, MarketType, TradeRecord } from '../../shared/types.ts';
import { useBrokerTheme } from '../context/ThemeContext.tsx';

interface HistoryModalProps {
  open: boolean;
  tradingMode?: MarketType;
  trades: TradeRecord[];
  forexPositions?: ForexPositionRecord[];
  currency: string;
  onClose: () => void;
}

type HistoryFilter = 'ALL' | 'OPEN' | 'WIN' | 'LOSS' | 'EQUAL';

function formatOutcomeLabel(status: TradeRecord['status']): string {
  switch (status) {
    case 'OPEN':
      return 'Em Andamento';
    case 'PENDING':
      return 'A Enviar';
    case 'UNKNOWN':
      return 'A Reconciliar';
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

function formatForexStatusLabel(status: ForexPositionRecord['status']): string {
  switch (status) {
    case 'OPEN':
      return 'Em Andamento';
    case 'CLOSED_TP':
      return 'Take Profit';
    case 'CLOSED_SL':
      return 'Stop Loss';
    case 'CLOSED_MANUAL':
      return 'Fecho Manual';
    case 'CLOSED_AUTO':
      return 'Fecho Auto';
    case 'REJECTED':
      return 'Rejeitada';
    default:
      return 'Aberta';
  }
}

export function HistoryModal({
  open,
  tradingMode = 'BINARY',
  trades,
  forexPositions = [],
  currency,
  onClose,
}: HistoryModalProps) {
  const { theme } = useBrokerTheme();
  const [filter, setFilter] = useState<HistoryFilter>('ALL');

  const isForex = normalizeMarketType(tradingMode, 'BINARY') === 'FOREX';

  const filteredTrades = useMemo(() => {
    if (filter === 'ALL') return trades;
    if (filter === 'OPEN') {
      return trades.filter(
        (t) =>
          t.status === 'OPEN' ||
          t.status === 'PENDING' ||
          t.status === 'UNKNOWN' ||
          t.executionState === 'OPERACAO_EM_ANDAMENTO' ||
          t.executionState === 'ACEITE_PELA_CORRETORA',
      );
    }
    return trades.filter((t) => t.status === filter);
  }, [trades, filter]);

  const filteredForex = useMemo(() => {
    if (filter === 'ALL') return forexPositions;
    if (filter === 'OPEN') return forexPositions.filter((p) => p.status === 'OPEN');
    const settled = forexPositions.filter((p) => p.status !== 'OPEN');
    if (filter === 'WIN') return settled.filter((p) => p.status !== 'REJECTED' && p.realizedPnl > 0);
    if (filter === 'LOSS') return settled.filter((p) => p.status !== 'REJECTED' && p.realizedPnl < 0);
    return settled.filter((p) => p.status !== 'REJECTED' && p.realizedPnl === 0);
  }, [forexPositions, filter]);

  if (!open) return null;

  const count = isForex ? filteredForex.length : filteredTrades.length;

  const filterOptions: Array<{ id: HistoryFilter; label: string }> = [
    { id: 'ALL', label: 'Todas as Operações' },
    { id: 'OPEN', label: 'Em Andamento' },
    { id: 'WIN', label: 'Vitórias' },
    { id: 'LOSS', label: 'Derrotas' },
    { id: 'EQUAL', label: 'Empates' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="full-history-modal-title"
        className="w-full max-w-4xl max-h-[88vh] terminal-panel rounded-xl overflow-hidden shadow-2xl flex flex-col"
      >
        <div className="px-5 py-4 border-b border-[var(--theme-border-muted)] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5" style={{ color: theme.accentNeon }} />
            <div>
              <h2
                id="full-history-modal-title"
                className="font-display text-base font-semibold text-[var(--theme-text-primary)]"
              >
                {isForex ? 'Histórico Completo — Forex CFD' : 'Histórico Completo — Opções Binárias'}
              </h2>
              <p className="text-[11px] text-[var(--theme-text-muted)] tabular-nums">
                {count} registo(s) sincronizado(s) da conta selecionada
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-0.5">
              {filterOptions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilter(item.id)}
                  style={
                    filter === item.id
                      ? {
                          backgroundColor: theme.buttonStartBg,
                          color: theme.buttonStartText,
                        }
                      : undefined
                  }
                  className={`min-h-[34px] px-2.5 rounded-md text-[11px] transition-colors ${
                    filter === item.id
                      ? 'font-semibold'
                      : 'font-medium text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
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
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-bg-surface)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {count === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--theme-text-muted)]">
              Nenhuma operação registada para este filtro na conta atual.
            </div>
          ) : isForex ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--theme-border-muted)] text-[11px] font-mono uppercase tracking-wider text-[var(--theme-text-muted)]">
                    <th className="py-2.5 pr-3 font-medium">ID</th>
                    <th className="py-2.5 px-3 font-medium">Ativo</th>
                    <th className="py-2.5 px-3 font-medium">Direção</th>
                    <th className="py-2.5 px-3 font-medium text-right">Volume</th>
                    <th className="py-2.5 px-3 font-medium">Fecho</th>
                    <th className="py-2.5 px-3 font-medium text-right">Resultado</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Horário</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--theme-border-muted)] text-xs font-mono tabular-nums">
                  {filteredForex.map((pos) => {
                    const brokerId = pos.brokerPositionId || pos.brokerOrderId || pos.id.slice(0, 8);
                    const outcomeColor =
                      pos.status === 'REJECTED' || pos.realizedPnl < 0
                        ? 'text-[#FF4655]'
                        : pos.realizedPnl > 0
                          ? 'text-[#00FF91]'
                          : 'text-[var(--theme-text-muted)]';
                    const profitPrefix = pos.realizedPnl > 0 ? '+' : '';
                    return (
                      <tr key={pos.id} className="hover:bg-[var(--theme-bg-surface)]">
                        <td className="py-2.5 pr-3 text-[var(--theme-text-muted)]">#{brokerId}</td>
                        <td className="py-2.5 px-3 font-semibold text-[var(--theme-text-primary)]">{pos.asset}</td>
                        <td
                          className={`py-2.5 px-3 font-semibold ${
                            pos.direction === 'BUY' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                          }`}
                        >
                          {pos.direction} · {pos.leverage}x
                        </td>
                        <td className="py-2.5 px-3 text-right text-[var(--theme-text-primary)]">
                          {pos.volume.toFixed(2)} {currency}
                        </td>
                        <td className={`py-2.5 px-3 font-semibold ${outcomeColor}`}>
                          {formatForexStatusLabel(pos.status)}
                        </td>
                        <td className={`py-2.5 px-3 text-right font-semibold ${outcomeColor}`}>
                          {pos.status === 'REJECTED'
                            ? '—'
                            : `${profitPrefix}${pos.realizedPnl.toFixed(2)} ${currency}`}
                        </td>
                        <td className="py-2.5 pl-3 text-right text-[var(--theme-text-muted)]">
                          {new Date(pos.closedAt ?? pos.openedAt).toLocaleString('pt-PT', {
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
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--theme-border-muted)] text-[11px] font-mono uppercase tracking-wider text-[var(--theme-text-muted)]">
                    <th className="py-2.5 pr-3 font-medium">ID / Sinal</th>
                    <th className="py-2.5 px-3 font-medium">Ativo</th>
                    <th className="py-2.5 px-3 font-medium">Direção</th>
                    <th className="py-2.5 px-3 font-medium text-right">Stake</th>
                    <th className="py-2.5 px-3 font-medium text-right">Pag. Bruto</th>
                    <th className="py-2.5 px-3 font-medium">Resultado</th>
                    <th className="py-2.5 px-3 font-medium text-right">Líquido ({currency})</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Horário</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--theme-border-muted)] text-xs font-mono tabular-nums">
                  {filteredTrades.map((trade) => {
                    const brokerId = trade.brokerOrderId || trade.brokerPositionId || trade.id.slice(0, 8);
                    const outcomeColor =
                      trade.status === 'WIN'
                        ? 'text-[#00FF91]'
                        : trade.status === 'LOSS' || trade.status === 'REJECTED'
                          ? 'text-[#FF4655]'
                          : 'text-[var(--theme-text-muted)]';
                    const isSettled =
                      trade.status === 'WIN' || trade.status === 'LOSS' || trade.status === 'EQUAL';
                    const grossPayout =
                      trade.payoutAmount !== null && trade.payoutAmount !== undefined
                        ? trade.payoutAmount
                        : isSettled
                          ? Math.max(0, trade.amount + trade.profit)
                          : null;
                    const profitPrefix = trade.profit > 0 ? '+' : '';
                    const closeQuoteText =
                      trade.closePrice !== null &&
                      trade.closePrice !== undefined &&
                      Number.isFinite(trade.closePrice)
                        ? String(trade.closePrice)
                        : '—';
                    return (
                      <tr
                        key={trade.id}
                        className="hover:bg-[var(--theme-bg-surface)]"
                        title={`Abertura: ${trade.entryPrice || '—'} | Fecho: ${closeQuoteText}${trade.signalId ? ` | Sinal #${trade.signalId}` : ''}`}
                      >
                        <td className="py-2.5 pr-3 text-[var(--theme-text-muted)]">
                          <span>#{brokerId}</span>
                          {trade.signalId && (
                            <span className="block text-[10px] text-[var(--theme-accent-text)] opacity-80">
                              sig #{trade.signalId.slice(0, 8)}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-[var(--theme-text-primary)]">
                          <span>{trade.asset}</span>
                          {trade.entryPrice > 0 && (
                            <span className="block text-[10px] font-normal text-[var(--theme-text-muted)]">
                              {trade.entryPrice} → {closeQuoteText}
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-2.5 px-3 font-semibold ${
                            trade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                          }`}
                        >
                          {trade.direction}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[var(--theme-text-primary)]">
                          {trade.amount.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[var(--theme-text-secondary)]">
                          {isSettled && grossPayout !== null ? grossPayout.toFixed(2) : '—'}
                        </td>
                        <td className={`py-2.5 px-3 font-semibold ${outcomeColor}`}>
                          {formatOutcomeLabel(trade.status)}
                        </td>
                        <td className={`py-2.5 px-3 text-right font-semibold ${outcomeColor}`}>
                          {isSettled ? `${profitPrefix}${trade.profit.toFixed(2)}` : '—'}
                        </td>
                        <td className="py-2.5 pl-3 text-right text-[var(--theme-text-muted)]">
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
