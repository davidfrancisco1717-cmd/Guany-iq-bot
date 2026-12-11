import { useMemo, useState } from 'react';
import type { EventLogItem, SessionSnapshot } from '../../../shared/types.ts';
import { DecisionBadge, EmptyState, KpiCard } from '../ui/TerminalPrimitives.tsx';
import { getRejectionCategoryLabel, getRejectionCategoryTone } from '../../utils/rejectionLabels.ts';

export function HistoryStatsSection({ snapshot }: { snapshot: SessionSnapshot }) {
  const [dateFilter, setDateFilter] = useState('');
  const [assetFilter, setAssetFilter] = useState('ALL');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'CALL' | 'PUT' | 'AGUARDAR'>('ALL');
  const [patternFilter, setPatternFilter] = useState('ALL');
  const [activeSubView, setActiveSubView] = useState<'stats' | 'signals' | 'trades' | 'events'>('stats');
  const [eventCategory, setEventCategory] = useState<'ALL' | EventLogItem['category']>('ALL');

  const currency = snapshot.activeBalance?.currency || 'USD';

  const uniqueAssets = useMemo(() => {
    const set = new Set<string>();
    for (const t of snapshot.trades) set.add(t.asset);
    for (const h of snapshot.analysisHistory || []) set.add(h.asset);
    return Array.from(set).sort();
  }, [snapshot.trades, snapshot.analysisHistory]);

  const uniquePatterns = useMemo(() => {
    const set = new Set<string>();
    for (const h of snapshot.analysisHistory || []) {
      for (const p of h.patternsIdentified || []) set.add(p);
    }
    return Array.from(set).sort();
  }, [snapshot.analysisHistory]);

  const matchesDate = (ts: number) => {
    if (!dateFilter) return true;
    const d = new Date(ts);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate(),
    ).padStart(2, '0')}`;
    return iso === dateFilter;
  };

  const filteredTrades = useMemo(() => {
    const signalByTradeId = new Map(
      (snapshot.analysisHistory || [])
        .filter((h) => h.tradeId)
        .map((h) => [h.tradeId!, h]),
    );
    return snapshot.trades.filter((t) => {
      if (!matchesDate(t.openedAt)) return false;
      if (assetFilter !== 'ALL' && t.asset !== assetFilter) return false;
      if (directionFilter !== 'ALL' && t.direction !== directionFilter) return false;
      if (patternFilter !== 'ALL') {
        const linked = signalByTradeId.get(t.id);
        if (!linked || !(linked.patternsIdentified || []).includes(patternFilter)) {
          return false;
        }
      }
      return true;
    });
  }, [snapshot.trades, snapshot.analysisHistory, dateFilter, assetFilter, directionFilter, patternFilter]);

  const filteredSignals = useMemo(() => {
    return (snapshot.analysisHistory || []).filter((h) => {
      if (!matchesDate(h.createdAt)) return false;
      if (assetFilter !== 'ALL' && h.asset !== assetFilter) return false;
      if (directionFilter !== 'ALL' && h.direction !== directionFilter) return false;
      if (patternFilter !== 'ALL' && !(h.patternsIdentified || []).includes(patternFilter)) {
        return false;
      }
      return true;
    });
  }, [snapshot.analysisHistory, dateFilter, assetFilter, directionFilter, patternFilter]);

  const filteredPatternStats = useMemo(() => {
    return (snapshot.patternStats || []).filter((st) => {
      if (assetFilter !== 'ALL' && st.asset !== assetFilter) return false;
      if (patternFilter !== 'ALL' && st.patternTag !== patternFilter) return false;
      return true;
    });
  }, [snapshot.patternStats, assetFilter, patternFilter]);

  const settledTrades = filteredTrades.filter((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL');
  const wins = settledTrades.filter((t) => t.status === 'WIN').length;
  const losses = settledTrades.filter((t) => t.status === 'LOSS').length;
  const winRate = wins + losses > 0 ? (wins / (wins + losses)) * 100 : null;
  const netProfit = settledTrades.reduce((acc, t) => acc + t.profit, 0);

  const byAsset = useMemo(() => {
    const map = new Map<string, { asset: string; wins: number; losses: number; profit: number; total: number }>();
    for (const t of settledTrades) {
      const cur = map.get(t.asset) ?? { asset: t.asset, wins: 0, losses: 0, profit: 0, total: 0 };
      cur.total += 1;
      if (t.status === 'WIN') cur.wins += 1;
      if (t.status === 'LOSS') cur.losses += 1;
      cur.profit += t.profit;
      map.set(t.asset, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [settledTrades]);

  const byTimeframe = useMemo(() => {
    const map = new Map<number, { tf: number; signals: number; wins: number; losses: number }>();
    for (const h of filteredSignals) {
      const cur = map.get(h.timeframeSeconds) ?? { tf: h.timeframeSeconds, signals: 0, wins: 0, losses: 0 };
      cur.signals += 1;
      if (h.outcome === 'WIN') cur.wins += 1;
      if (h.outcome === 'LOSS') cur.losses += 1;
      map.set(h.timeframeSeconds, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.tf - b.tf);
  }, [filteredSignals]);

  const byDay = useMemo(() => {
    const map = new Map<string, { day: string; trades: number; wins: number; losses: number; profit: number }>();
    for (const t of settledTrades) {
      const d = new Date(t.openedAt);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate(),
      ).padStart(2, '0')}`;
      const cur = map.get(dayKey) ?? { day: dayKey, trades: 0, wins: 0, losses: 0, profit: 0 };
      cur.trades += 1;
      if (t.status === 'WIN') cur.wins += 1;
      if (t.status === 'LOSS') cur.losses += 1;
      cur.profit += t.profit;
      map.set(dayKey, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.day.localeCompare(a.day));
  }, [settledTrades]);

  const filteredEvents = useMemo(() => {
    if (eventCategory === 'ALL') return snapshot.events;
    return snapshot.events.filter((ev) => ev.category === eventCategory);
  }, [snapshot.events, eventCategory]);

  return (
    <div className="space-y-5">
      {/* Global Filters */}
      <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#EAF7F0]">
              Histórico e Estatísticas Reais
            </h2>
            <p className="text-xs text-[#82958B] mt-0.5">
              Cálculos baseados exclusivamente nos sinais e operações efetivamente registados.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
            {(
              [
                ['stats', 'Estatísticas'],
                ['signals', 'Sinais'],
                ['trades', 'Operações'],
                ['events', 'Eventos'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveSubView(id)}
                className={`px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  activeSubView === id
                    ? 'bg-[#00FF88] text-[#050807] font-semibold'
                    : 'text-[#82958B] hover:text-[#EAF7F0]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-[#82958B] mb-1">Data</label>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-xs text-[#EAF7F0]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#82958B] mb-1">Ativo</label>
            <select
              value={assetFilter}
              onChange={(e) => setAssetFilter(e.target.value)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-xs text-[#EAF7F0]"
            >
              <option value="ALL">Todos os ativos</option>
              {uniqueAssets.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#82958B] mb-1">Direção</label>
            <select
              value={directionFilter}
              onChange={(e) =>
                setDirectionFilter(e.target.value as 'ALL' | 'CALL' | 'PUT' | 'AGUARDAR')
              }
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-xs text-[#EAF7F0]"
            >
              <option value="ALL">Todas direções</option>
              <option value="CALL">CALL</option>
              <option value="PUT">PUT</option>
              <option value="AGUARDAR">AGUARDAR</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#82958B] mb-1">Padrão</label>
            <select
              value={patternFilter}
              onChange={(e) => setPatternFilter(e.target.value)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#101a16] border border-[rgba(85,125,105,0.22)] font-mono text-xs text-[#EAF7F0]"
            >
              <option value="ALL">Todos os padrões</option>
              {uniquePatterns.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Summary KPIs */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="Taxa de Acerto"
          value={winRate !== null ? `${winRate.toFixed(1)}%` : '—'}
          detail={wins + losses > 0 ? `${wins}V / ${losses}D` : 'Sem operações liquidadas'}
          tone={winRate === null ? 'neutral' : winRate >= 60 ? 'positive' : winRate >= 50 ? 'warning' : 'negative'}
        />
        <KpiCard
          label="Lucro / Prejuízo"
          value={`${netProfit >= 0 ? '+' : ''}${netProfit.toFixed(2)} ${currency}`}
          tone={netProfit > 0 ? 'positive' : netProfit < 0 ? 'negative' : 'neutral'}
          detail={`${settledTrades.length} operações liquidadas`}
        />
        <KpiCard
          label="Operações Filtradas"
          value={String(filteredTrades.length)}
          detail="Período selecionado"
        />
        <KpiCard
          label="Sinais Registados"
          value={String(filteredSignals.length)}
          detail="Leituras históricas"
        />
      </section>

      {activeSubView === 'stats' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                Desempenho por Dia
              </h3>
              {byDay.length === 0 ? (
                <EmptyState
                  title="Sem operações liquidadas por dia"
                  description="Os resultados agregados por data aparecerão assim que houver operações concluídas."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Data</th>
                        <th className="py-2 px-3 font-medium text-right">Ops</th>
                        <th className="py-2 px-3 font-medium text-right">V / D</th>
                        <th className="py-2 px-3 font-medium text-right">Acerto</th>
                        <th className="py-2 pl-3 font-medium text-right">Lucro/Prej.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[rgba(85,125,105,0.16)] font-mono tabular-nums">
                      {byDay.map((row) => {
                        const wr =
                          row.wins + row.losses > 0
                            ? `${((row.wins / (row.wins + row.losses)) * 100).toFixed(1)}%`
                            : '—';
                        return (
                          <tr key={row.day} className="hover:bg-[#101a16]/60">
                            <td className="py-2.5 pr-3 text-[#EAF7F0]">{row.day}</td>
                            <td className="py-2.5 px-3 text-right text-[#82958B]">{row.trades}</td>
                            <td className="py-2.5 px-3 text-right text-[#EAF7F0]">
                              {row.wins}V / {row.losses}D
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#EAF7F0]">{wr}</td>
                            <td
                              className={`py-2.5 pl-3 text-right font-semibold ${
                                row.profit > 0
                                  ? 'text-[#00FF88]'
                                  : row.profit < 0
                                  ? 'text-[#FF4655]'
                                  : 'text-[#82958B]'
                              }`}
                            >
                              {row.profit > 0 ? '+' : ''}
                              {row.profit.toFixed(2)} {currency}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                Resultados por Ativo
              </h3>
              {byAsset.length === 0 ? (
                <EmptyState
                  title="Sem resultados por ativo"
                  description="As métricas reais por par ou ativo financeiro serão exibidas após liquidação das operações."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Ativo</th>
                        <th className="py-2 px-3 font-medium text-right">Ops</th>
                        <th className="py-2 px-3 font-medium text-right">V / D</th>
                        <th className="py-2 px-3 font-medium text-right">Acerto</th>
                        <th className="py-2 pl-3 font-medium text-right">Lucro/Prej.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[rgba(85,125,105,0.16)] font-mono tabular-nums">
                      {byAsset.map((row) => {
                        const wr =
                          row.wins + row.losses > 0
                            ? `${((row.wins / (row.wins + row.losses)) * 100).toFixed(1)}%`
                            : '—';
                        return (
                          <tr key={row.asset} className="hover:bg-[#101a16]/60">
                            <td className="py-2.5 pr-3 font-semibold text-[#EAF7F0]">{row.asset}</td>
                            <td className="py-2.5 px-3 text-right text-[#82958B]">{row.total}</td>
                            <td className="py-2.5 px-3 text-right text-[#EAF7F0]">
                              {row.wins}V / {row.losses}D
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#EAF7F0]">{wr}</td>
                            <td
                              className={`py-2.5 pl-3 text-right font-semibold ${
                                row.profit > 0
                                  ? 'text-[#00FF88]'
                                  : row.profit < 0
                                  ? 'text-[#FF4655]'
                                  : 'text-[#82958B]'
                              }`}
                            >
                              {row.profit > 0 ? '+' : ''}
                              {row.profit.toFixed(2)} {currency}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                Resultados por Período Gráfico
              </h3>
              {byTimeframe.length === 0 ? (
                <EmptyState
                  title="Sem leituras por período gráfico"
                  description="As leituras e liquidações agrupadas por M1, M2 e M5 aparecerão aqui."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Período</th>
                        <th className="py-2 px-3 font-medium text-right">Sinais</th>
                        <th className="py-2 px-3 font-medium text-right">V / D</th>
                        <th className="py-2 pl-3 font-medium text-right">Acerto Real</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[rgba(85,125,105,0.16)] font-mono tabular-nums">
                      {byTimeframe.map((row) => {
                        const wr =
                          row.wins + row.losses > 0
                            ? `${((row.wins / (row.wins + row.losses)) * 100).toFixed(1)}%`
                            : '—';
                        return (
                          <tr key={row.tf} className="hover:bg-[#101a16]/60">
                            <td className="py-2.5 pr-3 font-semibold text-[#EAF7F0]">
                              M{Math.round(row.tf / 60)}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#82958B]">{row.signals}</td>
                            <td className="py-2.5 px-3 text-right text-[#EAF7F0]">
                              {row.wins}V / {row.losses}D
                            </td>
                            <td className="py-2.5 pl-3 text-right text-[#00FF88]">{wr}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
                Resultados por Padrão
              </h3>
              {filteredPatternStats.length === 0 ? (
                <EmptyState
                  title="Sem estatísticas por padrão"
                  description="Os padrões identificados em sinais liquidados serão agrupados aqui automaticamente."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Padrão</th>
                        <th className="py-2 px-3 font-medium">Ativo</th>
                        <th className="py-2 px-3 font-medium text-right">V / D</th>
                        <th className="py-2 pl-3 font-medium text-right">Acerto</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[rgba(85,125,105,0.16)] font-mono tabular-nums">
                      {filteredPatternStats.slice(0, 15).map((st, idx) => (
                        <tr key={`${st.asset}-${st.patternTag}-${idx}`} className="hover:bg-[#101a16]/60">
                          <td className="py-2.5 pr-3 text-[#00FF88]">{st.patternTag}</td>
                          <td className="py-2.5 px-3 text-[#EAF7F0]">
                            {st.asset} · M{Math.round(st.timeframeSeconds / 60)}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[#EAF7F0]">
                            {st.wins}V / {st.losses}D
                          </td>
                          <td className="py-2.5 pl-3 text-right text-[#EAF7F0]">
                            {st.winRatePercent !== null ? `${st.winRatePercent.toFixed(1)}%` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {activeSubView === 'signals' && (
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
          <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
            Histórico de Sinais ({filteredSignals.length})
          </h3>
          {filteredSignals.length === 0 ? (
            <EmptyState
              title="Sem sinais para os filtros aplicados"
              description="Altere os filtros de data, ativo, direção ou padrão para consultar mais registos."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Data / Hora</th>
                    <th className="py-2 px-3 font-medium">Ativo</th>
                    <th className="py-2 px-3 font-medium">Período</th>
                    <th className="py-2 px-3 font-medium">Direção</th>
                    <th className="py-2 px-3 font-medium">Padrões</th>
                    <th className="py-2 px-3 font-medium">Resultado</th>
                    <th className="py-2 pl-3 font-medium">Resumo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgba(85,125,105,0.16)]">
                  {filteredSignals.slice(0, 60).map((h) => (
                    <tr key={h.id} className="hover:bg-[#101a16]/60">
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#82958B] whitespace-nowrap">
                        {new Date(h.createdAt).toLocaleString('pt-PT')}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-[#EAF7F0] whitespace-nowrap">
                        {h.asset}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[#82958B] whitespace-nowrap">
                        M{Math.round(h.timeframeSeconds / 60)} · {h.durationMinutes}m
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <DecisionBadge decision={h.direction} size="sm" />
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[#82958B] max-w-[200px] truncate">
                        {(h.patternsIdentified || []).join(', ') || '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                        <span
                          className={
                            h.outcome === 'WIN'
                              ? 'text-[#00FF88]'
                              : h.outcome === 'LOSS'
                              ? 'text-[#FF4655]'
                              : h.outcome === 'REJECTED'
                              ? 'text-[#F5C451]'
                              : 'text-[#82958B]'
                          }
                        >
                          {h.outcome}
                        </span>
                      </td>
                      <td className="py-2.5 pl-3 text-[#82958B] max-w-xs truncate" title={h.explanationSummary}>
                        {h.explanationSummary}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeSubView === 'trades' && (
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-3">
          <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
            Histórico de Operações ({filteredTrades.length})
          </h3>
          {filteredTrades.length === 0 ? (
            <EmptyState
              title="Sem operações para os filtros selecionados"
              description="Altere os filtros para consultar o histórico completo de operações."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[rgba(85,125,105,0.22)] text-[#82958B]">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Data / Hora</th>
                    <th className="py-2 px-3 font-medium">Ativo</th>
                    <th className="py-2 px-3 font-medium">Direção</th>
                    <th className="py-2 px-3 font-medium text-right">Valor</th>
                    <th className="py-2 px-3 font-medium">Estado</th>
                    <th className="py-2 pl-3 font-medium text-right">Lucro/Prej.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgba(85,125,105,0.16)] font-mono tabular-nums">
                  {filteredTrades.map((t) => (
                    <tr key={t.id} className="hover:bg-[#101a16]/60">
                      <td className="py-2.5 pr-3 text-[#82958B] whitespace-nowrap">
                        {new Date(t.openedAt).toLocaleString('pt-PT')}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-[#EAF7F0] whitespace-nowrap">
                        {t.asset} ({t.accountMode})
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={t.direction === 'CALL' ? 'text-[#00FF88]' : 'text-[#FF4655]'}>
                          {t.direction}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#EAF7F0] whitespace-nowrap">
                        {t.amount.toFixed(2)} {currency}
                      </td>
                      <td
                        className="py-2.5 px-3 text-[#82958B]"
                        title={
                          t.rawBrokerResponse
                            ? `${t.rejectionReason || ''}\nResposta original: ${t.rawBrokerResponse}`
                            : t.rejectionReason || undefined
                        }
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 whitespace-nowrap">
                            <span
                              className={
                                t.status === 'WIN'
                                  ? 'text-[#00FF88] font-semibold'
                                  : t.status === 'LOSS'
                                  ? 'text-[#FF4655] font-semibold'
                                  : t.status === 'REJECTED'
                                  ? 'text-[#F5C451] font-semibold'
                                  : 'text-[#82958B]'
                              }
                            >
                              {t.status}
                            </span>
                            {t.rejectionCategory && (
                              <span
                                className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${getRejectionCategoryTone(
                                  t.rejectionCategory,
                                )}`}
                              >
                                {getRejectionCategoryLabel(t.rejectionCategory)}
                              </span>
                            )}
                          </div>
                          {t.rejectionReason && (
                            <span className="block text-[10px] text-[#82958B] max-w-[240px] truncate">
                              {t.rejectionReason}
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className={`py-2.5 pl-3 text-right font-semibold whitespace-nowrap ${
                          t.profit > 0
                            ? 'text-[#00FF88]'
                            : t.profit < 0
                            ? 'text-[#FF4655]'
                            : 'text-[#82958B]'
                        }`}
                      >
                        {t.profit > 0 ? '+' : ''}
                        {t.profit.toFixed(2)} {currency}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeSubView === 'events' && (
        <section className="terminal-panel rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-display text-sm font-semibold text-[#EAF7F0]">
              Registo de Eventos do Terminal
            </h3>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#101a16] border border-[rgba(85,125,105,0.22)] rounded-lg">
              {(
                [
                  ['ALL', 'Todos'],
                  ['trade', 'Operações'],
                  ['analysis', 'Análise'],
                  ['risk', 'Risco'],
                  ['broker', 'Corretora'],
                  ['auth', 'Sessão'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setEventCategory(key)}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    eventCategory === key
                      ? 'bg-[#00FF88] text-[#050807] font-semibold'
                      : 'text-[#82958B] hover:text-[#EAF7F0]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-[rgba(85,125,105,0.16)] max-h-[480px] overflow-y-auto">
            {filteredEvents.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#82958B]">Nenhum evento registado.</p>
            ) : (
              filteredEvents.map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-start justify-between gap-4 text-xs">
                  <div className="flex items-start gap-3">
                    <span
                      className={`font-mono text-[11px] uppercase w-16 shrink-0 ${
                        ev.level === 'error'
                          ? 'text-[#FF4655]'
                          : ev.level === 'warn'
                          ? 'text-[#F5C451]'
                          : ev.level === 'success'
                          ? 'text-[#00FF88]'
                          : 'text-[#82958B]'
                      }`}
                    >
                      {ev.category}
                    </span>
                    <span className="text-[#EAF7F0]">{ev.message}</span>
                  </div>
                  <span className="font-mono text-[11px] text-[#82958B] shrink-0 tabular-nums">
                    {new Date(ev.createdAt).toLocaleTimeString('pt-PT')}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}
