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
  listTrades,
  updateAnalysisOutcomeByTradeId,
  updateMhiOutcomeByTradeId,
  updateOperationalMemoryByTradeId,
  updateTradeExecution,
  updateTradeResult,
} from '../db/database.ts';
import type {
  SyncAlert,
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
  private statusState: SyncStatus['state'] = 'DISCONNECTED';
  private lastSyncedAt: number | null = null;
  private lastBalanceCheckedAt: number | null = null;
  private divergencesDetectedCount = 0;
  private divergencesFixedCount = 0;
  private pendingResultCount = 0;
  private openPositionsOnBroker = 0;
  private activeAlerts: SyncAlert[] = [];
  private inFlight: Promise<SyncStatus> | null = null;
  private lastFullHistoryCheckAt = 0;
  private activeAlertSignatures = new Set<string>();

  constructor(cb: ReconciliationCallbacks) {
    this.cb = cb;
  }

  setDisconnected(reason?: string): void {
    this.statusState = 'DISCONNECTED';
    if (reason) {
      this.pushAlert({
        severity: 'warn',
        code: 'CONNECTION_INTERRUPTED',
        message: reason,
        resolved: false,
      });
    }
  }

  dismissAlert(alertId: string): void {
    this.activeAlerts = this.activeAlerts.filter((a) => a.id !== alertId);
    this.recomputeStatusState();
    this.cb.onEmitState();
  }

  clearConnectionAlerts(): void {
    this.activeAlerts = this.activeAlerts.filter((a) => a.code !== 'CONNECTION_INTERRUPTED');
    this.recomputeStatusState();
  }

  getStatus(): SyncStatus {
    return {
      state: this.cb.client.getConnectionStatus() !== 'CONNECTED' ? 'DISCONNECTED' : this.statusState,
      lastSyncedAt: this.lastSyncedAt,
      lastBalanceCheckedAt: this.lastBalanceCheckedAt,
      lastReconciledAt: this.lastSyncedAt,
      lastBrokerResponseAt: this.lastBalanceCheckedAt ?? this.lastSyncedAt,
      divergencesDetectedCount: this.divergencesDetectedCount,
      divergencesFixedCount: this.divergencesFixedCount,
      pendingResultCount: this.pendingResultCount,
      openPositionsOnBroker: this.openPositionsOnBroker,
      activeAlerts: this.activeAlerts.slice(0, 12),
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
    if (this.cb.client.getConnectionStatus() !== 'CONNECTED') {
      this.statusState = 'DISCONNECTED';
      return;
    }
    const hasUnresolvedDivergence = this.activeAlerts.some(
      (a) => !a.resolved && (a.code === 'DIVERGENCE_DETECTED' || a.code === 'BALANCE_MISMATCH'),
    );
    this.statusState = hasUnresolvedDivergence ? 'DIVERGENCE_ALERT' : 'SYNCHRONIZED';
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

  async reconcile(options?: { forceBalanceRefresh?: boolean; forceFullCheck?: boolean }): Promise<SyncStatus> {
    if (this.cb.client.getConnectionStatus() !== 'CONNECTED') {
      this.statusState = 'DISCONNECTED';
      return this.getStatus();
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    const run = async (): Promise<SyncStatus> => {
      const prevState = this.statusState;
      this.statusState = 'SYNCING';

      const mode = this.cb.client.getAccountMode();
      const localNow = Date.now();
      const brokerNowMs = this.cb.client.getServerTimestampMs
        ? this.cb.client.getServerTimestampMs()
        : this.cb.client.getServerTimestampSec() * 1000;

      const allTrades = listTrades(this.cb.userKey, 120).filter((t) => t.accountMode === mode);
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
      const currentBalance = this.cb.client.getActiveBalance()?.amount ?? null;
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
            confirmedIndicators: ['Sincronizado da IQ Option'],
            rejectionReason: null,
            rejectionCategory: null,
            rawBrokerResponse: brokerOpen.rawBrokerResponse ?? null,
            balanceBefore: currentBalance !== null ? Number((currentBalance + brokerOpen.amount).toFixed(2)) : null,
            balanceAfter: currentBalance,
            expectedExpiresAt: brokerOpen.expirationAtMs ?? openedAtMs + durationMinutes * 60_000,
            reconciliationNote: `Posição ativa #${primaryId} sincronizada automaticamente a partir da ${this.cb.client.brokerLabel}.`,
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
          if (trade.status === 'UNKNOWN' || trade.executionState === 'ACEITE_PELA_CORRETORA') {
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
            // Expired: check betinfo or queryOptionById for official outcome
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
            // Unexpired OPEN trade: if still stuck in ACEITE_PELA_CORRETORA, query by ID or promote to EM ANDAMENTO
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
        const recentSettled = allTrades
          .filter((t) => t.status === 'WIN' || t.status === 'LOSS' || t.status === 'EQUAL')
          .slice(0, 20);

        for (const settled of recentSettled) {
          const brokerRec = this.findMatchingBrokerPosition(settled, closedPositions);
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
              });
              updateAnalysisOutcomeByTradeId(settled.id, brokerRec.status, officialProfit);
              updateMhiOutcomeByTradeId(settled.id, brokerRec.status, officialProfit);
              updateOperationalMemoryByTradeId(settled.id, {
                outcome: brokerRec.status,
                profit: officialProfit,
                executionStage: 'OPERACAO_EXECUTADA',
              });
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
      this.recomputeStatusState();

      if (mutated || prevState !== this.statusState) {
        this.cb.onEmitState();
      }

      return this.getStatus();
    };

    this.inFlight = run().finally(() => {
      this.inFlight = null;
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
    const currentBal = this.cb.client.getActiveBalance()?.amount ?? null;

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
        confirmedIndicators: ['Consulta oficial IQ Option'],
        rejectionReason: null,
        rejectionCategory: null,
        rawBrokerResponse: brokerRecord.rawBrokerResponse ?? null,
        balanceBefore: null,
        balanceAfter: currentBal,
        expectedExpiresAt: brokerRecord.expirationAtMs ?? openedAtMs + durationMinutes * 60_000,
        reconciliationNote: `Operação #${cleanId} consultada e sincronizada diretamente da ${this.cb.client.brokerLabel}.`,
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
    this.recomputeStatusState();
    this.cb.onEmitState();

    const statusLabel =
      brokerRecord.resultPending
        ? 'RESULTADO PENDENTE'
        : brokerRecord.status === 'OPEN'
          ? 'EM ANDAMENTO'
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
