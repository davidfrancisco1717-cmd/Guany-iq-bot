import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, History, Loader2, Search, X } from 'lucide-react';
import { getBrokerLabel, normalizeMarketType } from '../../shared/market.ts';
import type {
  AccountMode,
  ForexPositionRecord,
  MarketType,
  TradeRecord,
} from '../../shared/types.ts';
import { apiClient } from '../api/client.ts';
import { useBrokerTheme } from '../context/ThemeContext.tsx';
import { getTradeOutcomeDisplay } from '../utils/executionLabels.ts';
import { formatExpirationLabel, formatTimeframeLabel } from '../utils/timeframeLabels.ts';
import { BrokerLogo } from './ui/BrokerLogo.tsx';

interface HistoryModalProps {
  open: boolean;
  tradingMode?: MarketType;
  accountMode?: AccountMode;
  totalTradesCount?: number;
  trades: TradeRecord[];
  forexPositions?: ForexPositionRecord[];
  currency: string;
  onClose: () => void;
}

type HistoryFilter = 'ALL' | 'OPEN' | 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'UNKNOWN';
const PAGE_SIZE = 100;

function formatForexStatusLabel(status: ForexPositionRecord['status']): string {
  switch (status) {
    case 'OPEN':
      return 'EM ANDAMENTO';
    case 'CLOSED_TP':
      return 'TAKE PROFIT';
    case 'CLOSED_SL':
      return 'STOP LOSS';
    case 'CLOSED_MANUAL':
      return 'FECHO MANUAL';
    case 'CLOSED_AUTO':
      return 'FECHO AUTO';
    case 'REJECTED':
      return 'REJEITADA';
    default:
      return 'ABERTA';
  }
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function HistoryModal({
  open,
  tradingMode = 'BINARY',
  accountMode,
  totalTradesCount,
  trades,
  forexPositions = [],
  currency,
  onClose,
}: HistoryModalProps) {
  const { theme } = useBrokerTheme();
  const [filter, setFilter] = useState<HistoryFilter>('ALL');
  const [search, setSearch] = useState('');
  const [remoteTrades, setRemoteTrades] = useState<TradeRecord[] | null>(null);
  const [remoteTotal, setRemoteTotal] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);

  const isForex = normalizeMarketType(tradingMode, 'BINARY') === 'FOREX';

  const loadTradesPage = useCallback(
    async (offset: number, append: boolean) => {
      if (isForex) return;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setFetchError(null);
      try {
        const res = await apiClient.getTradesHistory({
          limit: PAGE_SIZE,
          offset,
          status: filter,
          accountMode,
          search: search.trim() || undefined,
        });
        setRemoteTotal(res.total);
        setRemoteTrades((prev) => {
          if (!append || !prev) return res.trades;
          const map = new Map<string, TradeRecord>();
          for (const t of prev) map.set(t.id, t);
          for (const t of res.trades) map.set(t.id, t);
          return Array.from(map.values()).sort((a, b) => b.openedAt - a.openedAt);
        });
      } catch (err) {
        setFetchError(err instanceof Error ? err.message : 'Erro ao carregar histórico completo.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [accountMode, filter, isForex, search],
  );

  useEffect(() => {
    if (!open || isForex) return;
    const timer = window.setTimeout(() => {
      void loadTradesPage(0, false);
    }, search.trim() ? 220 : 0);
    return () => window.clearTimeout(timer);
  }, [open, isForex, filter, search, accountMode, loadTradesPage]);

  useEffect(() => {
    if (!open) {
      setExpandedTradeId(null);
    }
  }, [open]);

  const fallbackFilteredTrades = useMemo(() => {
    let base = trades;
    if (filter === 'OPEN') {
      base = base.filter(
        (t) =>
          t.status === 'OPEN' ||
          t.status === 'PENDING' ||
          t.status === 'UNKNOWN' ||
          t.executionState === 'RESULTADO_PENDENTE',
      );
    } else if (filter !== 'ALL') {
      base = base.filter((t) => t.status === filter);
    }
    const q = search.trim().toLowerCase().replace(/^#/, '');
    if (q) {
      base = base.filter((t) =>
        [t.asset, t.brokerOrderId, t.brokerPositionId, t.strategyName, t.id]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      );
    }
    return base;
  }, [trades, filter, search]);

  const displayedTrades = remoteTrades ?? fallbackFilteredTrades;
  const totalCount = isForex
    ? forexPositions.length
    : (remoteTrades !== null ? remoteTotal : (totalTradesCount ?? displayedTrades.length));

  const filteredForex = useMemo(() => {
    let base = forexPositions;
    if (filter === 'OPEN') base = base.filter((p) => p.status === 'OPEN');
    else if (filter === 'WIN') base = base.filter((p) => p.status !== 'OPEN' && p.status !== 'REJECTED' && p.realizedPnl > 0);
    else if (filter === 'LOSS') base = base.filter((p) => p.status !== 'OPEN' && p.status !== 'REJECTED' && p.realizedPnl < 0);
    else if (filter === 'EQUAL') base = base.filter((p) => p.status !== 'OPEN' && p.status !== 'REJECTED' && p.realizedPnl === 0);
    else if (filter === 'REJECTED') base = base.filter((p) => p.status === 'REJECTED');
    const q = search.trim().toLowerCase().replace(/^#/, '');
    if (q) {
      base = base.filter((p) =>
        [p.asset, p.brokerOrderId, p.brokerPositionId, p.id]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      );
    }
    return base;
  }, [forexPositions, filter, search]);

  if (!open) return null;

  const hasMore = !isForex && remoteTrades !== null && remoteTrades.length < remoteTotal;
  const count = isForex ? filteredForex.length : displayedTrades.length;

  const filterOptions: Array<{ id: HistoryFilter; label: string }> = [
    { id: 'ALL', label: 'Todas' },
    { id: 'OPEN', label: 'Ativas' },
    { id: 'WIN', label: 'Vitórias' },
    { id: 'LOSS', label: 'Derrotas' },
    { id: 'EQUAL', label: 'Empates' },
    { id: 'REJECTED', label: 'Rejeitadas' },
    ...(!isForex ? [{ id: 'UNKNOWN' as HistoryFilter, label: 'A Sincronizar' }] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="full-history-modal-title"
        className="w-full max-w-6xl max-h-[90vh] terminal-panel rounded-xl overflow-hidden shadow-2xl flex flex-col"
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
                {count} de {totalCount} registo(s) da base de dados persistida
                {accountMode ? ` · Conta ${accountMode === 'PRACTICE' ? 'DEMO' : accountMode}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar histórico"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-bg-surface)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-[var(--theme-border-muted)] flex flex-wrap items-center justify-between gap-2.5 shrink-0 bg-[var(--theme-bg-surface)]/40">
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] p-0.5">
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
                className={`min-h-[30px] px-2.5 rounded-md text-[11px] transition-colors whitespace-nowrap ${
                  filter === item.id
                    ? 'font-semibold'
                    : 'font-medium text-[var(--theme-text-muted)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[200px] flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-[var(--theme-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ativo, ID corretora ou estratégia..."
              className="w-full h-8 pl-8 pr-3 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] text-xs text-[var(--theme-text-primary)] placeholder:text-[var(--theme-text-muted)] focus:outline-none focus:border-[var(--theme-accent-border)]"
            />
          </div>
        </div>

        {fetchError && (
          <div className="px-5 py-2 bg-[#1a080b] border-b border-[#FF4655]/40 text-xs text-[#FF8A94]">
            {fetchError} — a mostrar registos recentes já carregados.
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {loading && displayedTrades.length === 0 ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--theme-text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>A carregar histórico completo...</span>
            </div>
          ) : count === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--theme-text-muted)]">
              Nenhuma operação registada para este filtro na conta atual.
            </div>
          ) : isForex ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--theme-border-muted)] text-[11px] font-mono uppercase tracking-wider text-[var(--theme-text-muted)]">
                    <th className="py-2.5 pr-3 font-medium">ID Corretora</th>
                    <th className="py-2.5 px-3 font-medium">Ativo</th>
                    <th className="py-2.5 px-3 font-medium">Direção</th>
                    <th className="py-2.5 px-3 font-medium text-right">Volume</th>
                    <th className="py-2.5 px-3 font-medium">Estado</th>
                    <th className="py-2.5 px-3 font-medium text-right">Resultado</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Abertura / Fecho</th>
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
                          <span className="block">{formatDateTime(pos.openedAt)}</span>
                          {pos.closedAt && (
                            <span className="block text-[10px]">→ {formatDateTime(pos.closedAt)}</span>
                          )}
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
                    <th className="py-2.5 pr-3 font-medium">Corretora / ID</th>
                    <th className="py-2.5 px-3 font-medium">Ativo / Estratégia</th>
                    <th className="py-2.5 px-3 font-medium">Direção</th>
                    <th className="py-2.5 px-3 font-medium text-right">Investido</th>
                    <th className="py-2.5 px-3 font-medium text-right">Pag. Bruto</th>
                    <th className="py-2.5 px-3 font-medium">Estado / Resultado</th>
                    <th className="py-2.5 px-3 font-medium text-right">Líquido ({currency})</th>
                    <th className="py-2.5 px-3 font-medium text-right">Saldo (Antes → Depois)</th>
                    <th className="py-2.5 pl-3 font-medium text-right">Abertura / Fecho</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--theme-border-muted)] text-xs font-mono tabular-nums">
                  {displayedTrades.map((trade) => {
                    const brokerId = trade.brokerOrderId || trade.brokerPositionId || trade.id.slice(0, 8);
                    const outcome = getTradeOutcomeDisplay(trade);
                    const isSettled =
                      trade.status === 'WIN' || trade.status === 'LOSS' || trade.status === 'EQUAL';
                    const grossPayout =
                      trade.payoutAmount !== null && trade.payoutAmount !== undefined
                        ? trade.payoutAmount
                        : isSettled
                          ? Math.max(0, trade.amount + trade.profit)
                          : null;
                    const profitPrefix = trade.profit > 0 ? '+' : '';
                    const isExpanded = expandedTradeId === trade.id;
                    const hasDetails =
                      Boolean(trade.reconciliationNote) ||
                      Boolean(trade.rejectionReason) ||
                      Boolean(trade.syncHistory && trade.syncHistory.length > 0);
                    return (
                      <tr key={trade.id} className="align-top">
                        <td className="py-2.5 pr-3 text-[var(--theme-text-muted)]" colSpan={isExpanded ? 9 : 1}>
                          {isExpanded ? (
                            <div className="space-y-2 py-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex flex-wrap items-center gap-1.5 font-semibold text-[var(--theme-text-primary)]">
                                  <span>{trade.asset} · {trade.direction} · #{brokerId}</span>
                                  {trade.broker && (
                                    <span className="inline-flex items-center gap-1 text-[var(--theme-text-secondary)] font-normal">
                                      <BrokerLogo broker={trade.broker} size="xs" />
                                      <span>{getBrokerLabel(trade.broker)}</span>
                                    </span>
                                  )}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setExpandedTradeId(null)}
                                  className="text-[11px] inline-flex items-center gap-1 text-[var(--theme-accent-text)] hover:underline"
                                >
                                  <span>Recolher</span>
                                  <ChevronUp className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] bg-[var(--theme-bg-surface)] rounded-lg p-2.5 border border-[var(--theme-border-muted)]">
                                <div>
                                  <span className="block text-[var(--theme-text-muted)]">Estratégia</span>
                                  <span className="text-[var(--theme-text-primary)]">{trade.strategyName || '—'}</span>
                                </div>
                                <div>
                                  <span className="block text-[var(--theme-text-muted)]">Timeframe / Expiração</span>
                                  <span className="text-[var(--theme-text-primary)]">
                                    {trade.timeframeSeconds ? formatTimeframeLabel(trade.timeframeSeconds) : '—'} ·{' '}
                                    {formatExpirationLabel(trade.durationMinutes)}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[var(--theme-text-muted)]">Cotação</span>
                                  <span className="text-[var(--theme-text-primary)]">
                                    {trade.entryPrice > 0 ? trade.entryPrice : '—'} → {trade.closePrice ?? '—'}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[var(--theme-text-muted)]">Investido / Líquido</span>
                                  <span className={outcome.toneClass}>
                                    {trade.amount.toFixed(2)} / {isSettled ? `${profitPrefix}${trade.profit.toFixed(2)}` : '—'} {currency}
                                  </span>
                                </div>
                              </div>
                              {trade.reconciliationNote && (
                                <p className="text-[11px] text-[var(--theme-text-secondary)]">
                                  Nota: {trade.reconciliationNote}
                                </p>
                              )}
                              {trade.rejectionReason && (
                                <p className="text-[11px] text-[#FF8A94]">
                                  Rejeição: {trade.rejectionReason}
                                </p>
                              )}
                              {trade.syncHistory && trade.syncHistory.length > 0 && (
                                <div className="space-y-1 pt-1">
                                  <span className="block text-[10px] uppercase tracking-wider text-[var(--theme-text-muted)]">
                                    Histórico de Sincronização
                                  </span>
                                  {trade.syncHistory.map((ev, idx) => (
                                    <div
                                      key={`${ev.timestamp}-${idx}`}
                                      className="text-[11px] flex flex-wrap items-center gap-2 text-[var(--theme-text-secondary)] border-l-2 border-[var(--theme-accent-border)] pl-2"
                                    >
                                      <span className="text-[var(--theme-text-muted)]">
                                        {formatDateTime(ev.timestamp)}
                                      </span>
                                      <span className="font-semibold text-[var(--theme-text-primary)]">
                                        {ev.executionState || ev.toStatus}
                                      </span>
                                      <span>{ev.note}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div>
                              <span className="text-[var(--theme-text-primary)]">#{brokerId}</span>
                              {trade.broker && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-[var(--theme-text-secondary)] mt-0.5">
                                  <BrokerLogo broker={trade.broker} size="xs" />
                                  <span>{getBrokerLabel(trade.broker)}</span>
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        {!isExpanded && (
                          <>
                            <td className="py-2.5 px-3">
                              <span className="font-semibold text-[var(--theme-text-primary)]">
                                {trade.asset}
                              </span>
                              <span className="block text-[10px] text-[var(--theme-text-muted)]">
                                {trade.timeframeSeconds ? `${formatTimeframeLabel(trade.timeframeSeconds)} · ` : ''}
                                {formatExpirationLabel(trade.durationMinutes)}
                                {trade.strategyName ? ` · ${trade.strategyName}` : ''}
                              </span>
                            </td>
                            <td
                              className={`py-2.5 px-3 font-semibold ${
                                trade.direction === 'CALL' ? 'text-[#00FF91]' : 'text-[#FF4655]'
                              }`}
                            >
                              {trade.direction}
                              {trade.galeLevel && trade.galeLevel > 0 ? (
                                <span className="block text-[10px] text-[#F5C451]">
                                  G{trade.galeLevel}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[var(--theme-text-primary)]">
                              {trade.amount.toFixed(2)}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[var(--theme-text-secondary)]">
                              {isSettled && grossPayout !== null ? grossPayout.toFixed(2) : '—'}
                            </td>
                            <td className={`py-2.5 px-3 font-semibold ${outcome.toneClass}`}>
                              <span>{outcome.label}</span>
                              {hasDetails && (
                                <button
                                  type="button"
                                  onClick={() => setExpandedTradeId(trade.id)}
                                  className="ml-1.5 inline-flex items-center text-[10px] font-normal text-[var(--theme-accent-text)] hover:underline"
                                  title="Ver detalhes e histórico de sincronização"
                                >
                                  <ChevronDown className="w-3 h-3" />
                                </button>
                              )}
                            </td>
                            <td className={`py-2.5 px-3 text-right font-semibold ${outcome.toneClass}`}>
                              {isSettled ? `${profitPrefix}${trade.profit.toFixed(2)}` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[10px] text-[var(--theme-text-secondary)] whitespace-nowrap">
                              {trade.balanceBefore !== null && trade.balanceBefore !== undefined
                                ? trade.balanceBefore.toFixed(2)
                                : '—'}
                              {' → '}
                              {trade.balanceAfter !== null && trade.balanceAfter !== undefined
                                ? trade.balanceAfter.toFixed(2)
                                : '—'}
                            </td>
                            <td className="py-2.5 pl-3 text-right text-[var(--theme-text-muted)] whitespace-nowrap">
                              <span className="block">{formatDateTime(trade.openedAt)}</span>
                              {trade.closedAt && (
                                <span className="block text-[10px]">
                                  → {formatDateTime(trade.closedAt)}
                                </span>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {hasMore && (
                <div className="pt-4 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void loadTradesPage(displayedTrades.length, true)}
                    className="min-h-[36px] px-4 rounded-lg border border-[var(--theme-border-muted)] bg-[var(--theme-bg-surface)] hover:bg-[var(--theme-bg-elevated)] text-xs font-mono font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-2 disabled:opacity-50"
                  >
                    {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      Carregar mais ({remoteTotal - displayedTrades.length} restante(s))
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
