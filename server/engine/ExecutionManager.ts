import crypto from 'node:crypto';
import { getMotorForMarket, normalizeMarketType } from '../../shared/market.ts';
import type {
  BotStatus,
  CentralExecutionState,
  ConnectionStatus,
  ExecutionControlNotice,
  ExecutionManagerSnapshot,
  ExecutionMotorName,
  ExecutionStopCause,
  ExecutionTransitionEventName,
  ExecutionTransitionLog,
  MarketType,
} from '../../shared/types.ts';

export interface ActiveRunContext {
  executionId: string;
  runSeq: number;
  market: MarketType;
  motor: ExecutionMotorName;
  signal: AbortSignal;
}

export interface StartExecutionHooks {
  onBeforeStart: (ctx: ActiveRunContext) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onArmEngine: (ctx: ActiveRunContext) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onTriggerFirstCycle: (ctx: ActiveRunContext) => void;
}

export interface StopOrPauseHooks {
  onDisarmEngine: (market: MarketType, reason: string) => void;
}

export class ExecutionManager {
  private selectedMarket: MarketType;
  private operationalState: CentralExecutionState = 'STOPPED';
  private executionId: string | null = null;
  private startedAt: number | null = null;
  private updatedAt: number = Date.now();
  private lastError: string | null = null;
  private stopCause: ExecutionStopCause | null = null;
  private emergencyActive = false;
  private stateVersion = 1;
  private runSeq = 0;
  private abortController: AbortController | null = null;
  private transitions: ExecutionTransitionLog[] = [];
  private startInFlightPromise: Promise<ExecutionControlNotice> | null = null;
  private readonly onStateChanged: () => void;

  constructor(params: {
    initialMarket: MarketType;
    onStateChanged: () => void;
  }) {
    this.selectedMarket = normalizeMarketType(params.initialMarket, 'BINARY');
    this.onStateChanged = params.onStateChanged;
  }

  getSelectedMarket(): MarketType {
    return this.selectedMarket;
  }

  getActiveMotor(): ExecutionMotorName {
    return getMotorForMarket(this.selectedMarket);
  }

  getOperationalState(): CentralExecutionState {
    return this.operationalState;
  }

