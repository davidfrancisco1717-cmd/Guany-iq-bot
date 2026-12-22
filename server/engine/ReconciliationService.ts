import crypto from 'node:crypto';
import type {
  BrokerOptionPositionRecord,
  BrokerClient,
  OrderSettlement,
} from '../broker/BrokerClient.ts';
import { classifyRejectionReason } from '../broker/rejectionClassifier.ts';
import {
  findTradeByBrokerId,
  insertTrade,
  listActiveTrades,
  listTrades,
  updateAnalysisOutcomeByTradeId,
  updateMhiOutcomeByTradeId,
  updateOperationalMemoryByTradeId,
  updateTradeExecution,
  updateTradeResult,
} from '../db/database.ts';
import type {
  AccountMode,
  AssetMarketInfo,
  BalanceSyncInfo,
  BrokerBalance,
  BrokerCapabilities,
  CandleSyncHealth,
  SyncAlert,
  SyncErrorEntry,
  SyncHealthState,
  SyncSource,
  SyncStatus,
  TradeRecord,
} from '../../shared/types.ts';

export interface ReconciliationCallbacks {
  userKey: string;
  client: BrokerClient;
  getConnectedAtMs: () => number;
  onOrderSettled: (settlement: OrderSettlement, fromReconciliation?: boolean) => Promise<void> | void;
  onOptionPositionUpdated: (pos: BrokerOptionPositionRecord) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error' | 'success', category: 'broker' | 'trade' | 'risk', message: string) => void;
  onEmitState: () => void;
}

export interface BrokerOrderLookupResult {
  found: boolean;
  reconciled: boolean;
  trade: TradeRecord | null;
  brokerRecord: BrokerOptionPositionRecord | null;
  message: string;
}

export class ReconciliationService {
  private readonly cb: ReconciliationCallbacks;
  private readonly sessionId: string = crypto.randomUUID();
  private seq = 0;
  private lastEventId: string = crypto.randomUUID();
  private lastSource: SyncSource = 'LOCAL_CACHE';
  private updatedAt: number = Date.now();
  private statusState: SyncStatus['state'] = 'DISCONNECTED';
  private healthState: SyncHealthState = 'DISCONNECTED';
  private lastSyncedAt: number | null = null;
  private lastBalanceCheckedAt: number | null = null;
  private lastBalanceConfirmedAt: number | null = null;
  private divergencesDetectedCount = 0;
  private divergencesFixedCount = 0;
  private pendingResultCount = 0;
  private openPositionsOnBroker = 0;
  private activeAlerts: SyncAlert[] = [];
  private syncErrors: SyncErrorEntry[] = [];
  private candleHealthMap: Record<string, CandleSyncHealth> = {};
  private listedAssetsCount = 0;
  private openAssetsCount = 0;
  private purchasableAssetsCount = 0;
  private inFlight: Promise<SyncStatus> | null = null;
  private isDeepSyncInFlight = false;
  private initialSyncDone = false;
  private reconnectSyncPending = false;
  private lastFullHistoryCheckAt = 0;
  private activeAlertSignatures = new Set<string>();
  private lastConfirmedAnchor: { mode: AccountMode; amount: number; checkedAt: number } | null = null;
  private lastBalanceSyncInfo: BalanceSyncInfo;

  constructor(cb: ReconciliationCallbacks) {
    this.cb = cb;
    const mode = cb.client.getAccountMode();
    const bal = cb.client.getActiveBalance()?.amount ?? null;
    this.lastBalanceSyncInfo = {
      state: bal !== null ? 'SYNCHRONIZED' : 'BALANCE_SYNCING',
      accountMode: mode,
      confirmedBalance: bal,
      expectedBalance: bal,
      pendingDebits: 0,
      pendingCredits: 0,
      discrepancy: 0,
      lastConfirmedAt: bal !== null ? Date.now() : null,
      reason: bal !== null ? null : 'A aguardar leitura inicial do saldo pela corretora.',
    };
  }

  private bumpEvent(source: SyncSource): void {
    this.seq += 1;
    this.lastEventId = crypto.randomUUID();
    this.lastSource = source;
    this.updatedAt = Date.now();
  }

  private defaultBrokerSource(): SyncSource {
    if (this.cb.client.brokerId === 'DERIV') return 'DERIV_WS';
    if (this.cb.client.brokerId === 'QUOTEX') return 'QUOTEX_WS';
    return 'IQ_OPTION_WS';
  }

  setConnecting(): void {
    this.initialSyncDone = false;
    this.healthState = 'CONNECTED';
    this.statusState = 'SYNCING';
    this.bumpEvent(this.defaultBrokerSource());
  }

  setReconnecting(reason?: string): void {
    this.reconnectSyncPending = true;
    this.healthState = 'RECONNECTING';
    this.statusState = 'DISCONNECTED';
    this.bumpEvent(this.defaultBrokerSource());
    if (reason) {
      this.pushAlert({
        severity: 'warn',
        code: 'CONNECTION_INTERRUPTED',
        message: reason,
        resolved: false,
      });
      this.recordError('WebSocket', 'RECONNECTING', reason);
    }
  }

  setReconnectSyncPending(pending: boolean): void {
    this.reconnectSyncPending = pending;
    this.recomputeStatusState();
  }

  isReconnectSyncPending(): boolean {
    return this.reconnectSyncPending;
  }

  setSyncing(source: SyncSource = 'RECONCILIATION'): void {
    this.healthState = 'SYNCING';
    this.statusState = 'SYNCING';
    this.bumpEvent(source);
  }

  setDisconnected(reason?: string): void {
    const conn = this.cb.client.getConnectionStatus();
    if (conn === 'RECONNECTING') {
      this.setReconnecting(reason);
      return;
    }
    this.healthState = conn === 'ERROR' ? 'ERROR' : 'DISCONNECTED';
    this.statusState = 'DISCONNECTED';
    this.bumpEvent(this.defaultBrokerSource());
    if (reason) {
      this.pushAlert({
        severity: conn === 'ERROR' ? 'error' : 'warn',
        code: 'CONNECTION_INTERRUPTED',
        message: reason,
        resolved: false,
      });
      if (conn === 'ERROR') {
        this.recordError('Conexão', 'BROKER_DISCONNECTED', reason);
      }
    }
  }

  recordError(module: string, code: string, message: string): void {
    const existing = this.syncErrors.find(
      (e) => !e.resolved && e.module === module && e.code === code && e.message === message,
    );
    if (existing) {
      existing.timestamp = Date.now();
    } else {
      this.syncErrors.unshift({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        module,
        code,
        message,
        resolved: false,
      });
      if (this.syncErrors.length > 25) {
        this.syncErrors = this.syncErrors.slice(0, 25);
      }
    }
    this.bumpEvent('ENGINE_RUNTIME');
    this.recomputeStatusState();
  }

  resolveErrorsByModule(module: string, code?: string): void {
    let changed = false;
    for (const err of this.syncErrors) {
      if (!err.resolved && err.module === module && (!code || err.code === code)) {
        err.resolved = true;
        changed = true;
      }
    }
    if (changed) {
      this.bumpEvent('RECONCILIATION');
      this.recomputeStatusState();
    }
  }

  updateAssetCounts(assets: AssetMarketInfo[]): void {
    const listed = assets.length;
    const open = assets.filter((a) => a.isOpen).length;
    const purchasable = assets.filter((a) => a.purchasableNow ?? a.isOpen).length;
    if (
      listed !== this.listedAssetsCount ||
      open !== this.openAssetsCount ||
      purchasable !== this.purchasableAssetsCount
    ) {
      this.listedAssetsCount = listed;
      this.openAssetsCount = open;
      this.purchasableAssetsCount = purchasable;
      this.bumpEvent(this.defaultBrokerSource());
      this.recomputeStatusState();
    }
  }

  recordCandleHealth(health: CandleSyncHealth): void {
    const prev = this.candleHealthMap[health.asset];
    this.candleHealthMap[health.asset] = health;
    if (!prev || prev.status !== health.status || prev.gapCount !== health.gapCount) {
      this.bumpEvent(this.defaultBrokerSource());
    }
    if (health.status === 'GAPS' || health.status === 'STALE') {
      this.pushAlert({
        severity: 'warn',
        code: 'CANDLE_GAP_DETECTED',
        asset: health.asset,
        message: health.message || `Velas de ${health.asset} com falhas de sincronização.`,
        resolved: false,
      });
      this.recordError(
        'Velas/Análise',
        health.status === 'GAPS' ? 'CANDLE_GAP' : 'CANDLE_STALE',
        health.message || `${health.asset}: ${health.status}`,
      );
    } else if (health.status === 'OK') {
      for (const alert of this.activeAlerts) {
        if (!alert.resolved && alert.code === 'CANDLE_GAP_DETECTED' && alert.asset === health.asset) {
          alert.resolved = true;
        }
      }
      this.resolveErrorsByModule('Velas/Análise');
    }
  }