  getExecutionId(): string | null {
    return this.executionId;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  isEmergencyActive(): boolean {
    return this.emergencyActive;
  }

  getStateVersion(): number {
    return this.stateVersion;
  }

  bumpVersion(): number {
    this.stateVersion += 1;
    this.updatedAt = Date.now();
    return this.stateVersion;
  }

  isConfigLocked(): boolean {
    return (
      this.operationalState === 'STARTING' ||
      this.operationalState === 'RUNNING' ||
      this.operationalState === 'PAUSING' ||
      this.operationalState === 'PAUSED' ||
      this.operationalState === 'STOPPING'
    );
  }

  isActiveOrTransitioning(): boolean {
    return (
      this.operationalState === 'STARTING' ||
      this.operationalState === 'RUNNING' ||
      this.operationalState === 'PAUSING' ||
      this.operationalState === 'STOPPING'
    );
  }

  isRunning(market?: MarketType): boolean {
    if (market && this.selectedMarket !== market) return false;
    return this.operationalState === 'RUNNING' || this.operationalState === 'STARTING';
  }

  getLegacyBotStatusForMarket(market: MarketType): BotStatus {
    if (this.emergencyActive && this.operationalState === 'STOPPED') {
      return 'EMERGENCY_STOP';
    }
    if (this.selectedMarket !== market) {
      return 'STOPPED';
    }
    switch (this.operationalState) {
      case 'STARTING':
      case 'RUNNING':
        return 'RUNNING';
      case 'PAUSING':
      case 'PAUSED':
        return 'PAUSED';
      case 'STOPPING':
      case 'STOPPED':
      case 'ERROR':
      default:
        return this.emergencyActive ? 'EMERGENCY_STOP' : 'STOPPED';
    }
  }

  getCurrentRunContext(): ActiveRunContext | null {
    if (!this.executionId || !this.abortController) return null;
    if (this.operationalState !== 'STARTING' && this.operationalState !== 'RUNNING') {
      return null;
    }
    return {
      executionId: this.executionId,
      runSeq: this.runSeq,
      market: this.selectedMarket,
      motor: this.getActiveMotor(),
      signal: this.abortController.signal,
    };
  }

  isRunCurrent(ctx: ActiveRunContext | null | undefined): boolean {
    if (!ctx) return false;
    if (ctx.signal.aborted) return false;
    if (this.emergencyActive) return false;
    if (this.executionId !== ctx.executionId) return false;
    if (this.runSeq !== ctx.runSeq) return false;
    if (this.selectedMarket !== ctx.market) return false;
    return this.operationalState === 'RUNNING' || this.operationalState === 'STARTING';
  }

  private recordTransition(
    event: ExecutionTransitionEventName,
    detail: string,
    overrideExecutionId?: string | null,
  ): void {
    const entry: ExecutionTransitionLog = {
      id: crypto.randomUUID(),
      executionId: overrideExecutionId !== undefined ? overrideExecutionId : this.executionId,
      timestamp: Date.now(),
      market: this.selectedMarket,
      motor: this.getActiveMotor(),
      state: this.operationalState,
      event,
      detail,
    };
    this.transitions = [entry, ...this.transitions].slice(0, 120);
    this.bumpVersion();
  }

  selectMarket(rawMarket: unknown, explicitUserAction = true): ExecutionControlNotice {
    if (!explicitUserAction) {
      throw new Error('O mercado só pode ser alterado por ação explícita do utilizador.');
    }
    if (rawMarket !== 'BINARY' && rawMarket !== 'FOREX' && rawMarket !== 'FOREX_CFD') {
      throw new Error('Mercado inválido. Apenas BINARY e FOREX são permitidos.');
    }
    const nextMarket = normalizeMarketType(rawMarket, this.selectedMarket);

    if (this.isConfigLocked()) {
      throw new Error('Pare o robô antes de alterar o mercado.');
    }

    const previousMarket = this.selectedMarket;
    this.selectedMarket = nextMarket;
    if (this.operationalState === 'ERROR') {
      this.operationalState = 'STOPPED';
    }
    this.lastError = null;
    this.stopCause = null;
    this.emergencyActive = false;

    const motor = this.getActiveMotor();
    this.recordTransition(
      'MERCADO_SELECIONADO',
      previousMarket === nextMarket
        ? `Mercado confirmado pelo utilizador: ${nextMarket}.`
        : `Mercado alterado explicitamente pelo utilizador: ${previousMarket} -> ${nextMarket}.`,
      null,
    );
    this.recordTransition(
      'MOTOR_SELECIONADO',
      `Motor associado ao mercado ${nextMarket}: ${motor}.`,
      null,
    );
    this.onStateChanged();

    return {
      outcome: 'MARKET_SELECTED',
      idempotent: previousMarket === nextMarket,
      executionId: this.executionId,
      state: this.operationalState,
      market: this.selectedMarket,
      message:
        nextMarket === 'FOREX'
          ? 'Mercado definido para FOREX (Motor SMC & Wyckoff).'
          : 'Mercado definido para BINARY (Motor A Lógica do Preço).',
    };
  }

  async requestStart(
    hooks: StartExecutionHooks,
    requestedMarket?: MarketType | null,
    isExternalDuplicateActive?: (market: MarketType) => boolean,
  ): Promise<ExecutionControlNotice> {
    if (requestedMarket && requestedMarket !== this.selectedMarket) {
      throw new Error(
        `Mercado selecionado no servidor é ${this.selectedMarket}. Selecione ${requestedMarket} explicitamente antes de iniciar.`,
      );
    }

    const market = this.selectedMarket;
    const motor = this.getActiveMotor();

    // Idempotent handling when already STARTING or RUNNING for the same market
    if (this.operationalState === 'RUNNING' || this.operationalState === 'STARTING') {
      const msg = `Motor ${motor} (${market}) já está ${this.operationalState === 'STARTING' ? 'a iniciar' : 'em execução'} — estado sincronizado.`;
      this.recordTransition('PEDIDO_RECEBIDO', `Pedido idempotente recebido enquanto ${this.operationalState}.`);
      this.onStateChanged();
      return {
        outcome: 'ALREADY_RUNNING',
        idempotent: true,
        executionId: this.executionId,
        state: this.operationalState,
        market,
        message: msg,
      };
    }

    if (this.startInFlightPromise) {
      return this.startInFlightPromise;
    }

    if (this.operationalState === 'PAUSING' || this.operationalState === 'STOPPING') {
      const msg = `Aguarde a conclusão da transição atual (${this.operationalState}) antes de iniciar.`;
      this.recordTransition('ERRO_OCORRIDO', msg);
      this.onStateChanged();
      return {
        outcome: 'ERROR',
        idempotent: false,
        executionId: this.executionId,
        state: this.operationalState,
        market,
        message: msg,
      };
    }

    if (isExternalDuplicateActive?.(market)) {
      const msg = `Instância duplicada detetada para ${market} (${motor}). Apenas uma instância ativa é permitida.`;
      this.operationalState = 'ERROR';
      this.lastError = msg;
      this.recordTransition('ERRO_OCORRIDO', msg);
      this.onStateChanged();
      return {
        outcome: 'ERROR',
        idempotent: false,
        executionId: this.executionId,
        state: this.operationalState,
        market,
        message: msg,
      };
    }

    const runPromise = (async (): Promise<ExecutionControlNotice> => {
      const isResuming = this.operationalState === 'PAUSED' && this.executionId !== null;
      const nextExecutionId = isResuming && this.executionId ? this.executionId : crypto.randomUUID();
      this.runSeq += 1;
      const runSeq = this.runSeq;
      if (this.abortController) {
        try {
          this.abortController.abort();
        } catch {
          // ignore
        }
      }
      const abortController = new AbortController();
      this.abortController = abortController;
      this.executionId = nextExecutionId;
      this.emergencyActive = false;
      this.lastError = null;
      this.stopCause = null;
      if (!isResuming || this.startedAt === null) {
        this.startedAt = Date.now();
      }
      this.operationalState = 'STARTING';

      const ctx: ActiveRunContext = {
        executionId: nextExecutionId,
        runSeq,
        market,
        motor,
        signal: abortController.signal,
      };

      this.recordTransition(
        'PEDIDO_RECEBIDO',
        `Pedido para ${isResuming ? 'retomar' : 'iniciar'} ${market} (${motor}).`,
      );
      this.recordTransition(
        'INICIALIZACAO_INICIADA',
        `Estado STARTING atribuído (${motor} · ${market}). A validar corretora e parâmetros.`,
      );
      this.onStateChanged();

      try {
        const preflight = await hooks.onBeforeStart(ctx);
        if (!this.isRunCurrent(ctx)) {
          return {
            outcome: 'STOPPED',
            idempotent: false,
            executionId: this.executionId,
            state: this.operationalState,
            market,
            message: 'Inicialização interrompida pelo utilizador antes da confirmação.',
          };
        }
        if (!preflight.ok) {
          this.failRunIntoError(ctx, preflight.reason);
          return {
            outcome: 'ERROR',
            idempotent: false,
            executionId: nextExecutionId,
            state: 'ERROR',
            market,
            message: preflight.reason,
          };
        }

        const armed = await hooks.onArmEngine(ctx);
        if (!this.isRunCurrent(ctx)) {
          return {
            outcome: 'STOPPED',
            idempotent: false,
            executionId: this.executionId,
            state: this.operationalState,
            market,
            message: 'Inicialização cancelada antes da confirmação do loop.',
          };
        }
        if (!armed.ok) {
          this.failRunIntoError(ctx, armed.reason);
          return {
            outcome: 'ERROR',
            idempotent: false,
            executionId: nextExecutionId,
            state: 'ERROR',
            market,
            message: armed.reason,
          };
        }

        this.operationalState = 'RUNNING';
        this.lastError = null;
        this.recordTransition(
          'INICIALIZACAO_CONFIRMADA',
          `Motor ${motor} (${market}) confirmado em RUNNING.`,
        );
        this.onStateChanged();

        hooks.onTriggerFirstCycle(ctx);

        return {
          outcome: 'STARTED',
          idempotent: false,
          executionId: nextExecutionId,
          state: 'RUNNING',
          market,
          message:
            market === 'FOREX'
              ? `Motor FOREX (${motor}) iniciado e sincronizado.`
              : `Motor BINARY (${motor}) iniciado e sincronizado.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (this.runSeq === runSeq && this.executionId === nextExecutionId) {
          this.failRunIntoError(ctx, msg);
        }
        return {
          outcome: 'ERROR',
          idempotent: false,
          executionId: this.executionId,
          state: this.operationalState,
          market,
          message: msg,
        };
      } finally {
        this.startInFlightPromise = null;
      }
    })();

    this.startInFlightPromise = runPromise;
    return runPromise;
  }

  private failRunIntoError(ctx: ActiveRunContext, reason: string): void {
    this.runSeq += 1;
    try {
      if (!ctx.signal.aborted) {
        this.abortController?.abort();
      }
    } catch {
      // ignore
    }
    this.abortController = null;
    this.operationalState = 'ERROR';
    this.lastError = reason;
    this.stopCause = 'INTERNAL_ERROR';
    this.recordTransition('ERRO_OCORRIDO', reason, ctx.executionId);
    this.onStateChanged();
  }

  pause(
    hooks: StopOrPauseHooks,
    reason = 'Pausado manualmente pelo utilizador.',
    stopCause: ExecutionStopCause = 'USER_PAUSE',
  ): ExecutionControlNotice {
    const market = this.selectedMarket;
    const motor = this.getActiveMotor();

    if (this.operationalState === 'PAUSED') {
      return {
        outcome: 'PAUSED',
        idempotent: true,
        executionId: this.executionId,
        state: 'PAUSED',
        market,
        message: `Motor ${motor} (${market}) já se encontra pausado.`,
      };
    }

    if (this.operationalState === 'STOPPED' || this.operationalState === 'ERROR') {
      return {
        outcome: 'STOPPED',
        idempotent: true,
        executionId: this.executionId,
        state: this.operationalState,
        market,
        message: `Motor ${motor} (${market}) encontra-se parado.`,
      };
    }

    this.operationalState = 'PAUSING';
    this.recordTransition('PEDIDO_RECEBIDO', `Pedido para pausar ${market} (${motor}): ${reason}`);
    this.onStateChanged();

    this.runSeq += 1;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }

    hooks.onDisarmEngine(market, reason);

    this.operationalState = 'PAUSED';
    this.lastError = null;
    this.stopCause = stopCause;
    this.recordTransition('PAUSA_CONFIRMADA', `${reason} Posições abertas permanecem preservadas.`);
    this.onStateChanged();

    return {
      outcome: 'PAUSED',
      idempotent: false,
      executionId: this.executionId,
      state: 'PAUSED',
      market,
      message: `${reason} Contexto preservado sem fechar posições abertas.`,
    };
  }

  stop(
    hooks: StopOrPauseHooks,
    reason = 'Parado manualmente pelo utilizador.',
    options?: {
      openOperationsCount?: number;
      asAutoStop?: boolean;
      stopError?: string | null;
      stopCause?: ExecutionStopCause;
    },
  ): ExecutionControlNotice {
    const market = this.selectedMarket;
    const motor = this.getActiveMotor();

    if (this.operationalState === 'STOPPED' && !this.emergencyActive && !options?.asAutoStop) {
      return {
        outcome: 'STOPPED',
        idempotent: true,
        executionId: this.executionId,
        state: 'STOPPED',
        market,
        message: `Motor ${motor} (${market}) já está parado.`,
      };
    }

    this.operationalState = 'STOPPING';
    this.recordTransition('PEDIDO_RECEBIDO', `Pedido de paragem para ${market} (${motor}): ${reason}`);
    this.onStateChanged();

    this.runSeq += 1;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }

    hooks.onDisarmEngine(market, reason);

    this.operationalState = 'STOPPED';
    this.emergencyActive = false;
    this.lastError = options?.stopError ?? (options?.asAutoStop ? reason : null);
    this.stopCause = options?.stopCause ?? (options?.stopError ? 'INTERNAL_ERROR' : 'USER_STOP');
    const openCount = options?.openOperationsCount ?? 0;
    const openSuffix =
      openCount > 0
        ? ` ${openCount} operação(ões) aberta(s) permanecem acompanhadas na corretora.`
        : '';

    this.recordTransition('PARAGEM_CONFIRMADA', `${reason}${openSuffix}`);
    this.onStateChanged();

    return {
      outcome: 'STOPPED',
      idempotent: false,
      executionId: this.executionId,
      state: 'STOPPED',
      market,
      message: `${reason}${openSuffix}`,
    };
  }

  emergencyStop(
    hooks: StopOrPauseHooks,
    openOperationsCount: number,
    brokerCancelSummary: string,
  ): ExecutionControlNotice {
    const market = this.selectedMarket;
    const motor = this.getActiveMotor();

    this.operationalState = 'STOPPING';
    this.emergencyActive = true;
    this.recordTransition(
      'PEDIDO_RECEBIDO',
      `EMERGÊNCIA acionada para ${market} (${motor}). A bloquear novas ordens imediatamente.`,
    );

    this.runSeq += 1;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }

    hooks.onDisarmEngine(market, 'Paragem de emergência acionada.');

    const openMsg =
      openOperationsCount > 0
        ? `${openOperationsCount} posição(ões) aberta(s) permanecem na corretora (${brokerCancelSummary}).`
        : 'Nenhuma posição aberta na corretora.';
    const finalMsg = `Paragem de emergência ativada. Novas ordens bloqueadas. ${openMsg}`;

    this.operationalState = 'STOPPED';
    this.lastError = finalMsg;
    this.stopCause = 'EMERGENCY_STOP';
    this.recordTransition('EMERGENCIA_ATIVADA', finalMsg);
    this.onStateChanged();

    return {
      outcome: 'EMERGENCY_STOP',
      idempotent: false,
      executionId: this.executionId,
      state: 'STOPPED',
      market,
      message: finalMsg,
    };
  }

  transitionToError(
    reason: string,
    hooks: StopOrPauseHooks,
    stopCause: ExecutionStopCause = 'INTERNAL_ERROR',
  ): void {
    const market = this.selectedMarket;
    this.runSeq += 1;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }
    hooks.onDisarmEngine(market, reason);
    this.operationalState = 'ERROR';
    this.lastError = reason;
    this.stopCause = stopCause;
    this.recordTransition('ERRO_OCORRIDO', reason);
    this.onStateChanged();
  }

  handleBrokerDisconnected(hooks: StopOrPauseHooks, reason: string): void {
    if (this.operationalState === 'RUNNING' || this.operationalState === 'STARTING') {
      this.pause(hooks, reason, 'CONNECTION_LOSS');
      return;
    }
    this.recordTransition('ERRO_OCORRIDO', reason);
    this.onStateChanged();
  }

  handleBrokerReconnected(detail: string): void {
    this.recordTransition('RECONEXAO_REALIZADA', detail);
    this.onStateChanged();
  }

  getSnapshot(params: {
    openTradesCount: number;
    openForexPositionsCount: number;
    brokerConnectionStatus: ConnectionStatus;
  }): ExecutionManagerSnapshot {
    return {
      selectedMarket: this.selectedMarket,
      activeMotor: this.getActiveMotor(),
      operationalState: this.operationalState,
      executionId: this.executionId,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      lastError: this.lastError,
      stopCause: this.stopCause,
      emergencyActive: this.emergencyActive,
      openTradesCount: params.openTradesCount,
      openForexPositionsCount: params.openForexPositionsCount,
      openOperationsCount: params.openTradesCount + params.openForexPositionsCount,
      brokerConnectionStatus: params.brokerConnectionStatus,
      stateVersion: this.stateVersion,
      transitions: this.transitions.slice(0, 40),
    };
  }
}