  evaluateBalanceSync(activeBalance: BrokerBalance | null, mode: AccountMode): BalanceSyncInfo {
    const now = Date.now();
    const trades = listTrades(this.cb.userKey, 120).filter((t) => t.accountMode === mode);
    const confirmedAmount =
      activeBalance && Number.isFinite(activeBalance.amount)
        ? Number(activeBalance.amount.toFixed(2))
        : null;

    if (confirmedAmount !== null) {
      this.lastBalanceConfirmedAt = now;
    }

    // Pending debits: trades in pre-send/in-flight OR OPEN trades created within last 10s where debit hasn't shown in balanceAfter yet
    const pendingDebits = Number(
      trades
        .filter(
          (t) =>
            t.status === 'PENDING' ||
            t.status === 'UNKNOWN' ||
            (t.status === 'OPEN' && t.balanceAfter === null && now - t.openedAt < 12_000),
        )
        .reduce((acc, t) => acc + t.amount, 0)
        .toFixed(2),
    );

    // Pending credits: expired operations awaiting official outcome or settled < 6s ago before balance refresh confirmed
    const pendingCredits = Number(
      trades
        .filter((t) => t.executionState === 'RESULTADO_PENDENTE')
        .reduce((acc, t) => acc + t.amount, 0)
        .toFixed(2),
    );

    let expectedBalance = confirmedAmount;
    let discrepancy = 0;
    let state: BalanceSyncInfo['state'] = 'SYNCHRONIZED';
    let reason: string | null = null;

    if (confirmedAmount === null) {
      state = 'BALANCE_SYNCING';
      reason = 'Saldo ainda não confirmado pela corretora.';
    } else {
      const refreshedJustNow =
        this.lastBalanceCheckedAt !== null && now - this.lastBalanceCheckedAt < 3_000;

      if (this.lastConfirmedAnchor && this.lastConfirmedAnchor.mode === mode && !refreshedJustNow) {
        // Check only very recent (< 4s) settled trades where balance has literally not changed from prior anchor yet
        const latestSettled = trades.find(
          (t) =>
            (t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') &&
            t.closedAt !== null &&
            now - t.closedAt < 4_000,
        );
        if (
          latestSettled &&
          latestSettled.closedAt !== null &&
          Math.abs(confirmedAmount - this.lastConfirmedAnchor.amount) < 0.01
        ) {
          const expectedCredit =
            latestSettled.payoutAmount ??
            (latestSettled.status === 'WIN'
              ? latestSettled.amount + latestSettled.profit
              : latestSettled.status === 'EQUAL'
                ? latestSettled.amount
                : 0);
          if (expectedCredit > 0) {
            expectedBalance = Number((confirmedAmount + expectedCredit).toFixed(2));
            discrepancy = Number((expectedBalance - confirmedAmount).toFixed(2));
          }
        }
      }

      if (pendingDebits > 0 || pendingCredits > 0) {
        state = 'BALANCE_SYNCING';
        expectedBalance = Number(Math.max(0, confirmedAmount - pendingDebits + pendingCredits).toFixed(2));
        discrepancy = Number((expectedBalance - confirmedAmount).toFixed(2));
        reason =
          pendingDebits > 0
            ? `Débito pendente de ${pendingDebits.toFixed(2)} a aguardar confirmação da corretora.`
            : `Resultado de operação pendente de crédito na corretora.`;
      } else if (Math.abs(discrepancy) > 0.1) {
        state = 'BALANCE_SYNCING';
        reason = `A aguardar atualização final de crédito pela corretora (+${discrepancy.toFixed(2)}).`;
      } else {
        this.lastConfirmedAnchor = { mode, amount: confirmedAmount, checkedAt: now };
      }
    }

    this.lastBalanceSyncInfo = {
      state,
      accountMode: mode,
      confirmedBalance: confirmedAmount,
      expectedBalance,
      pendingDebits,
      pendingCredits,
      discrepancy,
      lastConfirmedAt: this.lastBalanceConfirmedAt,
      reason,
    };

    if (state === 'SYNCHRONIZED') {
      for (const alert of this.activeAlerts) {
        if (!alert.resolved && alert.code === 'BALANCE_MISMATCH') {
          alert.resolved = true;
        }
      }
    }

    this.recomputeStatusState();
    return this.lastBalanceSyncInfo;
  }

  dismissAlert(alertId: string): void {
    this.activeAlerts = this.activeAlerts.filter((a) => a.id !== alertId);
    this.bumpEvent('ENGINE_RUNTIME');
    this.recomputeStatusState();
    this.cb.onEmitState();
  }

  clearConnectionAlerts(): void {
    this.activeAlerts = this.activeAlerts.filter((a) => a.code !== 'CONNECTION_INTERRUPTED');
    this.resolveErrorsByModule('WebSocket');
    this.resolveErrorsByModule('Conexão');
    this.recomputeStatusState();
  }

  canAuthorizeEntry(asset?: string | null, timeframeSeconds?: number | null): {
    ok: boolean;
    reason: string | null;
    assetsReady: boolean;
    candlesReady: boolean;
    reconnectSyncPending: boolean;
  } {
    const conn = this.cb.client.getConnectionStatus();
    const assetsReady = this.listedAssetsCount > 0;
    const candleValues = Object.values(this.candleHealthMap);
    const targetedCandleHealth = asset ? this.candleHealthMap[asset] : undefined;
    const candlesReady = targetedCandleHealth
      ? targetedCandleHealth.status === 'OK' &&
        (timeframeSeconds == null || targetedCandleHealth.timeframeSeconds === timeframeSeconds)
      : candleValues.length === 0 || candleValues.some((c) => c.status === 'OK');

    if (conn !== 'CONNECTED') {
      return {
        ok: false,
        reason: `Corretora não ligada (${conn}). Novas entradas bloqueadas.`,
        assetsReady,
        candlesReady,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    if (this.reconnectSyncPending) {
      return {
        ok: false,
        reason: 'Reconexão em curso — a concluir reconciliação de saldo, posições e velas antes de operar.',
        assetsReady,
        candlesReady,
        reconnectSyncPending: true,
      };
    }

    if (!this.initialSyncDone || this.lastSyncedAt === null) {
      return {
        ok: false,
        reason: 'Sincronização inicial com a corretora ainda não concluída.',
        assetsReady,
        candlesReady,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    if (!assetsReady) {
      return {
        ok: false,
        reason: 'Lista de ativos da corretora ainda não carregada.',
        assetsReady: false,
        candlesReady,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    if (
      this.lastBalanceSyncInfo.state !== 'SYNCHRONIZED' ||
      this.lastBalanceSyncInfo.confirmedBalance === null
    ) {
      return {
        ok: false,
        reason: this.lastBalanceSyncInfo.reason || 'Saldo da conta ainda em sincronização.',
        assetsReady,
        candlesReady,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    const mode = this.cb.client.getAccountMode();
    const recentTrades = listTrades(this.cb.userKey, 40).filter((t) => t.accountMode === mode);
    const unconfirmedTrade = recentTrades.find(
      (t) =>
        t.status === 'PENDING' ||
        t.status === 'UNKNOWN' ||
        t.executionState === 'RESULTADO_PENDENTE',
    );
    if (unconfirmedTrade) {
      return {
        ok: false,
        reason: `Operação #${unconfirmedTrade.brokerOrderId || unconfirmedTrade.id.slice(0, 8)} (${unconfirmedTrade.asset}) aguarda confirmação/resultado oficial.`,
        assetsReady,
        candlesReady,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    const blockingAlert = this.activeAlerts.find(
      (a) =>
        !a.resolved &&
        (a.code === 'DIVERGENCE_DETECTED' ||
          a.code === 'BALANCE_MISMATCH' ||
          a.code === 'SYNC_ERROR'),
    );
    if (blockingAlert) {
      return {
        ok: false,
        reason: blockingAlert.message,
        assetsReady,
        candlesReady,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    if (targetedCandleHealth && targetedCandleHealth.status !== 'OK') {
      return {
        ok: false,
        reason:
          targetedCandleHealth.message ||
          `Série de velas de ${targetedCandleHealth.asset} indisponível (${targetedCandleHealth.status}).`,
        assetsReady,
        candlesReady: false,
        reconnectSyncPending: this.reconnectSyncPending,
      };
    }

    return {
      ok: true,
      reason: null,
      assetsReady,
      candlesReady,
      reconnectSyncPending: this.reconnectSyncPending,
    };
  }

  private getBrokerCapabilities(): BrokerCapabilities {
    if (typeof this.cb.client.getCapabilities === 'function') {
      return this.cb.client.getCapabilities();
    }
    const isLimited = this.cb.client.brokerId === 'QUOTEX' || this.cb.client.brokerId === 'POCKET_OPTION';
    return {
      supportsOpenPositionQuery: !isLimited,
      supportsClosedHistoryQuery: !isLimited,
      supportsOrderLookup: !isLimited,
      supportsForexCfd: !isLimited,
      syncNote: isLimited
        ? `A corretora ${this.cb.client.brokerLabel} não disponibiliza API para consultar posições abertas ou histórico fechado.`
        : 'Sincronização bidirecional completa disponível.',
    };
  }

  getStatus(): SyncStatus {
    const conn = this.cb.client.getConnectionStatus();
    const effectiveState: SyncStatus['state'] =
      conn !== 'CONNECTED' ? 'DISCONNECTED' : this.statusState;
    const effectiveHealth: SyncHealthState =
      conn === 'RECONNECTING'
        ? 'RECONNECTING'
        : conn === 'DISCONNECTED'
          ? 'DISCONNECTED'
          : conn === 'ERROR'
            ? 'ERROR'
            : conn === 'CONNECTING'
              ? 'CONNECTED'
              : this.healthState;
    const gate = this.canAuthorizeEntry(null, null);

    return {
      state: effectiveState,
      healthState: effectiveHealth,
      sessionId: this.sessionId,
      eventId: this.lastEventId,
      seq: this.seq,
      source: this.lastSource,
      updatedAt: this.updatedAt,
      lastSyncedAt: this.lastSyncedAt,
      lastBalanceCheckedAt: this.lastBalanceCheckedAt,
      lastReconciledAt: this.lastSyncedAt,
      lastBrokerResponseAt: this.lastBalanceCheckedAt ?? this.lastSyncedAt,
      divergencesDetectedCount: this.divergencesDetectedCount,
      divergencesFixedCount: this.divergencesFixedCount,
      pendingResultCount: this.pendingResultCount,
      openPositionsOnBroker: this.openPositionsOnBroker,
      activeAlerts: this.activeAlerts.slice(0, 12),
      balanceSync: this.lastBalanceSyncInfo,
      errors: this.syncErrors.slice(0, 12),
      candleHealth: { ...this.candleHealthMap },
      listedAssetsCount: this.listedAssetsCount,
      openAssetsCount: this.openAssetsCount,
      purchasableAssetsCount: this.purchasableAssetsCount,
      brokerCapabilities: this.getBrokerCapabilities(),
      assetsReady: gate.assetsReady,
      candlesReady: gate.candlesReady,
      reconnectSyncPending: gate.reconnectSyncPending,
      entrySyncReady: gate.ok,
      entryBlockReason: gate.reason,
    };
  }

  private pushAlert(params: {
    severity: SyncAlert['severity'];
    code: SyncAlert['code'];
    tradeId?: string | null;
    brokerOrderId?: string | null;
    asset?: string | null;
    message: string;
    resolved?: boolean;
  }): void {
    const sig = `${params.code}:${params.brokerOrderId || params.tradeId || 'global'}:${params.message}`;
    if (this.activeAlertSignatures.has(sig)) {
      const existing = this.activeAlerts.find(
        (a) =>
          a.code === params.code &&
          (a.brokerOrderId ?? null) === (params.brokerOrderId ?? null) &&
          (a.tradeId ?? null) === (params.tradeId ?? null),
      );
      if (existing) {
        existing.resolved = Boolean(params.resolved);
        existing.message = params.message;
        return;
      }
    }
    this.activeAlertSignatures.add(sig);
    this.activeAlerts.unshift({
      id: crypto.randomUUID(),
      severity: params.severity,
      code: params.code,
      tradeId: params.tradeId ?? null,
      brokerOrderId: params.brokerOrderId ?? null,
      asset: params.asset ?? null,
      message: params.message,
      createdAt: Date.now(),
      resolved: Boolean(params.resolved),
    });
    if (this.activeAlerts.length > 25) {
      this.activeAlerts = this.activeAlerts.slice(0, 25);
    }
  }

  private recomputeStatusState(): void {
    const conn = this.cb.client.getConnectionStatus();
    if (conn === 'RECONNECTING') {
      this.statusState = 'DISCONNECTED';
      this.healthState = 'RECONNECTING';
      return;
    }
    if (conn === 'DISCONNECTED') {
      this.statusState = 'DISCONNECTED';
      this.healthState = 'DISCONNECTED';
      return;
    }
    if (conn === 'ERROR') {
      this.statusState = 'DIVERGENCE_ALERT';
      this.healthState = 'ERROR';
      return;
    }
    if (conn === 'CONNECTING') {
      this.statusState = 'SYNCING';
      this.healthState = 'CONNECTED';
      return;
    }

    const hasUnresolvedDivergence = this.activeAlerts.some(
      (a) =>
        !a.resolved &&
        (a.code === 'DIVERGENCE_DETECTED' ||
          a.code === 'BALANCE_MISMATCH' ||
          a.code === 'SYNC_ERROR'),
    );
    const hasUnresolvedCriticalError = this.syncErrors.some(
      (e) => !e.resolved && (e.code === 'RECONNECT_SYNC_FAILED' || e.code === 'BROKER_DISCONNECTED'),
    );

    if (hasUnresolvedDivergence || hasUnresolvedCriticalError) {
      this.statusState = 'DIVERGENCE_ALERT';
      this.healthState = 'ERROR';
      return;
    }

    if (
      !this.initialSyncDone ||
      this.reconnectSyncPending ||
      this.isDeepSyncInFlight ||
      this.lastBalanceSyncInfo.state !== 'SYNCHRONIZED'
    ) {
      this.statusState = 'SYNCING';
      this.healthState = 'SYNCING';
      return;
    }

    this.statusState = 'SYNCHRONIZED';
    this.healthState = 'SYNCHRONIZED';
  }

  private findMatchingBrokerPosition(
    trade: TradeRecord,
    positions: BrokerOptionPositionRecord[],
  ): BrokerOptionPositionRecord | undefined {
    const tradeIds = new Set(
      [trade.brokerOrderId, trade.brokerPositionId]
        .map((id) => (id ? String(id).trim().replace(/^#/, '') : ''))
        .filter(Boolean),
    );

    if (tradeIds.size > 0) {
      const exact = positions.find((p) => {
        const posIds = [p.positionId, p.orderId, ...p.linkedIds]
          .filter(Boolean)
          .map((id) => String(id).trim().replace(/^#/, ''));
        return posIds.some((id) => tradeIds.has(id));
      });
      if (exact) return exact;
    }

    if (trade.status === 'PENDING' || trade.status === 'UNKNOWN') {
      return positions.find((p) => {
        if (p.asset && p.asset !== trade.asset) return false;
        if (p.direction && p.direction !== trade.direction) return false;
        if (p.amount !== undefined && p.amount !== null && Math.abs(p.amount - trade.amount) > 0.05) {
          return false;
        }
        if (p.openedAtMs && Math.abs(p.openedAtMs - trade.openedAt) > 90_000) {
          return false;
        }
        return Boolean(p.asset);
      });
    }

    return undefined;
  }

  private findLocalTradeForBrokerRecord(
    trades: TradeRecord[],
    pos: BrokerOptionPositionRecord,
  ): TradeRecord | undefined {
    const candidateIds = new Set(
      [pos.positionId, pos.orderId, ...pos.linkedIds]
        .filter(Boolean)
        .map((id) => String(id).trim().replace(/^#/, '')),
    );
    if (candidateIds.size > 0) {
      const byId = trades.find(
        (t) =>
          (t.brokerOrderId && candidateIds.has(t.brokerOrderId.replace(/^#/, ''))) ||
          (t.brokerPositionId && candidateIds.has(t.brokerPositionId.replace(/^#/, ''))),
      );
      if (byId) return byId;

      for (const id of candidateIds) {
        const dbMatch = findTradeByBrokerId(this.cb.userKey, id);
        if (dbMatch) return dbMatch;
      }
    }

    return trades.find((t) => {
      if (t.status !== 'PENDING' && t.status !== 'UNKNOWN') return false;
      if (t.brokerOrderId || t.brokerPositionId) return false;
      if (!pos.asset || t.asset !== pos.asset) return false;
      if (pos.direction && t.direction !== pos.direction) return false;
      if (pos.amount !== undefined && pos.amount !== null && Math.abs(t.amount - pos.amount) > 0.05) {
        return false;
      }
      if (pos.openedAtMs && Math.abs(t.openedAt - pos.openedAtMs) > 90_000) {
        return false;
      }
      return true;
    });
  }

  async reconcile(options?: {
    forceBalanceRefresh?: boolean;
    forceFullCheck?: boolean;
    background?: boolean;
  }): Promise<SyncStatus> {
    if (this.cb.client.getConnectionStatus() !== 'CONNECTED') {
      this.setDisconnected();
      return this.getStatus();
    }

    if (this.inFlight) {
      if (options?.forceFullCheck && !options?.background) {
        await this.inFlight.catch(() => {});
        if (this.cb.client.getConnectionStatus() !== 'CONNECTED') {
          this.setDisconnected();
          return this.getStatus();
        }
        if (this.inFlight) {
          return this.inFlight;
        }
      } else {
        return this.inFlight;
      }
    }

    const run = async (): Promise<SyncStatus> => {
      const prevState = this.statusState;
      const prevHealth = this.healthState;
      const cachedAssets = this.cb.client.getCachedAssets();
      if (cachedAssets.length > 0 && this.listedAssetsCount === 0) {
        this.updateAssetCounts(cachedAssets);
      }
      const isDeep =
        !this.initialSyncDone ||
        this.reconnectSyncPending ||
        (Boolean(options?.forceFullCheck) && !options?.background);
      this.isDeepSyncInFlight = isDeep;
      if (isDeep) {
        this.statusState = 'SYNCING';
        this.healthState = 'SYNCING';
        this.bumpEvent('RECONCILIATION');
      }

      const mode = this.cb.client.getAccountMode();
      const localNow = Date.now();
      const brokerNowMs = this.cb.client.getServerTimestampMs
        ? this.cb.client.getServerTimestampMs()
        : this.cb.client.getServerTimestampSec() * 1000;

      const recentTrades = listTrades(this.cb.userKey, 120).filter((t) => t.accountMode === mode);
      const activeTrades = listActiveTrades(this.cb.userKey, mode);
      const tradeById = new Map<string, TradeRecord>();
      for (const t of [...activeTrades, ...recentTrades]) {
        tradeById.set(t.id, t);
      }
      const allTrades = Array.from(tradeById.values());
      const unconfirmed = allTrades.filter((t) => t.status === 'PENDING' || t.status === 'UNKNOWN');
      const openTrades = allTrades.filter((t) => t.status === 'OPEN');
      const expiredOpen = openTrades.filter((t) => {
        const expAt = t.expectedExpiresAt ?? t.openedAt + t.durationMinutes * 60_000;
        return brokerNowMs >= expAt + 1_500;
      });
      const settledNeedingVerify = allTrades.filter(
        (t) =>
          (t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL') &&
          (t.payoutAmount === null || t.payoutAmount === undefined) &&
          Boolean(t.brokerOrderId),
      );

      const shouldRefreshBalances =
        Boolean(options?.forceBalanceRefresh) ||
        Boolean(options?.forceFullCheck) ||
        unconfirmed.length > 0 ||
        expiredOpen.length > 0 ||
        this.lastBalanceSyncInfo.state !== 'SYNCHRONIZED' ||
        !this.lastBalanceCheckedAt ||
        localNow - this.lastBalanceCheckedAt >= 10_000;

      if (shouldRefreshBalances) {
        await this.cb.client.refreshBalances().catch(() => []);
        this.lastBalanceCheckedAt = Date.now();
      }

      const [openPositions, closedPositions] = await Promise.all([
        this.cb.client.queryOpenOptionPositions().catch(() => [] as BrokerOptionPositionRecord[]),
        this.cb.client
          .queryClosedOptionPositions(options?.forceFullCheck ? 60 : 40)
          .catch(() => [] as BrokerOptionPositionRecord[]),
      ]);

      this.openPositionsOnBroker = openPositions.length;
      const activeBalObj = this.cb.client.getActiveBalance();
      const currentBalance = activeBalObj?.amount ?? null;
      let mutated = false;

      // 1. Discover any active OPEN position on broker that isn't stored locally yet (deduplicated strictly by ID)
      for (const brokerOpen of openPositions) {
        const existingLocal = this.findLocalTradeForBrokerRecord(allTrades, brokerOpen);
        if (!existingLocal && brokerOpen.asset && brokerOpen.direction && brokerOpen.amount) {
          const primaryId = brokerOpen.orderId || brokerOpen.positionId;
          if (!primaryId || findTradeByBrokerId(this.cb.userKey, primaryId)) continue;
          const openedAtMs = brokerOpen.openedAtMs ?? localNow;
          const durationMinutes =
            brokerOpen.durationMinutes ??
            (brokerOpen.expirationAtMs && brokerOpen.expirationAtMs > openedAtMs
              ? Math.max(1, Math.round((brokerOpen.expirationAtMs - openedAtMs) / 60_000))
              : 1);
          const imported: TradeRecord = {
            id: crypto.randomUUID(),
            broker: this.cb.client.brokerId,
            brokerOrderId: brokerOpen.orderId || brokerOpen.positionId,
            brokerPositionId: brokerOpen.positionId || null,
            clientOrderKey: null,
            modality: brokerOpen.modality,
            executionState: 'OPERACAO_EM_ANDAMENTO',
            asset: brokerOpen.asset,
            direction: brokerOpen.direction,
            amount: brokerOpen.amount,
            durationMinutes,
            accountMode: mode,
            entryPrice: brokerOpen.openPrice ?? 0,
            closePrice: null,
            status: 'OPEN',
            profit: 0,
            payoutAmount: null,
            payoutPercent: null,
            confidenceScore: 0,
            confirmedIndicators: [`Sincronizado da ${this.cb.client.brokerLabel}`],
            rejectionReason: null,
            rejectionCategory: null,
            rawBrokerResponse: brokerOpen.rawBrokerResponse ?? null,
            balanceBefore: currentBalance !== null ? Number((currentBalance + brokerOpen.amount).toFixed(2)) : null,
            balanceAfter: currentBalance,
            expectedExpiresAt: brokerOpen.expirationAtMs ?? openedAtMs + durationMinutes * 60_000,
            reconciliationNote: `Posição ativa #${primaryId} sincronizada automaticamente a partir da ${this.cb.client.brokerLabel}.`,
            reconciliationStatus: 'CONFIRMED',
            syncHistory: [
              {
                timestamp: localNow,
                source: 'RECONCILIATION',
                fromStatus: null,
                toStatus: 'OPEN',
                executionState: 'OPERACAO_EM_ANDAMENTO',
                brokerOrderId: brokerOpen.orderId || brokerOpen.positionId,
                brokerPositionId: brokerOpen.positionId || null,
                note: `Posição aberta descoberta e sincronizada a partir da ${this.cb.client.brokerLabel}.`,
              },
            ],
            openedAt: openedAtMs,
            closedAt: null,
          };
          insertTrade(this.cb.userKey, imported);
          allTrades.unshift(imported);
          mutated = true;
          this.divergencesDetectedCount += 1;
          this.divergencesFixedCount += 1;
          this.pushAlert({
            severity: 'info',
            code: 'DIVERGENCE_CORRECTED',
            tradeId: imported.id,
            brokerOrderId: primaryId,
            asset: imported.asset,
            message: `Posição aberta #${primaryId} (${imported.asset} ${imported.direction} ${imported.amount.toFixed(2)}) detetada na corretora e sincronizada.`,
            resolved: true,
          });
          this.cb.onLogEvent(
            'info',
            'broker',
            `[Reconciliação] Posição ativa #${primaryId} (${imported.asset}) sincronizada a partir da corretora.`,
          );
        }
      }

      // 1B. Bidirectional sync: discover any CLOSED position on broker missing from local SQLite (deduplicated strictly by all IDs)
      for (const brokerClosed of closedPositions) {
        if (
          brokerClosed.resultPending ||
          (brokerClosed.status !== 'WIN' &&
            brokerClosed.status !== 'LOSS' &&
            brokerClosed.status !== 'EQUAL') ||
          typeof brokerClosed.profit !== 'number' ||
          !Number.isFinite(brokerClosed.profit)
        ) {
          continue;
        }
        const existingLocal = this.findLocalTradeForBrokerRecord(allTrades, brokerClosed);
        const candidateIds = [
          brokerClosed.orderId,
          brokerClosed.positionId,
          ...(brokerClosed.linkedIds ?? []),
        ].filter((v): v is string => Boolean(v && String(v).trim()));
        const existingByDb = existingLocal ?? (candidateIds.map((cid) => findTradeByBrokerId(this.cb.userKey, cid)).find(Boolean) ?? null);

        if (!existingByDb && brokerClosed.asset && brokerClosed.direction && brokerClosed.amount && brokerClosed.amount > 0) {
          const primaryId = brokerClosed.orderId || brokerClosed.positionId;
          if (!primaryId) continue;
          const openedAtMs = brokerClosed.openedAtMs ?? brokerClosed.closedAtMs ?? localNow;
          const closedAtMs = brokerClosed.closedAtMs ?? localNow;
          const durationMinutes =
            brokerClosed.durationMinutes ??
            (brokerClosed.expirationAtMs && brokerClosed.expirationAtMs > openedAtMs
              ? Math.max(1, Math.round((brokerClosed.expirationAtMs - openedAtMs) / 60_000))
              : 1);
          const importedClosed: TradeRecord = {
            id: crypto.randomUUID(),
            broker: this.cb.client.brokerId,
            brokerOrderId: brokerClosed.orderId || brokerClosed.positionId,
            brokerPositionId: brokerClosed.positionId || null,
            clientOrderKey: null,
            modality: brokerClosed.modality,
            executionState: 'FINALIZADA',
            asset: brokerClosed.asset,
            direction: brokerClosed.direction,
            amount: brokerClosed.amount,
            durationMinutes,
            accountMode: mode,
            entryPrice: brokerClosed.openPrice ?? 0,
            closePrice: brokerClosed.closePrice ?? null,
            status: brokerClosed.status,
            profit: brokerClosed.profit,
            payoutAmount: brokerClosed.payoutAmount ?? null,
            payoutPercent: null,
            confidenceScore: 0,
            confirmedIndicators: [`Sincronizado da ${this.cb.client.brokerLabel}`],
            rejectionReason: null,
            rejectionCategory: null,
            rawBrokerResponse: brokerClosed.rawBrokerResponse ?? null,
            balanceBefore: null,
            balanceAfter: currentBalance,
            expectedExpiresAt: brokerClosed.expirationAtMs ?? openedAtMs + durationMinutes * 60_000,
            reconciliationNote: `Operação fechada #${primaryId} sincronizada bidirecionalmente a partir da ${this.cb.client.brokerLabel}.`,
            reconciliationStatus: 'CONFIRMED',
            syncHistory: [
              {
                timestamp: localNow,
                source: 'RECONCILIATION',
                fromStatus: null,
                toStatus: brokerClosed.status,
                executionState: 'FINALIZADA',
                brokerOrderId: brokerClosed.orderId || brokerClosed.positionId,
                brokerPositionId: brokerClosed.positionId || null,
                note: `Histórico oficial importado da ${this.cb.client.brokerLabel} (${brokerClosed.status} ${brokerClosed.profit >= 0 ? '+' : ''}${brokerClosed.profit.toFixed(2)}).`,
              },
            ],
            openedAt: openedAtMs,
            closedAt: closedAtMs,
          };
          insertTrade(this.cb.userKey, importedClosed);
          allTrades.unshift(importedClosed);
          mutated = true;
          this.divergencesDetectedCount += 1;
          this.divergencesFixedCount += 1;
          this.pushAlert({
            severity: 'info',
            code: 'DIVERGENCE_CORRECTED',
            tradeId: importedClosed.id,
            brokerOrderId: primaryId,
            asset: importedClosed.asset,
            message: `Histórico #${primaryId} (${importedClosed.asset} · ${importedClosed.status} ${importedClosed.profit >= 0 ? '+' : ''}${importedClosed.profit.toFixed(2)}) sincronizado a partir da ${this.cb.client.brokerLabel}.`,
            resolved: true,
          });
          this.cb.onLogEvent(
            'info',
            'broker',
            `[Reconciliação] Operação fechada #${primaryId} (${importedClosed.asset}) sincronizada a partir da ${this.cb.client.brokerLabel}.`,
          );
        }
      }

      // 2. Reconcile all unconfirmed (PENDING/UNKNOWN) and OPEN local trades
      let pendingResCount = 0;
      for (const trade of [...unconfirmed, ...openTrades]) {
        const closedMatch = this.findMatchingBrokerPosition(trade, closedPositions);
        if (
          closedMatch &&
          !closedMatch.resultPending &&
          (closedMatch.status === 'WIN' ||
            closedMatch.status === 'LOSS' ||
            closedMatch.status === 'EQUAL') &&
          typeof closedMatch.profit === 'number' &&
          Number.isFinite(closedMatch.profit)
        ) {
          const isExpiredDrift = Boolean(
            trade.expectedExpiresAt && localNow >= trade.expectedExpiresAt + 5_000,
          );
          if (
            trade.status === 'UNKNOWN' ||
            trade.executionState === 'ACEITE_PELA_CORRETORA' ||
            isExpiredDrift
          ) {
            this.divergencesDetectedCount += 1;
            this.divergencesFixedCount += 1;
            this.pushAlert({
              severity: 'info',
              code: 'DIVERGENCE_CORRECTED',
              tradeId: trade.id,
              brokerOrderId: closedMatch.orderId || trade.brokerOrderId || closedMatch.positionId,
              asset: trade.asset,
              message: `Operação #${closedMatch.orderId || trade.brokerOrderId || closedMatch.positionId} (${trade.asset}) sincronizada automaticamente com resultado oficial (${closedMatch.status}).`,
              resolved: true,
            });
          }
          await this.cb.onOrderSettled(
            {
              orderId: closedMatch.orderId || trade.brokerOrderId || closedMatch.positionId,
              positionId: closedMatch.positionId,
              linkedIds: [
                closedMatch.positionId,
                closedMatch.orderId,
                ...closedMatch.linkedIds,
              ].filter((v): v is string => Boolean(v)),
              asset: closedMatch.asset,
              direction: closedMatch.direction,
              amount: closedMatch.amount,
              payoutAmount: closedMatch.payoutAmount ?? null,
              status: closedMatch.status,
              profit: closedMatch.profit,
              openPrice: closedMatch.openPrice ?? null,
              closePrice: closedMatch.closePrice ?? null,
              closedAtMs: closedMatch.closedAtMs ?? localNow,
              rawBrokerResponse: closedMatch.rawBrokerResponse,
            },
            true,
          );
          mutated = true;
          continue;
        }

        const openMatch = this.findMatchingBrokerPosition(trade, openPositions);
        if (openMatch && openMatch.status === 'OPEN' && !openMatch.resultPending) {
          const expAt =
            openMatch.expirationAtMs ??
            trade.expectedExpiresAt ??
            trade.openedAt + trade.durationMinutes * 60_000;

          if (brokerNowMs >= expAt + 1_500 && (trade.brokerOrderId || openMatch.orderId)) {
            const targetId = trade.brokerOrderId || openMatch.orderId!;
            const betSettled = await this.cb.client.queryBetInfo(targetId).catch(() => null);
            if (betSettled) {
              await this.cb.onOrderSettled(betSettled, true);
              mutated = true;
              continue;
            }
            if (trade.executionState !== 'RESULTADO_PENDENTE') {
              updateTradeExecution(trade.id, {
                executionState: 'RESULTADO_PENDENTE',
                reconciliationNote:
                  'Tempo expirado na corretora — a aguardar apuração oficial do resultado.',
              });
              mutated = true;
            }
            pendingResCount += 1;
            continue;
          }

          this.cb.onOptionPositionUpdated(openMatch);
          continue;
        }

        // Not in closedPositions (with official payout) and not in openPositions
        if (trade.status === 'OPEN') {
          const expAt = trade.expectedExpiresAt ?? trade.openedAt + trade.durationMinutes * 60_000;
          const lookupId = trade.brokerOrderId || trade.brokerPositionId;

          if (brokerNowMs >= expAt + 1_500) {
            if (lookupId) {
              const betSettled = await this.cb.client.queryBetInfo(lookupId).catch(() => null);
              if (betSettled) {
                await this.cb.onOrderSettled(betSettled, true);
                mutated = true;
                continue;
              }
              if (this.cb.client.queryOptionById) {
                const fullRec = await this.cb.client.queryOptionById(lookupId).catch(() => null);
                if (
                  fullRec &&
                  !fullRec.resultPending &&
                  (fullRec.status === 'WIN' || fullRec.status === 'LOSS' || fullRec.status === 'EQUAL') &&
                  typeof fullRec.profit === 'number' &&
                  Number.isFinite(fullRec.profit)
                ) {
                  await this.cb.onOrderSettled(
                    {
                      orderId: fullRec.orderId || lookupId,
                      positionId: fullRec.positionId,
                      linkedIds: fullRec.linkedIds,
                      asset: fullRec.asset,
                      direction: fullRec.direction,
                      amount: fullRec.amount,
                      payoutAmount: fullRec.payoutAmount ?? null,
                      status: fullRec.status,
                      profit: fullRec.profit,
                      openPrice: fullRec.openPrice ?? null,
                      closePrice: fullRec.closePrice ?? null,
                      closedAtMs: fullRec.closedAtMs ?? localNow,
                      rawBrokerResponse: fullRec.rawBrokerResponse,
                    },
                    true,
                  );
                  mutated = true;
                  continue;
                }
              }
            }

            if (brokerNowMs >= expAt + 180_000) {
              updateTradeExecution(trade.id, {
                status: 'UNKNOWN',
                executionState: 'ESTADO_DESCONHECIDO',
                balanceAfter: currentBalance,
                reconciliationNote:
                  'Operação expirou sem retorno oficial da corretora — alerta de sincronização ativo.',
              });
              updateAnalysisOutcomeByTradeId(trade.id, 'UNKNOWN');
              updateOperationalMemoryByTradeId(trade.id, {
                outcome: 'UNKNOWN',
                profit: 0,
                executionStage: 'ESTADO_DESCONHECIDO',
              });
              this.divergencesDetectedCount += 1;
              this.pushAlert({
                severity: 'warn',
                code: 'DIVERGENCE_DETECTED',
                tradeId: trade.id,
                brokerOrderId: lookupId,
                asset: trade.asset,
                message: `Operação #${lookupId || trade.id.slice(0, 8)} (${trade.asset}) expirou sem resultado oficial confirmado pela ${this.cb.client.brokerLabel}.`,
              });
              mutated = true;
            } else {
              if (trade.executionState !== 'RESULTADO_PENDENTE') {
                updateTradeExecution(trade.id, {
                  executionState: 'RESULTADO_PENDENTE',
                  reconciliationNote:
                    'Expiração concluída — a consultar resultado oficial na corretora.',
                });
                mutated = true;
              }
              pendingResCount += 1;
            }
          } else {
            if (trade.executionState === 'ACEITE_PELA_CORRETORA' && localNow - trade.openedAt >= 2_000) {
              if (lookupId && this.cb.client.queryOptionById) {
                const queried = await this.cb.client.queryOptionById(lookupId).catch(() => null);
                if (queried) {
                  if (
                    !queried.resultPending &&
                    (queried.status === 'WIN' || queried.status === 'LOSS' || queried.status === 'EQUAL') &&
                    typeof queried.profit === 'number' &&
                    Number.isFinite(queried.profit)
                  ) {
                    await this.cb.onOrderSettled(
                      {
                        orderId: queried.orderId || lookupId,
                        positionId: queried.positionId,
                        linkedIds: queried.linkedIds,
                        asset: queried.asset,
                        direction: queried.direction,
                        amount: queried.amount,
                        payoutAmount: queried.payoutAmount ?? null,
                        status: queried.status,
                        profit: queried.profit,
                        openPrice: queried.openPrice ?? null,
                        closePrice: queried.closePrice ?? null,
                        closedAtMs: queried.closedAtMs ?? localNow,
                        rawBrokerResponse: queried.rawBrokerResponse,
                      },
                      true,
                    );
                    mutated = true;
                    continue;
                  }
                  if (queried.status === 'OPEN') {
                    this.cb.onOptionPositionUpdated(queried);
                    continue;
                  }
                }
              }
              updateTradeExecution(trade.id, {
                executionState: 'OPERACAO_EM_ANDAMENTO',
                reconciliationNote: `Ordem #${lookupId || trade.id.slice(0, 8)} em andamento — contagem regressiva sincronizada com a corretora.`,
              });
              mutated = true;
            }
          }
          continue;
        }

        // Trade is PENDING or UNKNOWN: try recovering via queryOptionById if an ID exists
        const recoveryId = trade.brokerOrderId || trade.brokerPositionId;
        if (recoveryId) {
          if (this.cb.client.queryOptionById) {
            const recovered = await this.cb.client.queryOptionById(recoveryId).catch(() => null);
            if (recovered) {
              if (
                !recovered.resultPending &&
                (recovered.status === 'WIN' || recovered.status === 'LOSS' || recovered.status === 'EQUAL') &&
                typeof recovered.profit === 'number' &&
                Number.isFinite(recovered.profit)
              ) {
                this.divergencesDetectedCount += 1;
                this.divergencesFixedCount += 1;
                this.pushAlert({
                  severity: 'info',
                  code: 'DIVERGENCE_CORRECTED',
                  tradeId: trade.id,
                  brokerOrderId: recoveryId,
                  asset: trade.asset,
                  message: `Operação pendente #${recoveryId} (${trade.asset}) recuperada e liquidada automaticamente (${recovered.status}).`,
                  resolved: true,
                });
                await this.cb.onOrderSettled(
                  {
                    orderId: recovered.orderId || recoveryId,
                    positionId: recovered.positionId,
                    linkedIds: recovered.linkedIds,
                    asset: recovered.asset,
                    direction: recovered.direction,
                    amount: recovered.amount,
                    payoutAmount: recovered.payoutAmount ?? null,
                    status: recovered.status,
                    profit: recovered.profit,
                    openPrice: recovered.openPrice ?? null,
                    closePrice: recovered.closePrice ?? null,
                    closedAtMs: recovered.closedAtMs ?? localNow,
                    rawBrokerResponse: recovered.rawBrokerResponse,
                  },
                  true,
                );
                mutated = true;
                continue;
              }
              if (recovered.status === 'OPEN') {
                this.cb.onOptionPositionUpdated(recovered);
                mutated = true;
                continue;
              }
            }
          } else if (trade.brokerOrderId) {
            const betSettled = await this.cb.client.queryBetInfo(trade.brokerOrderId).catch(() => null);
            if (betSettled) {
              await this.cb.onOrderSettled(betSettled, true);
              mutated = true;
              continue;
            }
          }
        }

        const hasBalanceBefore =
          trade.balanceBefore !== undefined &&
          trade.balanceBefore !== null &&
          Number.isFinite(trade.balanceBefore);
        const debitStillHeld =
          hasBalanceBefore &&
          currentBalance !== null &&
          currentBalance - Number(trade.balanceBefore) <= -(trade.amount * 0.5);
        const ageMs = localNow - trade.openedAt;

        if (debitStillHeld) {
          if (trade.status !== 'UNKNOWN' || trade.executionState !== 'ESTADO_DESCONHECIDO') {
            updateTradeExecution(trade.id, {
              status: 'UNKNOWN',
              executionState: 'ESTADO_DESCONHECIDO',
              balanceAfter: currentBalance,
              reconciliationNote: `Débito de saldo detetado (${Number(trade.balanceBefore).toFixed(2)} → ${currentBalance?.toFixed(2)}) sem confirmação imediata da posição — a aguardar reconciliação.`,
            });
            this.divergencesDetectedCount += 1;
            this.pushAlert({
              severity: 'warn',
              code: 'DIVERGENCE_DETECTED',
              tradeId: trade.id,
              brokerOrderId: recoveryId,
              asset: trade.asset,
              message: `Débito detetado em ${trade.asset} (${Number(trade.balanceBefore).toFixed(2)} → ${currentBalance?.toFixed(2)}) ainda sem posição confirmada.`,
            });
            mutated = true;
          }
        } else if (ageMs >= 20_000) {
          const reason =
            trade.rejectionReason ||
            'Ordem não localizada na corretora e sem débito de saldo confirmado.';
          updateTradeExecution(trade.id, {
            status: 'REJECTED',
            executionState: 'REJEITADA',
            closedAt: localNow,
            balanceAfter: currentBalance,
            rejectionReason: reason,
            rejectionCategory: trade.rejectionCategory ?? classifyRejectionReason(reason),
            reconciliationNote:
              'Reconciliação automática: posição inexistente na corretora e saldo preservado.',
          });
          updateAnalysisOutcomeByTradeId(trade.id, 'REJECTED');
          updateOperationalMemoryByTradeId(trade.id, {
            outcome: 'REJECTED',
            profit: 0,
            executionStage: 'ORDEM_REJEITADA',
            errorMessage: reason,
          });
          this.cb.onLogEvent(
            'warn',
            'trade',
            `Ordem pendente em ${trade.asset} reconciliada como REJEITADA (sem débito de saldo).`,
          );
          mutated = true;
        }
      }

      // 3. Audit recent settled trades against closedPositions & betinfo to detect/fix any payout/result divergence
      const runHistoryAudit =
        Boolean(options?.forceFullCheck) ||
        settledNeedingVerify.length > 0 ||
        localNow - this.lastFullHistoryCheckAt >= 12_000;

      if (runHistoryAudit) {
        this.lastFullHistoryCheckAt = localNow;
        const caps = typeof this.cb.client.getCapabilities === 'function'
          ? this.cb.client.getCapabilities()
          : { supportsClosedHistoryQuery: true, supportsOrderLookup: true };
        let oldestClosedAtMs: number | null = null;
        for (const p of closedPositions) {
          const ts = p.openedAtMs ?? p.closedAtMs ?? null;
          if (ts !== null && (oldestClosedAtMs === null || ts < oldestClosedAtMs)) {
            oldestClosedAtMs = ts;
          }
        }

        const recentSettled = allTrades
          .filter((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL')
          .slice(0, 20);

        for (const settled of recentSettled) {
          let brokerRec = this.findMatchingBrokerPosition(settled, closedPositions);
          const lookupId = settled.brokerOrderId || settled.brokerPositionId;
          if (!brokerRec && lookupId && caps.supportsOrderLookup && this.cb.client.queryOptionById) {
            const direct = await this.cb.client.queryOptionById(lookupId).catch(() => null);
            if (direct) {
              brokerRec = direct;
            }
          }

          if (
            brokerRec &&
            !brokerRec.resultPending &&
            (brokerRec.status === 'WIN' ||
              brokerRec.status === 'LOSS' ||
              brokerRec.status === 'EQUAL') &&
            typeof brokerRec.profit === 'number' &&
            Number.isFinite(brokerRec.profit)
          ) {
            const officialProfit = brokerRec.profit;
            const statusMismatch = brokerRec.status !== settled.status;
            const profitMismatch = Math.abs(officialProfit - settled.profit) > 0.02;
            const payoutMismatch =
              brokerRec.payoutAmount !== undefined &&
              brokerRec.payoutAmount !== null &&
              (settled.payoutAmount === null ||
                settled.payoutAmount === undefined ||
                Math.abs(brokerRec.payoutAmount - settled.payoutAmount) > 0.02);

            if (statusMismatch || profitMismatch || payoutMismatch) {
              if (statusMismatch || profitMismatch) {
                this.divergencesDetectedCount += 1;
                this.divergencesFixedCount += 1;
                this.pushAlert({
                  severity: 'warn',
                  code: 'DIVERGENCE_CORRECTED',
                  tradeId: settled.id,
                  brokerOrderId: settled.brokerOrderId || brokerRec.orderId || brokerRec.positionId,
                  asset: settled.asset,
                  message: `Divergência corrigida em #${settled.brokerOrderId || brokerRec.positionId} (${settled.asset}): registo atualizado para resultado oficial ${brokerRec.status} (${officialProfit >= 0 ? '+' : ''}${officialProfit.toFixed(2)}).`,
                  resolved: true,
                });
              }

              updateTradeResult(settled.id, {
                broker: settled.broker ?? this.cb.client.brokerId,
                status: brokerRec.status,
                profit: officialProfit,
                payoutAmount: brokerRec.payoutAmount ?? settled.payoutAmount ?? null,
                closePrice: brokerRec.closePrice ?? settled.closePrice,
                closedAt: brokerRec.closedAtMs ?? settled.closedAt ?? localNow,
                executionState: 'FINALIZADA',
                brokerOrderId: settled.brokerOrderId ?? brokerRec.orderId ?? null,
                brokerPositionId: settled.brokerPositionId ?? brokerRec.positionId ?? null,
                balanceAfter: settled.balanceAfter ?? currentBalance,
                rawBrokerResponse: brokerRec.rawBrokerResponse ?? settled.rawBrokerResponse ?? null,
                reconciliationNote: 'Resultado e pagamento auditados e alinhados com histórico oficial da corretora.',
                reconciliationStatus: 'CONFIRMED',
                syncEvent: {
                  timestamp: localNow,
                  source: 'RECONCILIATION',
                  fromStatus: settled.status,
                  toStatus: brokerRec.status,
                  executionState: 'FINALIZADA',
                  brokerOrderId: settled.brokerOrderId ?? brokerRec.orderId ?? null,
                  brokerPositionId: settled.brokerPositionId ?? brokerRec.positionId ?? null,
                  note: `Divergência corrigida pela corretora: ${settled.status} (${settled.profit.toFixed(2)}) → ${brokerRec.status} (${officialProfit.toFixed(2)}).`,
                },
              });
              updateAnalysisOutcomeByTradeId(settled.id, brokerRec.status, officialProfit);
              updateMhiOutcomeByTradeId(settled.id, brokerRec.status, officialProfit);
              updateOperationalMemoryByTradeId(settled.id, {
                outcome: brokerRec.status,
                profit: officialProfit,
                executionStage: 'OPERACAO_EXECUTADA',
              });
              mutated = true;
            } else if (settled.reconciliationStatus !== 'CONFIRMED') {
              updateTradeExecution(settled.id, { reconciliationStatus: 'CONFIRMED' });
              mutated = true;
            }
          } else if (
            !brokerRec &&
            caps.supportsClosedHistoryQuery &&
            this.cb.client.getConnectionStatus() === 'CONNECTED'
          ) {
            const inQueriedWindow =
              closedPositions.length < 40 ||
              (oldestClosedAtMs !== null && settled.openedAt >= oldestClosedAtMs - 60_000);
            const missingWithoutId = !lookupId && localNow - settled.openedAt > 30_000;
            if ((missingWithoutId || (Boolean(lookupId) && inQueriedWindow)) && settled.reconciliationStatus !== 'UNCONFIRMED') {
              const idLabel = lookupId || settled.id.slice(0, 8);
              updateTradeExecution(settled.id, {
                reconciliationStatus: 'UNCONFIRMED',
                reconciliationNote: `NÃO CONFIRMADA na ${this.cb.client.brokerLabel}: operação #${idLabel} não encontrada no histórico oficial da corretora.`,
              });
              if (!this.activeAlerts.some((a) => !a.resolved && a.tradeId === settled.id)) {
                this.divergencesDetectedCount += 1;
                this.pushAlert({
                  severity: 'warn',
                  code: 'DIVERGENCE_DETECTED',
                  tradeId: settled.id,
                  brokerOrderId: lookupId,
                  asset: settled.asset,
                  message: `Operação #${idLabel} (${settled.asset}) marcada como NÃO CONFIRMADA: ausente no histórico oficial da ${this.cb.client.brokerLabel}.`,
                });
              }
              this.cb.onLogEvent(
                'warn',
                'broker',
                `[Auditoria] Operação #${idLabel} (${settled.asset}) marcada como NÃO CONFIRMADA (sem correspondência no histórico oficial da ${this.cb.client.brokerLabel}).`,
              );
              mutated = true;
            }
          }
        }
      }

      // 4. Mark any resolved alerts for trades that are now settled cleanly
      const updatedTrades = mutated
        ? listTrades(this.cb.userKey, 120).filter((t) => t.accountMode === mode)
        : allTrades;
      const resolvedTradeIds = new Set(
        updatedTrades
          .filter((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL' || t.status === 'REJECTED')
          .map((t) => t.id),
      );
      for (const alert of this.activeAlerts) {
        if (!alert.resolved && alert.tradeId && resolvedTradeIds.has(alert.tradeId)) {
          alert.resolved = true;
        }
      }

      this.pendingResultCount = pendingResCount;
      this.lastSyncedAt = Date.now();
      this.initialSyncDone = true;
      if (options?.forceFullCheck || !this.reconnectSyncPending) {
        this.reconnectSyncPending = false;
      } else if (this.lastBalanceSyncInfo.state === 'SYNCHRONIZED' || openPositions.length >= 0) {
        this.reconnectSyncPending = false;
      }
      this.evaluateBalanceSync(activeBalObj, mode);
      if (mutated || isDeep) {
        this.bumpEvent('RECONCILIATION');
      }

      // Clear inFlight sentinel before recomputing final statusState so state doesn't remain SYNCING
      this.isDeepSyncInFlight = false;
      this.inFlight = null;
      this.recomputeStatusState();

      if (mutated || isDeep || prevState !== this.statusState || prevHealth !== this.healthState) {
        this.cb.onEmitState();
      }

      return this.getStatus();
    };

    this.inFlight = run().finally(() => {
      this.isDeepSyncInFlight = false;
      this.inFlight = null;
      this.recomputeStatusState();
    });
    return this.inFlight;
  }

  async lookupAndReconcileOrder(rawOrderId: string): Promise<BrokerOrderLookupResult> {
    const cleanId = rawOrderId.trim().replace(/^#/, '');
    if (!cleanId) {
      return {
        found: false,
        reconciled: false,
        trade: null,
        brokerRecord: null,
        message: 'Informe um ID de operação válido (ex: 14534169902).',
      };
    }

    if (this.cb.client.getConnectionStatus() !== 'CONNECTED') {
      const localExisting = findTradeByBrokerId(this.cb.userKey, cleanId);
      return {
        found: Boolean(localExisting),
        reconciled: false,
        trade: localExisting,
        brokerRecord: null,
        message: 'Sem ligação ativa com a corretora no momento para consultar a operação em tempo real.',
      };
    }

    const brokerRecord = this.cb.client.queryOptionById
      ? await this.cb.client.queryOptionById(cleanId).catch(() => null)
      : null;

    if (!brokerRecord) {
      const localExisting = findTradeByBrokerId(this.cb.userKey, cleanId);
      return {
        found: false,
        reconciled: false,
        trade: localExisting,
        brokerRecord: null,
        message: `Operação #${cleanId} não encontrada ou indisponível na sessão atual da ${this.cb.client.brokerLabel}. Nenhum resultado foi estimado ou fabricado.`,
      };
    }

    const mode = this.cb.client.getAccountMode();
    const trades = listTrades(this.cb.userKey, 120);
    let localTrade = this.findLocalTradeForBrokerRecord(trades, brokerRecord);
    const localNow = Date.now();
    await this.cb.client.refreshBalances().catch(() => []);
    const activeBal = this.cb.client.getActiveBalance();
    const currentBal = activeBal?.amount ?? null;

    if (!localTrade) {
      const openedAtMs = brokerRecord.openedAtMs ?? localNow;
      const durationMinutes =
        brokerRecord.durationMinutes ??
        (brokerRecord.expirationAtMs && brokerRecord.expirationAtMs > openedAtMs
          ? Math.max(1, Math.round((brokerRecord.expirationAtMs - openedAtMs) / 60_000))
          : 1);
      const isFinal =
        !brokerRecord.resultPending &&
        (brokerRecord.status === 'WIN' ||
          brokerRecord.status === 'LOSS' ||
          brokerRecord.status === 'EQUAL');
      const newTrade: TradeRecord = {
        id: crypto.randomUUID(),
        brokerOrderId: brokerRecord.orderId || cleanId,
        brokerPositionId: brokerRecord.positionId || cleanId,
        clientOrderKey: null,
        modality: brokerRecord.modality,
        executionState: isFinal
          ? 'FINALIZADA'
          : brokerRecord.resultPending
            ? 'RESULTADO_PENDENTE'
            : 'OPERACAO_EM_ANDAMENTO',
        asset: brokerRecord.asset || 'ATIVO',
        direction: brokerRecord.direction || 'CALL',
        amount: brokerRecord.amount ?? 0,
        durationMinutes,
        accountMode: mode,
        entryPrice: brokerRecord.openPrice ?? 0,
        closePrice: brokerRecord.closePrice ?? null,
        status: isFinal ? brokerRecord.status : 'OPEN',
        profit: brokerRecord.profit ?? 0,
        payoutAmount: brokerRecord.payoutAmount ?? null,
        payoutPercent: null,
        confidenceScore: 0,
        confirmedIndicators: [`Consulta oficial ${this.cb.client.brokerLabel}`],
        rejectionReason: null,
        rejectionCategory: null,
        rawBrokerResponse: brokerRecord.rawBrokerResponse ?? null,
        balanceBefore: null,
        balanceAfter: currentBal,
        expectedExpiresAt: brokerRecord.expirationAtMs ?? openedAtMs + durationMinutes * 60_000,
        reconciliationNote: `Operação #${cleanId} consultada e sincronizada diretamente da ${this.cb.client.brokerLabel}.`,
        broker: this.cb.client.brokerId,
        syncHistory: [
          {
            timestamp: localNow,
            source: 'RECONCILIATION',
            fromStatus: null,
            toStatus: isFinal ? brokerRecord.status : 'OPEN',
            executionState: isFinal
              ? 'FINALIZADA'
              : brokerRecord.resultPending
                ? 'RESULTADO_PENDENTE'
                : 'OPERACAO_EM_ANDAMENTO',
            brokerOrderId: brokerRecord.orderId || cleanId,
            brokerPositionId: brokerRecord.positionId || null,
            note: `Operação consultada diretamente na ${this.cb.client.brokerLabel}.`,
          },
        ],
        openedAt: openedAtMs,
        closedAt: isFinal ? (brokerRecord.closedAtMs ?? localNow) : null,
      };
      insertTrade(this.cb.userKey, newTrade);
      localTrade = newTrade;
    } else if (
      !brokerRecord.resultPending &&
      (brokerRecord.status === 'WIN' ||
        brokerRecord.status === 'LOSS' ||
        brokerRecord.status === 'EQUAL') &&
      typeof brokerRecord.profit === 'number' &&
      Number.isFinite(brokerRecord.profit)
    ) {
      await this.cb.onOrderSettled(
        {
          orderId: brokerRecord.orderId || cleanId,
          positionId: brokerRecord.positionId,
          linkedIds: brokerRecord.linkedIds,
          asset: brokerRecord.asset,
          direction: brokerRecord.direction,
          amount: brokerRecord.amount,
          payoutAmount: brokerRecord.payoutAmount ?? null,
          status: brokerRecord.status,
          profit: brokerRecord.profit,
          openPrice: brokerRecord.openPrice ?? null,
          closePrice: brokerRecord.closePrice ?? null,
          closedAtMs: brokerRecord.closedAtMs ?? localNow,
          rawBrokerResponse: brokerRecord.rawBrokerResponse,
        },
        true,
      );
      localTrade = findTradeByBrokerId(this.cb.userKey, cleanId) ?? localTrade;
    } else if (brokerRecord.status === 'OPEN') {
      this.cb.onOptionPositionUpdated(brokerRecord);
      localTrade = findTradeByBrokerId(this.cb.userKey, cleanId) ?? localTrade;
    }

    this.lastSyncedAt = Date.now();
    this.evaluateBalanceSync(activeBal, mode);
    this.bumpEvent('RECONCILIATION');
    this.recomputeStatusState();
    this.cb.onEmitState();

    const statusLabel =
      brokerRecord.resultPending
        ? 'RESULTADO PENDENTE'
        : brokerRecord.status === 'OPEN'
          ? 'EM EXECUÇÃO'
          : brokerRecord.status;

    return {
      found: true,
      reconciled: true,
      trade: localTrade,
      brokerRecord,
      message: `Operação #${cleanId} (${brokerRecord.asset || localTrade.asset}) sincronizada: ${statusLabel}${brokerRecord.profit !== null && brokerRecord.profit !== undefined ? ` · Resultado ${brokerRecord.profit >= 0 ? '+' : ''}${brokerRecord.profit.toFixed(2)}` : ''}.`,
    };
  }
}
