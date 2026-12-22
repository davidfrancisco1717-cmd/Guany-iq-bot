export type BrokerId =
  | 'IQ_OPTION'
  | 'EXNOVA'
  | 'POLARIUM'
  | 'QUOTEX'
  | 'BULLEX'
  | 'POCKET_OPTION'
  | 'DERIV';
export type AccountMode = 'PRACTICE' | 'REAL' | 'TOURNAMENT';
export type MarketType = 'BINARY' | 'FOREX';
export type TradingEngineMode = MarketType;
export type ConnectionStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';
export type BotStatus = 'STOPPED' | 'RUNNING' | 'PAUSED' | 'EMERGENCY_STOP';
export type CentralExecutionState =
  | 'STOPPED'
  | 'STARTING'
  | 'RUNNING'
  | 'PAUSING'
  | 'PAUSED'
  | 'STOPPING'
  | 'ERROR';
export type ExecutionMotorName = 'A Lógica do Preço' | 'SMC & Wyckoff';
export type ExecutionTransitionEventName =
  | 'PEDIDO_RECEBIDO'
  | 'MERCADO_SELECIONADO'
  | 'MOTOR_SELECIONADO'
  | 'INICIALIZACAO_INICIADA'
  | 'INICIALIZACAO_CONFIRMADA'
  | 'PAUSA_CONFIRMADA'
  | 'PARAGEM_CONFIRMADA'
  | 'EMERGENCIA_ATIVADA'
  | 'ERRO_OCORRIDO'
  | 'RECONEXAO_REALIZADA';

export interface ExecutionTransitionLog {
  id: string;
  executionId: string | null;
  timestamp: number;
  market: MarketType;
  motor: ExecutionMotorName;
  state: CentralExecutionState;
  event: ExecutionTransitionEventName;
  detail: string;
}

export type ExecutionStopCause =
  | 'USER_STOP'
  | 'USER_PAUSE'
  | 'TAKE_PROFIT'
  | 'STOP_LOSS'
  | 'CONSECUTIVE_LOSSES'
  | 'MAX_TRADES'
  | 'CONNECTION_LOSS'
  | 'FINANCIAL_DATA_INVALID'
  | 'INTERNAL_ERROR'
  | 'BROKER_ERROR'
  | 'EMERGENCY_STOP';

export interface ExecutionManagerSnapshot {
  selectedMarket: MarketType;
  activeMotor: ExecutionMotorName;
  operationalState: CentralExecutionState;
  executionId: string | null;
  startedAt: number | null;
  updatedAt: number;
  lastError: string | null;
  stopCause?: ExecutionStopCause | null;
  emergencyActive: boolean;
  openTradesCount: number;
  openForexPositionsCount: number;
  openOperationsCount: number;
  brokerConnectionStatus: ConnectionStatus;
  stateVersion: number;
  transitions: ExecutionTransitionLog[];
}

export interface ExecutionControlNotice {
  outcome:
    | 'STARTED'
    | 'ALREADY_RUNNING'
    | 'PAUSED'
    | 'STOPPED'
    | 'EMERGENCY_STOP'
    | 'MARKET_SELECTED'
    | 'ERROR';
  idempotent: boolean;
  executionId: string | null;
  state: CentralExecutionState;
  market: MarketType;
  message: string;
}
export type TradeDirection = 'CALL' | 'PUT';
export type ForexDirection = 'BUY' | 'SELL';
export type TradeStatus = 'PENDING' | 'OPEN' | 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'UNKNOWN';
export type TradeExecutionState =
  | 'ANALISANDO'
  | 'AGUARDANDO_ENVIO'
  | 'ORDEM_ENVIADA'
  | 'AGUARDANDO_CONFIRMACAO'
  | 'ACEITE_PELA_CORRETORA'
  | 'OPERACAO_EM_ANDAMENTO'
  | 'RESULTADO_PENDENTE'
  | 'FINALIZADA'
  | 'REJEITADA'
  | 'ESTADO_DESCONHECIDO';
export type ForexPositionStatus =
  | 'OPEN'
  | 'CLOSED_TP'
  | 'CLOSED_SL'
  | 'CLOSED_MANUAL'
  | 'CLOSED_AUTO'
  | 'REJECTED';

export interface BrokerBalance {
  id: number;
  type: number; // 1 = REAL, 2 = TOURNAMENT, 4 = PRACTICE
  mode: AccountMode;
  amount: number;
  currency: string;
  tournamentId?: number | null;
  tournamentName?: string | null;
  label?: string;
}

export type AssetAvailabilityStatus = 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN';
export type BlockedOperationStage = 'PRE_ANALYSIS' | 'PRE_ORDER' | 'BROKER_REJECTED';
export type RejectionCategory =
  | 'ASSET_UNAVAILABLE'
  | 'ASSET_CLOSED'
  | 'ASSET_SUSPENDED'
  | 'UNSUPPORTED_EXPIRATION'
  | 'ENTRY_WINDOW_EXPIRED'
  | 'DEADTIME_ACTIVE'
  | 'ENGINE_ALREADY_RUNNING'
  | 'INVALID_AMOUNT'
  | 'INSUFFICIENT_BALANCE'
  | 'SESSION_DISCONNECTED'
  | 'COMMUNICATION_ERROR'
  | 'BROKER_REJECTED';

export type AssetSelectionMode = 'MANUAL' | 'AUTO';
export type StrategyId =
  | 'AUTO'
  | 'PRICE_ACTION'
  | 'MHI'
  | 'PRIMEIRO_REGISTO'
  | 'DUPLA_POSICAO'
  | 'VELA_DE_COMANDO'
  | 'FINAL_DE_TAXA'
  | 'ANTI_LOSS_FLOW'
  | 'TERCEIRA_VELA'
  | 'CONEXAO_LOTES'
  | 'CONTEXTO_GRAFICO'
  | 'TRAVAMENTO_PAVIO'
  | 'VELAS_DE_FORCA'
  | 'REGIOES_DEFESA'
  | 'ESPACO_LIVRE'
  | 'DETECTOR_FRAQUEZA'
  | 'PADROES_REPETITIVOS'
  | 'LOGICA_DO_PRECO'
  | 'SMC_ESTRUTURA_LIQUIDEZ'
  | 'ROMPIMENTO_RETESTE'
  | 'TENDENCIA_CONFIRMACAO'
  | 'WYCKOFF'
  | 'PULLBACK'
  | 'SUPORTE_RESISTENCIA';
export type ConcreteStrategyId = Exclude<StrategyId, 'AUTO'>;

/**
 * Os únicos 5 motores principais do GUANY IQ BOT.
 * Os demais módulos permanecem preservados como recursos auxiliares de análise/conhecimento.
 */
export type PrimaryStrategyId =
  | 'SUPORTE_RESISTENCIA'
  | 'LOGICA_DO_PRECO'
  | 'PULLBACK'
  | 'VELAS_DE_FORCA'
  | 'DETECTOR_FRAQUEZA';

export const PRIMARY_STRATEGY_IDS: readonly PrimaryStrategyId[] = [
  'SUPORTE_RESISTENCIA',
  'LOGICA_DO_PRECO',
  'PULLBACK',
  'VELAS_DE_FORCA',
  'DETECTOR_FRAQUEZA',
] as const;

export const PRIMARY_STRATEGY_LABELS: Record<PrimaryStrategyId, string> = {
  SUPORTE_RESISTENCIA: 'Suporte e Resistência',
  LOGICA_DO_PRECO: 'A Lógica do Preço',
  PULLBACK: 'Pullback',
  VELAS_DE_FORCA: 'Velas de Força',
  DETECTOR_FRAQUEZA: 'Detector de Fraqueza',
};

/**
 * Módulos auxiliares preservados (não executam nem aparecem como estratégias principais independentes).
 */
export const AUXILIARY_MODULE_IDS: readonly ConcreteStrategyId[] = [
  'MHI',
  'PRIMEIRO_REGISTO',
  'DUPLA_POSICAO',
  'VELA_DE_COMANDO',
  'FINAL_DE_TAXA',
  'ANTI_LOSS_FLOW',
  'TERCEIRA_VELA',
  'CONEXAO_LOTES',
  'CONTEXTO_GRAFICO',
  'TRAVAMENTO_PAVIO',
  'REGIOES_DEFESA',
  'ESPACO_LIVRE',
  'PADROES_REPETITIVOS',
] as const;

/**
 * Organização funcional dos módulos auxiliares em cada estratégia principal.
 * Referência não obrigatória: módulos auxiliares enriquecem o contexto sem bloquear entradas válidas.
 */
export const PRIMARY_STRATEGY_AUXILIARY_MAP: Record<PrimaryStrategyId, readonly string[]> = {
  LOGICA_DO_PRECO: [
    'Vela de Comando',
    'Final de Taxa',
    'Primeiro Registo',
    'Dupla Posição',
    'Continuação na Terceira Vela',
    'Conexão de Lotes',
    'Contexto Geral',
    'Travamento de Pavio',
    'Regiões de Defesa',
    'Espaço Livre',
    'Padrões Repetitivos',
    'MHI',
    'Anti Loss Flow',
  ],
  SUPORTE_RESISTENCIA: [
    'Regiões de Defesa',
    'Rejeições',
    'Rompimentos',
    'Retestes',
  ],
  PULLBACK: [
    'Continuação na Terceira Vela',
    'Primeiro Registo',
    'Identificação de retrações',
  ],
  VELAS_DE_FORCA: [
    'Vela de Comando',
    'Identificação de impulso',
    'Força compradora e vendedora',
  ],
  DETECTOR_FRAQUEZA: [
    'Travamento de Pavio',
    'Final de Taxa',
    'Perda de força',
    'Sinais de exaustão',
  ],
};

/**
 * Associação histórica para preservar o conhecimento já aprendido em registos antigos
 * sem perder dados nem exibir módulos auxiliares como motores principais independentes.
 */
export const LEGACY_AUXILIARY_TO_PRIMARY_MAP: Partial<Record<ConcreteStrategyId, PrimaryStrategyId>> = {
  PRICE_ACTION: 'LOGICA_DO_PRECO',
  MHI: 'LOGICA_DO_PRECO',
  PRIMEIRO_REGISTO: 'LOGICA_DO_PRECO',
  DUPLA_POSICAO: 'LOGICA_DO_PRECO',
  VELA_DE_COMANDO: 'VELAS_DE_FORCA',
  FINAL_DE_TAXA: 'DETECTOR_FRAQUEZA',
  ANTI_LOSS_FLOW: 'LOGICA_DO_PRECO',
  TERCEIRA_VELA: 'PULLBACK',
  CONEXAO_LOTES: 'LOGICA_DO_PRECO',
  CONTEXTO_GRAFICO: 'LOGICA_DO_PRECO',
  TRAVAMENTO_PAVIO: 'DETECTOR_FRAQUEZA',
  REGIOES_DEFESA: 'SUPORTE_RESISTENCIA',
  ESPACO_LIVRE: 'LOGICA_DO_PRECO',
  PADROES_REPETITIVOS: 'LOGICA_DO_PRECO',
};

export function isPrimaryStrategyId(id: string | null | undefined): id is PrimaryStrategyId {
  return (
    typeof id === 'string' &&
    (PRIMARY_STRATEGY_IDS as readonly string[]).includes(id)
  );
}

export function resolvePrimaryStrategyId(id: string | null | undefined): PrimaryStrategyId | null {
  if (!id) return null;
  if (isPrimaryStrategyId(id)) return id;
  return LEGACY_AUXILIARY_TO_PRIMARY_MAP[id as ConcreteStrategyId] ?? null;
}

export type ExecutionStage =
  | 'SINAL_IDENTIFICADO'
  | 'AGUARDANDO_ENVIO'
  | 'ORDEM_ENVIADA'
  | 'AGUARDANDO_CONFIRMACAO'
  | 'ORDEM_ACEITE'
  | 'OPERACAO_EM_ANDAMENTO'
  | 'RESULTADO_PENDENTE'
  | 'OPERACAO_EXECUTADA'
  | 'ORDEM_REJEITADA'
  | 'ESTADO_DESCONHECIDO';
export type MarketModality = 'turbo' | 'binary' | 'digital' | 'forex';

export interface AssetMarketInfo {
  id: number;
  name: string;
  category: 'FOREX' | 'OTC' | 'CRYPTO' | 'COMMODITIES' | 'INDICES' | 'STOCKS';
  isOpen: boolean;
  payoutPercent: number | null;
  optionType: 'turbo' | 'binary' | 'digital' | 'closed' | 'unknown';
  availabilityStatus: AssetAvailabilityStatus;
  availabilityReason?: string;
  turboOpen?: boolean;
  binaryOpen?: boolean;
  digitalOpen?: boolean;
  turboPayoutPercent?: number | null;
  binaryPayoutPercent?: number | null;
  digitalPayoutPercent?: number | null;
  turboActiveId?: number | null;
  binaryActiveId?: number | null;
  digitalActiveId?: number | null;
  digitalUnderlying?: string | null;
  minAmount?: number | null;
  maxAmount?: number | null;
  turboMinAmount?: number | null;
  turboMaxAmount?: number | null;
  binaryMinAmount?: number | null;
  binaryMaxAmount?: number | null;
  deadtimeSeconds?: number | null;
  turboDeadtimeSeconds?: number | null;
  binaryDeadtimeSeconds?: number | null;
  turboStatus?: 'OPEN' | 'CLOSED' | 'SUSPENDED' | 'UNKNOWN';
  binaryStatus?: 'OPEN' | 'CLOSED' | 'SUSPENDED' | 'UNKNOWN';
  digitalStatus?: 'OPEN' | 'CLOSED' | 'SUSPENDED' | 'UNKNOWN';
  supportedExpirations?: number[];
  turboSupportedExpirations?: number[];
  binarySupportedExpirations?: number[];
  digitalSupportedExpirations?: number[];
  supportedModalities?: MarketModality[];
  otc?: boolean;
  scheduleOpenNow?: boolean;
  isListed?: boolean;
  purchasableNow?: boolean;
  cooldownUntil?: number | null;
  lastRejectionReason?: string | null;
  binarySupported?: boolean;
  cfdSupported?: boolean;
  cfdAvailabilityStatus?: AssetAvailabilityStatus;
  cfdReason?: string;
  cfdAvailableLeverages?: number[];
  cfdMinAmount?: number | null;
  lastCheckedAt?: number;
}

export interface BlockedOperationRecord {
  id: string;
  asset: string;
  direction: TradeDirection | 'AGUARDAR' | null;
  amount: number;
  durationMinutes: number;
  accountMode: AccountMode;
  stage: BlockedOperationStage;
  availabilityStatus: AssetAvailabilityStatus;
  reason: string;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  createdAt: number;
}

export interface Candle {
  id?: number;
  from: number; // unix seconds
  to: number;
  open: number;
  close: number;
  min: number; // low
  max: number; // high
  volume: number;
}

export interface MovingAveragesItemSnapshot {
  value: number;
  direction: 'ALTA' | 'BAIXA' | 'LATERAL';
  slope: number;
}

export interface MovingAveragesSnapshot {
  ema9: MovingAveragesItemSnapshot;
  ema21: MovingAveragesItemSnapshot;
  ema50: MovingAveragesItemSnapshot;
  ema100: MovingAveragesItemSnapshot;
  ema200: MovingAveragesItemSnapshot;
  sma20: MovingAveragesItemSnapshot;
  dominantTrend: 'ALTA' | 'BAIXA' | 'LATERAL';
  alignment: 'ALINHADO_ALTA' | 'ALINHADO_BAIXA' | 'MISTO' | 'LATERAL';
  lastCrossover: string;
  slopeStatus: 'POSITIVA' | 'NEGATIVA' | 'NEUTRA';
  state: 'ALTA' | 'BAIXA' | 'LATERAL';
}

export interface IndicatorSnapshot {
  ema9?: number;
  ema21?: number;
  rsi14?: number;
  macdLine?: number;
  macdSignal?: number;
  macdHistogram?: number;
  bbUpper?: number;
  bbMiddle?: number;
  bbLower?: number;
  bbBandwidthPercent?: number;
  atr14: number;
  supportLevel: number;
  resistanceLevel: number;
  trend: 'ALTA' | 'BAIXA' | 'LATERAL';
  structure: string;
  volatilityState: 'IDEAL' | 'BAIXA' | 'EXTREMA';
  movingAverages?: MovingAveragesSnapshot;
}

export interface OrderBlockZone {
  type: 'BULLISH_OB' | 'BEARISH_OB';
  high: number;
  low: number;
  candleTime: number;
  mitigated: boolean;
  displacementAtr: number;
}

export interface FairValueGapZone {
  type: 'BULLISH_FVG' | 'BEARISH_FVG';
  top: number;
  bottom: number;
  candleTime: number;
  mitigated: boolean;
}

export interface LiquidityPool {
  type: 'BSL' | 'SSL' | 'EQH' | 'EQL';
  price: number;
  touches: number;
  swept: boolean;
  rejectedAfterSweep: boolean;
}

export interface PriceZone {
  kind: 'SUPPORT' | 'RESISTANCE' | 'DEMAND' | 'SUPPLY';
  high: number;
  low: number;
  midpoint: number;
  touches: number;
  lastReactionTime: number;
  rejectionsCount?: number;
  confirmedBreakoutsCount?: number;
  falseBreakoutsCount?: number;
  minBarsBetweenTests?: number;
  strengthScore?: number; // 0-100 historical zone strength
}

export interface CandlePatternInfo {
  name: string;
  bias: 'ALTA' | 'BAIXA' | 'NEUTRO';
  bodyPercent: number;
  upperWickPercent: number;
  lowerWickPercent: number;
  momentumNote: string;
}

export interface DecisionCheckItem {
  step: number;
  question: string;
  answer: string;
  passed: boolean;
}

export type WyckoffPhase =
  | 'ACUMULACAO'
  | 'DISTRIBUICAO'
  | 'TENDENCIA_MARKUP'
  | 'TENDENCIA_MARKDOWN'
  | 'INDEFINIDO';

export type WyckoffEvent = 'SPRING' | 'UPTHRUST' | 'SOS' | 'SOW' | 'TEST' | 'NENHUM';

export interface WyckoffSnapshot {
  phase: WyckoffPhase;
  phaseLabel: string;
  event: WyckoffEvent;
  eventLabel: string;
  rangeHigh: number | null;
  rangeLow: number | null;
  bias: 'ALTA' | 'BAIXA' | 'NEUTRO';
  volumeConfirmed: boolean;
  summary: string;
}

export type MhiCandleType = 'VERDE' | 'VERMELHA' | 'NEUTRA' | 'ALTA' | 'BAIXA' | 'INDECISAO';
export type MhiAnalysisState = 'ANALISANDO' | 'OPORTUNIDADE' | 'BLOQUEADO' | 'AGUARDAR';

export interface MhiCycleCandle {
  index: 1 | 2 | 3;
  from: number;
  to: number;
  open: number;
  close: number;
  max?: number;
  min?: number;
  color: 'VERDE' | 'VERMELHA' | 'NEUTRA';
  type: MhiCandleType;
  bodyPercent: number;
}

export interface MhiSnapshot {
  state: MhiAnalysisState;
  stateLabel: string;
  timeframeSeconds: number;
  timeframeLabel: string;
  cycleStartSec: number;
  cycleEndSec: number;
  cycleLabel: string;
  quadrantLabel?: string;
  concludedQuadrantStartSec?: number;
  concludedQuadrantEndSec?: number;
  nextQuadrantStartSec?: number;
  candlesPerCycle: number;
  candlesInCycle: MhiCycleCandle[];
  referenceCandles?: MhiCycleCandle[];
  greenCount?: number;
  redCount?: number;
  neutralCount?: number;
  minorityColor?: 'VERDE' | 'VERMELHA' | 'NEUTRA' | 'NENHUMA';
  sequenceTag: string | null; // e.g. 'VVV', 'BBB', 'VVB', 'BBV'
  sequenceLabel: string; // e.g. 'VERDE · VERMELHA · VERMELHA'
  alternationType: 'PREDOMINANCIA' | 'ALTERNANCIA' | 'UNANIMIDADE' | 'INDECISAO' | 'INCOMPLETO';
  alternationLabel: string;
  indecisionCount: number;
  direction: TradeDirection | 'AGUARDAR';
  entryWindowOpen: boolean;
  entryWindowRemainingSec: number;
  validationResult: string;
  confidenceScore: number;
  valid: boolean;
  reason: string;
  executedQuadrant?: boolean;
}

export interface MhiPerformanceBucket {
  key: string;
  opportunities: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
}

export interface MhiStats {
  opportunitiesIdentified: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
  byAsset: MhiPerformanceBucket[];
  byMarketCategory?: MhiPerformanceBucket[];
  byExpiration?: MhiPerformanceBucket[];
  byTimeframe: MhiPerformanceBucket[];
  bySequence: MhiPerformanceBucket[];
}

export interface StrategyCandidateResult {
  strategyId: ConcreteStrategyId;
  strategyName: string;
  direction: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  valid: boolean;
  identification: string;
  confirmation: string;
  entryCriteria: string;
  invalidationCriteria: string;
  riskNote: string;
  reason: string;
  confirmCount: number;
  expirationCompatible?: boolean;
  suggestedDurationMinutes?: number;
}

export type PriceActionSignal = 'CALL' | 'PUT' | 'HOLD';

export type PriceActionTriggerGroup =
  | 'REJEICAO'
  | 'VELA_DE_COMANDO'
  | 'ROMPIMENTO_CONTINUIDADE'
  | 'NENHUM';

export type PriceActionCandleClassification =
  | 'ALTA'
  | 'BAIXA'
  | 'DOJI'
  | 'COMANDO'
  | 'REJEICAO'
  | 'FORCA'
  | 'EXAUSTAO'
  | 'NEUTRO';

export interface PriceActionCandleAnalysis {
  candleTime: number;
  isClosed: boolean;
  formingCandleExcluded: boolean;
  ohlcValid: boolean;
  direction: 'ALTA' | 'BAIXA' | 'NEUTRO';
  classification: PriceActionCandleClassification;
  bodySize: number;
  totalRange: number;
  upperWickSize: number;
  lowerWickSize: number;
  bodyToRangeRatio: number; // 0..1
  upperWickPercent: number;
  lowerWickPercent: number;
  isDoji: boolean;
  isCommandCandle: boolean;
  isRejectionCandle: boolean;
  isStrengthCandle: boolean;
  isExhaustionCandle: boolean;
  isGiantCandle: boolean;
  sequencePattern: string;
}

export interface PriceActionZoneSummary {
  kind: PriceZone['kind'];
  low: number;
  high: number;
  midpoint: number;
  touches: number;
  rejectionsCount: number;
  confirmedBreakoutsCount: number;
  falseBreakoutsCount: number;
  historicalStrength: number; // 0..100
  distanceFromPriceAtr: number;
  label: string;
}

export interface PriceActionScoreBreakdown {
  zoneQuality: number; // 0..20
  candleConfirmation: number; // 0..20
  marketStructure: number; // 0..20
  trendContext: number; // 0..15
  riskAndRoom: number; // 0..15
  internalModulesConfluence: number; // 0..10
  totalTechnicalQuality: number; // 0..100
  isProbabilityEstimate: false;
  validatedWinRateEstimatePercent: number | null;
  sampleSize: number;
}

export interface PriceActionModuleReport {
  decision: PriceActionSignal;
  approved: boolean;
  triggerGroup: PriceActionTriggerGroup;
  patternIdentified: string;
  zoneAnalyzed: string;
  analyzedZoneDetail: PriceActionZoneSummary | null;
  proposedDirection: PriceActionSignal;
  technicalQualityScore: number; // 0..100 (NOT probability)
  scoreBreakdown: PriceActionScoreBreakdown;
  candleStateLabel: string;
  candleAnalysis: PriceActionCandleAnalysis;
  timeframeLabel: string;
  timeframeSeconds: number;
  configuredExpirationMinutes: number;
  expirationCompatible: boolean;
  marketFilterPassed: boolean;
  holdReason: string | null;
  technicalReason: string;
  otherModulesConfirmations: string[];
  analysisDataUsed: {
    candlesAnalyzed: number;
    closedCandlesOnly: boolean;
    formingCandleExcluded: boolean;
    atr14: number;
    adaptiveZoneTolerance: number;
    decimalPrecision: number;
    marketCondition: string;
    activeZonesCount: number;
  };
}

export interface PriceActionSnapshot {
  marketState: 'TENDÊNCIA DE ALTA' | 'TENDÊNCIA DE BAIXA' | 'CONSOLIDAÇÃO' | 'REVERSÃO PROVÁVEL';
  structureTag: 'HH/HL' | 'LH/LL' | 'LATERAL' | 'TRANSIÇÃO';
  bosDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  chochDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  legNature: 'IMPULSIVO' | 'CORRETIVO' | 'EQUILÍBRIO';
  buyerSellerBalance: string;
  premiumDiscountZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILÍBRIO';
  rangePositionPercent: number; // 0 (low) to 100 (high)
  trendlineState: 'LTA ATIVA' | 'LTB ATIVA' | 'SEM LINHA CLARA';
  liquiditySweepDetected: 'BSL_SWEEP' | 'SSL_SWEEP' | 'NENHUM';
  fakeoutDetected: boolean;
  retestDetected: boolean;
  nearestBSL: number | null;
  nearestSSL: number | null;
  orderBlocks: OrderBlockZone[];
  fairValueGaps: FairValueGapZone[];
  liquidityPools: LiquidityPool[];
  keyZones: PriceZone[];
  candleReading: CandlePatternInfo;
  decisionChecks: DecisionCheckItem[];
  explanation: {
    whatPriceIsDoing: string;
    currentStructure: string;
    liquidityLocation: string;
    testedZone: string;
    identifiedConfirmation: string;
    decisionSummary: string;
  };
  moduleReport?: PriceActionModuleReport;
}

export interface ConfidenceBreakdownItem {
  criterion: string;
  weight: number;
  passed: boolean;
  detail: string;
}

export type CommandCandleStrength =
  | 'VELA_FRACA'
  | 'VELA_MODERADA'
  | 'VELA_FORTE'
  | 'VELA_DE_COMANDO';

export type CommandCandleModel =
  | 'MODELO_A_CONTINUACAO'
  | 'MODELO_B_RETESTE'
  | 'MODELO_C_REVERSAO'
  | 'NENHUM';

export interface CommandCandleThresholds {
  lookbackCandles: number; // 10 to 20 candles
  minBodyPercentCommand: number; // e.g., 70 (%)
  maxOpposingWickPercent: number; // e.g., 18 (%)
  minClosePositionCallPercent: number; // e.g., 80 (%)
  maxClosePositionPutPercent: number; // e.g., 20 (%)
  minBodyExpansionMultiplier: number; // e.g., 1.35x avg body
  maxAnomalyMultiplier: number; // e.g., 3.2x avg body (avoid extreme exhaustion spike)
}

export interface CommandCandleMetrics {
  candleTime: number;
  direction: 'ALTA' | 'BAIXA' | 'NEUTRO';
  bodySize: number;
  totalRange: number;
  bodyPercent: number;
  upperWickSize: number;
  upperWickPercent: number;
  lowerWickSize: number;
  lowerWickPercent: number;
  closePositionPercent: number;
  avgBodyLookback: number;
  bodyVsLookbackRatio: number;
  volumeAvailable: boolean;
  volume: number;
  volumeRatio: number | null;
  strengthClass: CommandCandleStrength;
  strengthLabel: string;
}

export interface CommandCandleAnalysis {
  currentCandleState: string;
  identifiedDirection: TradeDirection | 'NEUTRO';
  commandCandleDetected: boolean;
  commandCandleIndexOffset: number; // 0 = current candle, 1..4 = recent closed candle
  metrics: CommandCandleMetrics;
  marketContextSummary: string;
  operationModel: CommandCandleModel;
  operationModelLabel: string;
  presentConfirmations: string[];
  missingConfirmations: string[];
  timeframeAssessment: string;
  expirationCompatible: boolean;
  decision: TradeDirection | 'AGUARDAR';
  confidenceContribution: number; // 0-100 verifiable score
  explanation: string;
}

export type MarketCycleType =
  | 'TENDENCIAL_ALTA'
  | 'TENDENCIAL_BAIXA'
  | 'CORRECAO_TENDENCIA_ALTA'
  | 'CORRECAO_TENDENCIA_BAIXA'
  | 'CORRECAO_LATERAL'
  | 'CONSOLIDADO'
  | 'ACUMULADO_DOJI';

export type ThirdCandleLotState =
  | 'A AGUARDAR PRIMEIRO REGISTO'
  | 'PRIMEIRO REGISTO IDENTIFICADO'
  | 'A AGUARDAR SEGUNDA VELA'
  | 'NOVA ALTA/BAIXA CONFIRMADA'
  | 'A VERIFICAR CONEXÃO DE LOTES'
  | 'A VERIFICAR DEFESAS'
  | 'A AGUARDAR REJEIÇÃO'
  | 'TERCEIRA VELA VALIDADA'
  | 'ENTRADA AUTORIZADA'
  | 'OPORTUNIDADE REJEITADA'
  | 'JANELA EXPIRADA';

export interface ThirdCandleLotAnalysis {
  state: ThirdCandleLotState;
  firstRecordLevel: number | null;
  firstRecordCandleTime: number | null;
  secondCandleConfirmed: boolean;
  lotConnectionValidated: boolean;
  lotZoneDescription: string;
  defenseDistanceAtr: number;
  spaceToDefenseOk: boolean;
  rejectionValid: boolean;
  closedPriceDetected: boolean;
  doubleOrTriplePosition: boolean;
  scoreContribution: number;
  authorized: boolean;
  reason: string;
}

export type ChartContextWickTrapState =
  | 'A ANALISAR CONTEXTO GERAL'
  | 'CONTEXTO COMPRADOR'
  | 'CONTEXTO VENDEDOR'
  | 'MERCADO INDEFINIDO'
  | 'A ANALISAR REGIÕES IMPORTANTES'
  | 'PERDA DE FORÇA COMPRADORA'
  | 'PERDA DE FORÇA VENDEDORA'
  | 'TRAVAMENTO SUPERIOR IDENTIFICADO'
  | 'TRAVAMENTO INFERIOR IDENTIFICADO'
  | 'A AGUARDAR CONFIRMAÇÃO'
  | 'CONTEXTO CONFIRMADO'
  | 'OPORTUNIDADE REJEITADA';

export interface ChartContextWickTrapAnalysis {
  state: ChartContextWickTrapState;
  marketStructure: 'TOPOS_E_FUNDOS_ASCENDENTES' | 'TOPOS_E_FUNDOS_DESCENDENTES' | 'LATERALIZACAO' | 'INDEFINIDO';
  dominantForce: 'COMPRADORES' | 'VENDEDORES' | 'INDEFINICAO';
  lossOfStrength: 'COMPRADORA' | 'VENDEDORA' | 'NENHUMA';
  wickTrap: 'SUPERIOR' | 'INFERIOR' | 'NENHUM';
  trapLevel: number | null;
  nearestRegionDistanceAtr: number;
  nearestRegionType: 'RESISTENCIA' | 'SUPORTE' | 'PAVIO_RELEVANTE' | 'NENHUMA';
  decision: 'CALL' | 'PUT' | 'HOLD';
  scoreContribution: number;
  authorized: boolean;
  reason: string;
}

export type LotForceDefenseState =
  | 'A IDENTIFICAR LOTES'
  | 'LOTE COMPRADOR IDENTIFICADO'
  | 'LOTE VENDEDOR IDENTIFICADO'
  | 'A AGUARDAR CONEXÃO COM LOTE'
  | 'CONEXÃO COM LOTE CONFIRMADA'
  | 'CONEXÃO COM LOTE REJEITADA'
  | 'REGIÃO DE FORÇA IDENTIFICADA'
  | 'DEFESA IDENTIFICADA'
  | 'A MEDIR ESPAÇO LIVRE'
  | 'ESPAÇO AMPLO'
  | 'ESPAÇO MODERADO'
  | 'ESPAÇO REDUZIDO'
  | 'SEM ESPAÇO LIVRE'
  | 'FRAQUEZA IDENTIFICADA'
  | 'PADRÃO REPETITIVO IDENTIFICADO'
  | 'OPORTUNIDADE AUTORIZADA'
  | 'OPORTUNIDADE REJEITADA';

export type FreeSpaceClassification =
  | 'ESPAÇO AMPLO'
  | 'ESPAÇO MODERADO'
  | 'ESPAÇO REDUZIDO'
  | 'SEM ESPAÇO LIVRE';

export interface LotItem {
  id: string;
  upperLevel: number;
  lowerLevel: number;
  direction: 'COMPRA' | 'VENDA';
  originTime: number;
  originRegion: string;
  testCount: number;
  breakoutsObserved: number;
  rejectionsObserved: number;
  status: 'VALIDO' | 'ENFRAQUECIDO' | 'ROMPIDO' | 'INVALIDADO';
}

export interface StrengthCandleRegion {
  id: string;
  candleTime: number;
  direction: 'ALTA' | 'BAIXA';
  high: number;
  low: number;
  open: number;
  close: number;
  bodyRatio: number;
  testCount: number;
  status: 'VALIDA' | 'TESTADA' | 'ROMPIDA';
}

export interface NextDefenseInfo {
  side: 'DEFESA_VENDEDORA' | 'DEFESA_COMPRADORA';
  price: number;
  distanceAtr: number;
  distancePoints: number;
  defenseType: 'LOTE' | 'VELA_DE_FORCA' | 'TOPO_RELEVANTE' | 'FUNDO_RELEVANTE' | 'ZONA_REJEICAO';
  isValid: boolean;
}

export interface LotForceDefenseAnalysis {
  state: LotForceDefenseState;
  activeLot: LotItem | null;
  lotConnectionConfirmed: boolean;
  strengthRegion: StrengthCandleRegion | null;
  nextDefense: NextDefenseInfo | null;
  freeSpace: FreeSpaceClassification;
  freeSpaceAtr: number;
  movementWeakness: 'COMPRADORA' | 'VENDEDORA' | 'NENHUMA';
  repetitivePatternDetected: boolean;
  repetitivePatternNote: string;
  decision: 'CALL' | 'PUT' | 'HOLD';
  scoreContribution: number;
  authorized: boolean;
  reason: string;
}

export type EbookDecisionStage =
  | 'INFORMACAO'
  | 'CONFIRMACAO'
  | 'OPORTUNIDADE'
  | 'ENTRADA'
  | 'AUSENCIA_OPORTUNIDADE';

export interface EbookCandleReading {
  candleTime: number;
  isClosed: boolean;
  open: number;
  close: number;
  max: number;
  min: number;
  bodySize: number;
  totalRange: number;
  upperWickSize: number;
  lowerWickSize: number;
  upperWickPercent: number;
  lowerWickPercent: number;
  bodyPercent: number;
  direction: 'VERDE' | 'VERMELHA' | 'DOJI';
  upperWickMeaning: string;
  lowerWickMeaning: string;
  contextRelation: string;
}

export interface EbookCommandCandleInfo {
  detected: boolean;
  direction: 'ALTA' | 'BAIXA' | 'NENHUM';
  candleTime: number | null;
  domainOpen: number | null;
  domainHigh: number | null;
  domainLow: number | null;
  dividedLot: boolean;
  priceBehavior: 'CONTINUIDADE_NO_DOMINIO' | 'TRAVAMENTO_NO_DOMINIO' | 'AGUARDAR_REACAO' | 'NENHUM';
  breakoutCount: number;
  expired: boolean;
  note: string;
}

export interface EbookFinalRateCandleInfo {
  detected: boolean;
  side: 'COMPRA' | 'VENDA' | 'NENHUM';
  candleTime: number | null;
  openLevel: number | null;
  relevantWickTip: number | null;
  closedInsideDomain: 'COMPRADOR' | 'VENDEDOR' | 'NENHUM';
  nextCandleIsNewPosition: boolean;
  blockedOppositePressureOrDefense: boolean;
  note: string;
}

export interface EbookNovaAltaBaixaInfo {
  classification:
    | 'NOVA_ALTA_FORTE'
    | 'NOVA_ALTA_FRACA'
    | 'NOVA_BAIXA_FORTE'
    | 'NOVA_BAIXA_FRACA'
    | 'NENHUM';
  firstRecordOpen: number | null;
  newExtremeWick: number | null;
  connectedWithDomain: boolean;
  trappedInDefense: boolean;
  insideOppositeCandleDomain: boolean;
  note: string;
}

export interface EbookPeranteLoteInfo {
  classification:
    | 'NOVA_ALTA_PERANTE_LOTE'
    | 'NOVA_BAIXA_PERANTE_LOTE'
    | 'TRAVADO_NO_LOTE'
    | 'NENHUM';
  markedLevel: number | null;
  brokenWithBody: boolean;
  hasRequiredOppositeWick: boolean;
  closedBeyondMarked: boolean;
  strengthLabel: string;
  note: string;
}

export interface EbookDefenseLevel {
  id: string;
  side: 'COMPRADORA' | 'VENDEDORA';
  openPrice: number;
  extremePrice: number;
  candleTime: number;
  breakouts: number; // max 3 breakouts per ebook page 8
  expired: boolean;
  interaction: 'CONEXAO' | 'TRAVAMENTO' | 'ROMPIMENTO' | 'ABAIXO_ACIMA' | 'DISTANTE';
  distanceFromPriceAtr: number;
}

export interface EbookLotSegment {
  id: string;
  kind:
    | 'LOTE_COMPRADOR'
    | 'LOTE_VENDEDOR'
    | 'LOTE_SOLITARIO'
    | 'LOTE_UNICO'
    | 'MICROLOTE';
  side: 'COMPRA' | 'VENDA';
  startTime: number;
  endTime: number;
  candleCount: number;
  openLevel: number;
  closeLevel: number;
  highLevel: number;
  lowLevel: number;
  divisionBy: 'VELA_DE_COMANDO' | 'FINAL_DE_TAXA' | 'NENHUM';
  closedBy: 'REVERSAO' | 'FINAL_DE_TAXA' | 'VELA_DE_COMANDO' | 'ATIVO';
  priceRelation: 'CONEXAO' | 'TRAVAMENTO' | 'ROMPIMENTO' | 'DENTRO_DOMINIO' | 'FORA_DOMINIO';
}

export interface EbookNewPositionInfo {
  detected: boolean;
  trigger: 'APOS_REVERSAO' | 'APOS_DIVISAO_LOTE' | 'APOS_ROMPIMENTO_LOTE' | 'NENHUM';
  openLevel: number | null;
  highLevel: number | null;
  lowLevel: number | null;
  closedOutsideLot: boolean;
  note: string;
}

export interface EbookMultiPositionInfo {
  detected: boolean;
  classification: string;
  secondWickHigh: number | null;
  secondWickLow: number | null;
  brokeDefense: boolean;
  connectedWithLot: boolean;
  pendingLiquidityAligned: boolean;
  note: string;
}

export interface EbookPressureInfo {
  altaDetected: boolean;
  baixaDetected: boolean;
  novaAltaDetected: boolean;
  novaBaixaDetected: boolean;
  indecisionByConflictOrTrap: boolean;
  brokeDomainOrDefense: boolean;
  trappedOnPreviousPosition: boolean;
  summary: string;
}

export interface EbookStrengthCandleInfo {
  detected: boolean;
  kind:
    | 'FORCA_COMPRADORA'
    | 'FORCA_VENDEDORA'
    | 'APOS_DUPLA_POSICAO'
    | 'APOS_ROMPIMENTO_LOTE'
    | 'ENGOLFO_REVERSAO'
    | 'NENHUM';
  closedBeyondRelevantPosition: boolean;
  continuationConfirmed: boolean;
  nearOppositeStrengthTrap: boolean;
  note: string;
}

export interface EbookDeinstallTransferInfo {
  deinstallationDetected: boolean;
  deinstallationLocation: 'TOPO' | 'FUNDO' | 'NENHUM';
  deinstallationBias: 'COMPRA' | 'VENDA' | 'NENHUM';
  deinstallationNote: string;
  transferDetected: boolean;
  transferDirection: 'COMPRADORA' | 'VENDEDORA' | 'NENHUM';
  transferConfluences: string[];
  transferNote: string;
}

export interface PendingWickLiquidityItem {
  side: 'COMPRA_PAVIO_SUP' | 'VENDA_PAVIO_INF';
  price: number;
  candleTime: number;
  rank: 1 | 2;
  closedByPrice: boolean;
  newBehaviorAfterClose: boolean;
  distanceAtr: number;
}

export type FirstRecordScenario = 'REVERSAO_COM_PAVIO' | 'REVERSAO_SEM_PAVIO' | 'NENHUM';
export type FirstRecordState = 'EM_FORMACAO' | 'CONFIRMADO' | 'TESTADO' | 'ROMPIDO';
export type FirstRecordDirection = 'COMPRA' | 'VENDA' | 'NENHUM';

export interface FirstRecordItem {
  id: string;
  direction: 'COMPRA' | 'VENDA';
  scenario: 'REVERSAO_COM_PAVIO' | 'REVERSAO_SEM_PAVIO';
  state: FirstRecordState;
  confirmed: boolean;
  openPrice: number;
  regionLow: number;
  regionHigh: number;
  formationCandleTime: number;
  wickCandleTime: number | null;
  candlesSinceFormation: number;
}

export interface FirstRecordReturnAnalysis {
  movedAway: boolean;
  returnedToRegion: boolean;
  returnMoveDirection: 'MOVIMENTO_COMPRADOR' | 'MOVIMENTO_VENDEDOR' | 'MISTO' | 'NENHUM';
  trappedInRegion: boolean;
  defenseDetected: boolean;
  brokenRegion: boolean;
  recoveryOrContinuation: boolean;
  oppositeStrengthLost: boolean;
  simpleTouchOnly: boolean;
  distanceToRegionPrice: number;
  distanceToRegionAtr: number;
  summary: string;
}

export interface FirstRecordSnapshot {
  identified: boolean;
  statusLabel: string;
  activeRecord: FirstRecordItem | null;
  historicalRecords: FirstRecordItem[];
  returnAnalysis: FirstRecordReturnAnalysis;
  directionalPressure: string;
  confluencesFound: string[];
  contradictions: string[];
  decision: TradeDirection | 'AGUARDAR';
  decisionLabel: string;
  decisionReason: string;
}

export interface DoublePositionCandleSummary {
  time: number;
  open: number;
  close: number;
  min: number;
  max: number;
}

export interface DoublePositionDetailSnapshot {
  identified: boolean;
  type: 'COMPRA' | 'VENDA' | 'NENHUM';
  state: 'CONFIRMADO' | 'NAO_CONFIRMADO';
  scenario:
    | 'CONTINUIDADE_ALTA'
    | 'REVERSAO_PARA_PUT'
    | 'CONTINUIDADE_BAIXA'
    | 'REVERSAO_PARA_CALL'
    | 'INDECISAO'
    | 'NENHUM';
  firstCandle: DoublePositionCandleSummary | null;
  secondCandle: DoublePositionCandleSummary | null;
  secondCandleClosedInFirstWick: 'PAVIO_SUPERIOR' | 'PAVIO_INFERIOR' | 'NENHUM';
  upperWickReading: string;
  lowerWickReading: string;
  upperWickExceededFirst: boolean;
  lowerWickExceededFirst: boolean;
  brokeDefense: 'COMPRADORA' | 'VENDEDORA' | 'NENHUM';
  trappedInDefense: 'CORPO' | 'PAVIO' | 'AMBOS' | 'NENHUM';
  buyerInterest: boolean;
  sellerInterest: boolean;
  defenseIdentified: string;
  relevantLiquidity: string;
  confluencesFound: string[];
  contradictions: string[];
  nextCandleReading: string;
  decision: TradeDirection | 'AGUARDAR';
  explanation: string;
}

export interface LogicaDoPrecoSnapshot {
  analyzedClosedCandlesCount: number;
  lastClosedCandleTime: number;
  formingCandleExcluded: boolean;
  marketCycle: MarketCycleType;
  marketCycleLabel: string;
  candleReading: EbookCandleReading;
  commandCandleEbook: EbookCommandCandleInfo;
  finalRateCandle: EbookFinalRateCandleInfo;
  novaAltaBaixa: EbookNovaAltaBaixaInfo;
  peranteLote: EbookPeranteLoteInfo;
  activeLots: EbookLotSegment[];
  microlots: EbookLotSegment[];
  buyerDefenses: EbookDefenseLevel[];
  sellerDefenses: EbookDefenseLevel[];
  newPosition: EbookNewPositionInfo;
  doublePosition: EbookMultiPositionInfo;
  doublePositionDetail: DoublePositionDetailSnapshot;
  triplePosition: EbookMultiPositionInfo;
  pressures: EbookPressureInfo;
  strengthCandle: EbookStrengthCandleInfo;
  deinstallTransfer: EbookDeinstallTransferInfo;
  pendingWickLiquidity: PendingWickLiquidityItem[];
  firstRecord: FirstRecordSnapshot;
  confluencesBull: string[];
  confluencesBear: string[];
  conflicts: string[];
  decisionStage: EbookDecisionStage;
  decision: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  expirationCompatible: boolean;
  timingNote: string;
  explanation: string;
  contextWeaknessExhaustion?: ContextWeaknessExhaustionSnapshot;
}

export type ContextualDecisionClassification =
  | 'CONTEXTO_FAVORAVEL'
  | 'FRAQUEZA_IDENTIFICADA'
  | 'EXAUSTAO_PROVAVEL'
  | 'CONFIRMACAO_IDENTIFICADA'
  | 'ESPAÇO_INSUFICIENTE'
  | 'ESTRUTURA_INVALIDADA'
  | 'NAO_ENTRAR';

export interface ContextWeaknessExhaustionSnapshot {
  classification: ContextualDecisionClassification;
  classificationLabel: string;
  marketCategory: MarketCategory;
  chartContext: {
    trendStructure: 'HH_HL' | 'LH_LL' | 'LATERAL' | 'MISTA';
    dominantMovement: 'ALTA' | 'BAIXA' | 'EQUILIBRIO';
    freeSpaceStatus: 'ESPAÇO_LIVRE' | 'ESPAÇO_INSUFICIENTE' | 'ZONA_PROXIMA';
    freeSpaceRatioAtr: number;
    nearestOpposingZonePrice: number | null;
    isolatedSingleCandleRejected: boolean;
    notes: string[];
  };
  weakness: {
    detected: boolean;
    side: 'COMPRA' | 'VENDA' | 'NENHUM';
    decreasingBodyCount: number;
    upperRejectionCount: number;
    lowerRejectionCount: number;
    failedContinuation: boolean;
    postCommandShift: boolean;
    reasons: string[];
  };
  exhaustion: {
    probable: boolean;
    side: 'COMPRA' | 'VENDA' | 'NENHUM';
    consecutiveLegCount: number;
    stretchedWithoutProgress: boolean;
    reasons: string[];
  };
  confirmation: {
    confirmed: boolean;
    direction: 'CALL' | 'PUT' | 'NENHUM';
    opposingPressure: boolean;
    structureShift: boolean;
    newPricePosition: boolean;
    continuationAfterRejection: boolean;
    reasons: string[];
  };
  doubleExtremity: {
    detected: boolean;
    pattern: 'FUNDO_DUPLO' | 'TOPO_DUPLO' | 'NENHUM';
    stage:
      | 'INATIVO'
      | 'PRIMEIRO_EXTREMO'
      | 'REACAO_AFASTAMENTO'
      | 'RETORNO_TESTE'
      | 'REJEICAO_ATUAL'
      | 'CONFIRMACAO_ROMPIMENTO';
    firstExtremityPrice: number | null;
    reactionAwayAtr: number | null;
    secondExtremityPrice: number | null;
    rejectionConfirmed: boolean;
    structureShiftConfirmed: boolean;
    note: string;
  };
  validationStatus: 'EXPERIMENTAL' | 'VALIDATED';
  summary: string;
}

export type ScannerAssetStatus =
  | 'ANALISANDO'
  | 'ANALISADO'
  | 'OPORTUNIDADE'
  | 'INDISPONIVEL_TEMP'
  | 'FECHADO'
  | 'COOLDOWN';

export interface ScannerAssetRecord {
  asset: string;
  category: AssetMarketInfo['category'];
  marketCategory: MarketCategory;
  isOpen: boolean;
  payoutPercent: number | null;
  status: ScannerAssetStatus;
  reason: string | null;
  responsibleStrategy: string | null;
  direction: TradeDirection | 'AGUARDAR' | null;
  lastAnalyzedAt: number | null;
  auxiliarySummary: string | null;
  contextualLabel: string | null;
}

export interface ScannerTelemetrySnapshot {
  scanningState: 'VARRENDO' | 'OCIOSO' | 'PAUSADO';
  totalAssetsDetected: number;
  openAvailableCount: number;
  currentlyAnalyzingAsset: string | null;
  currentlyAnalyzingBatch: string[];
  scannedAssetsCount: number;
  opportunitiesFoundCount: number;
  executedTradesCount?: number;
  temporarilyUnavailableCount: number;
  lastAssetCatalogUpdatedAt: number | null;
  lastScanCycleFinishedAt: number | null;
  lastScanDurationMs: number | null;
  categoryCounts: Record<string, { total: number; open: number }>;
  opportunities: ScannerAssetRecord[];
  temporarilyUnavailable: ScannerAssetRecord[];
  analyzedAssets: ScannerAssetRecord[];
}

export type SignalCardState =
  | 'ANALISANDO'
  | 'OPORTUNIDADE_IDENTIFICADA'
  | 'A_VALIDAR'
  | 'SINAL_CONFIRMADO'
  | 'ENTRADA_PREPARADA'
  | 'EXECUTANDO'
  | 'OPERACAO_CONFIRMADA'
  | 'OPERACAO_CONCLUIDA'
  | 'SINAL_CANCELADO'
  | 'ERRO_DE_EXECUCAO';

export interface LiveSignalCard {
  signalId: string;
  asset: string;
  direction: TradeDirection | 'AGUARDAR';
  strategyId: string | null;
  strategyName: string;
  engineLabel: string;
  timeframeSeconds: number;
  durationMinutes: number;
  state: SignalCardState;
  stateLabel: string;
  plannedEntryTimeMs: number | null;
  rationale: string;
  score: number | null;
  brokerOrderId: string | null;
  executedPrice: number | null;
  updatedAt: number;
}

export interface MarketSeparatedStat {
  marketCategory: MarketCategory;
  asset: string;
  timeframeSeconds: number;
  strategyId: string;
  indicatorOrPatternTag: string;
  validationStatus: 'EXPERIMENTAL' | 'VALIDATED';
  observationsCount: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
}

export interface KnowledgeConceptEntry {
  id: string;
  name: string;
  definition: string;
  identificationRules: string[];
  requiredConditions: string[];
  invalidationConditions: string[];
  bullishInterpretation: string;
  bearishInterpretation: string;
  indecisionCases: string;
  relatedConcepts: string[];
}

export interface PatternPerformanceStat {
  asset: string;
  timeframeSeconds: number;
  patternTag: string;
  totalSignals: number;
  executedTrades: number;
  wins: number;
  losses: number;
  winRatePercent: number | null;
}

export interface PriceActionLearningStat {
  asset: string;
  timeframeSeconds: number;
  patternType: string;
  direction: TradeDirection | 'AGUARDAR';
  zoneType: string;
  marketCondition: string;
  durationMinutes: number;
  tradesCount: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
  sampleAdequate: boolean;
}

export type SignalTokenStatus =
  | 'AUTHORIZED'
  | 'CONSUMED'
  | 'EXPIRED'
  | 'INVALIDATED';

export interface AuthorizedSignalToken {
  signalId: string;
  market: MarketType;
  asset: string;
  direction: TradeDirection;
  timeframeSeconds: number;
  durationMinutes: number;
  closedCandleTime: number;
  confidenceScore: number;
  strategyUsed: ConcreteStrategyId;
  createdAt: number;
  expiresAt: number;
  status: SignalTokenStatus;
  invalidationReason?: string | null;
  consumedTradeId?: string | null;
}

export type ConfluenceAutoEntryState =
  | 'A ANALISAR'
  | 'SINAL APROVADO'
  | 'ENTRADA EXECUTADA'
  | 'ENTRADA BLOQUEADA';

export type ScoreEvaluationStatus =
  | 'CALCULANDO'
  | 'VALIDO'
  | 'DADOS_DESATUALIZADOS';

export type ScoreDirectionLabel =
  | 'CALL'
  | 'PUT'
  | 'BUY'
  | 'SELL'
  | 'SEM_DIRECAO';

export type AnalysisStageId =
  | 'INICIO_DADOS'
  | 'INDICADORES'
  | 'TENDENCIA'
  | 'FORCA_ESTRUTURA'
  | 'MODULOS_ESPECIALIZADOS'
  | 'CONFLUENCIA_RISCO';

export interface AnalysisStageStep {
  id: AnalysisStageId;
  label: string;
  completed: boolean;
  partialScore: number | null;
  detail: string;
}

export interface ScoreFamilyContribution {
  familyId: string;
  familyName: string;
  group: 'BINARY_PRECO' | 'BINARY_INDICADORES' | 'FOREX_SMC_WYCKOFF' | 'FOREX_INDICADORES';
  directionVote: 'CALL' | 'PUT' | 'BUY' | 'SELL' | 'NEUTRAL';
  rawPoints: number;
  weightMax: number;
  deltaPoints: number;
  status: 'CONFIRMED' | 'PARTIAL' | 'NEUTRAL' | 'CONFLICT' | 'PENALTY';
  reason: string;
}

export interface TechnicalScoreEvaluation {
  market: MarketType;
  status: ScoreEvaluationStatus;
  score: number | null;
  rawPositiveScore: number | null;
  direction: ScoreDirectionLabel;
  entryAuthorized: boolean;
  stageLabel: string;
  confirmedCount: number;
  conflictingCount: number;
  positiveReasons: string[];
  negativeReasons: string[];
  familyBreakdown: ScoreFamilyContribution[];
  evolutionSteps: AnalysisStageStep[];
  updatedAt: number;
  closedCandleTime: number | null;
  invalidationReason: string | null;
}

export interface EmpiricalValidityStats {
  available: boolean;
  market: MarketType;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number | null;
  strategyLabel: string;
  totalTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  ci95LowPercent: number | null;
  ci95HighPercent: number | null;
  minRequiredSample: number;
  note: string;
}

export interface TradeSignalAnalysis {
  signalId?: string | null;
  closedCandleTime?: number | null;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  timestamp: number;
  dataFresh: boolean;
  entryPrice: number;
  direction: TradeDirection | 'AGUARDAR';
  confidenceScore: number; // 0-100 calculated confluence score
  technicalScore?: number; // 0-100 technical confluence quality score
  scoreEvaluation?: TechnicalScoreEvaluation;
  empiricalStats?: EmpiricalValidityStats;
  autoEntryStatus?: ConfluenceAutoEntryState;
  confirmedModules?: string[];
  conflictingModules?: string[];
  entryBlockReason?: string | null;
  confirmedIndicators: string[];
  rejectionReasons: string[];
  breakdown: ConfidenceBreakdownItem[];
  indicators: IndicatorSnapshot;
  priceAction: PriceActionSnapshot;
  commandCandle: CommandCandleAnalysis;
  logicaDoPreco: LogicaDoPrecoSnapshot;
  strategyUsed?: ConcreteStrategyId;
  strategyName?: string;
  engineLabel?: string;
  internalModulesUsed?: string[];
  strategyCandidates?: StrategyCandidateResult[];
  wyckoff?: WyckoffSnapshot;
  mhi?: MhiSnapshot;
  decisionChecks11?: DecisionCheckItem[];
  antiLossFlow?: AntiLossFlowSnapshot;
  multiIndicators?: MultiIndicatorSnapshot;
  strengthWeakness?: StrengthWeaknessReversalSnapshot;
  moduleVotes?: IndependentModuleVote[];
  thirdCandleLot?: ThirdCandleLotAnalysis;
  chartContextWickTrap?: ChartContextWickTrapAnalysis;
  lotForceDefense?: LotForceDefenseAnalysis;
  independentSignals?: IndependentStrategyAnalysis[];
  majorityConfluence?: MajorityConfluenceSnapshot;
  purePriceReading?: PurePriceReadingSnapshot;
  supportResistance?: SupportResistanceSnapshot;
  opportunityType?: EntryOpportunityType;
  diagnosticsSummary?: string;
}

export type SupportResistanceZoneType = 'SUPORTE' | 'RESISTENCIA';
export type SupportResistanceOpportunityType = 'REVERSAO' | 'PULLBACK' | 'TERCEIRO_TOQUE' | 'RETRACAO' | 'NENHUMA';
export type SupportResistanceConfirmationState = 'AGUARDANDO' | 'CONFIRMADA' | 'INVALIDADA';
export type SupportResistanceTimeframeSource = 'M15' | 'H1' | 'M15+H1' | 'OPERACIONAL';
export type SupportResistanceMarketCondition =
  | 'LATERALIZADO'
  | 'TENDENCIA_ALTA'
  | 'TENDENCIA_BAIXA';
export type SupportResistanceMarketContextClass =
  | 'LATERALIZACAO'
  | 'TENDENCIA_DE_ALTA'
  | 'TENDENCIA_DE_BAIXA'
  | 'TRANSICAO'
  | 'VOLATILIDADE_ELEVADA'
  | 'CONTEXTO_INDEFINIDO';
export type SupportResistanceZoneHealthState =
  | 'ZONA_FRESCA'
  | 'PRIMEIRO_RETESTE'
  | 'SEGUNDO_RETESTE'
  | 'ZONA_EM_DESGASTE'
  | 'ZONA_FRAGILIZADA'
  | 'ZONA_ROMPIDA';
export type SupportResistanceOtcPatternType =
  | 'BATEU_VOLTOU_TESTOU'
  | 'ESCADINHA_DESGASTE'
  | 'DUPLA_REJEICAO'
  | 'TREM_DE_VELAS'
  | 'TRAVAMENTO_CORPO'
  | 'APROXIMACAO_EM_V';
export type SupportResistanceOtcCycleClass =
  | 'REVERSAO_FREQUENTE'
  | 'LATERALIZACAO'
  | 'TENDENCIA_PROLONGADA'
  | 'ROMPIMENTOS_SUCESSIVOS'
  | 'FALSOS_ROMPIMENTOS'
  | 'MUDANCA_DE_COMPORTAMENTO';
export type SupportResistanceChecklistAnswer = 'SIM' | 'NAO' | 'INDEFINIDO';
export type SupportResistanceDecisionClassification =
  | 'CALL — REJEIÇÃO NO SUPORTE'
  | 'PUT — REJEIÇÃO NA RESISTÊNCIA'
  | 'CALL — PULLBACK APÓS ROMPIMENTO'
  | 'PUT — PULLBACK APÓS ROMPIMENTO'
  | 'POSSÍVEL ROMPIMENTO'
  | 'ZONA EM DESGASTE'
  | 'PRESSÃO DIRECIONAL'
  | 'AGUARDAR CONFIRMAÇÃO'
  | 'NÃO ENTRAR';
export type SupportResistanceTradingSession =
  | 'LONDRES'
  | 'NOVA_IORQUE'
  | 'LONDRES_NY'
  | 'ASIA'
  | 'FORA_SESSAO'
  | 'OTC_CONTINUO';
export type SupportResistanceTouchReaction = 'REJEICAO' | 'ROMPIMENTO' | 'NEUTRA' | 'PENDENTE';
export type SupportResistanceTouchStage =
  | 'SEM_TOQUE'
  | 'PRIMEIRO_TOQUE'
  | 'SEGUNDO_TOQUE'
  | 'TERCEIRO_TOQUE'
  | 'QUARTO_TOQUE_OU_MAIS';

export interface SupportResistanceTouchEvent {
  touchNumber: number;
  startCandleIndex: number;
  endCandleIndex: number;
  startTime: number;
  endTime: number;
  candleCountInCluster: number;
  distanceFromPreviousBars: number | null;
  departureDistanceRatio?: number;
  invasionDepthRatio?: number;
  reactionIntensity?: number;
  closedInsideZone?: boolean;
  touchPrice: number;
  reaction: SupportResistanceTouchReaction;
  brokeOutByBody: boolean;
}

export interface SupportResistanceChewedStats {
  visits: number;
  intervalsBars: number[];
  departureDistances: number[];
  invasionDepths: number[];
  reactionTrend: 'AUMENTANDO' | 'DIMINUINDO' | 'ESTAVEL';
  closesInsideCount: number;
  closesOutsideCount: number;
  isChewed: boolean;
}

export interface SupportResistanceRejectionTrigger {
  direction: 'CALL' | 'PUT';
  approached: boolean;
  wickRejected: boolean;
  wickToBodyRatio: number;
  wickRelativeToRecent: number;
  closedOutsideZone: boolean;
  noConvincingContinuation: boolean;
  triggered: boolean;
  summary: string;
}

export interface SupportResistanceIntracandleRetraction {
  evaluated: boolean;
  valid: boolean;
  direction: 'CALL' | 'PUT' | null;
  stretchedApproach: boolean;
  intrabarRejectionRatio: number;
  velocitySlowing: boolean;
  structureValid: boolean;
  reason: string;
}

export interface SupportResistancePressureInfo {
  elephantCandleDetected: boolean;
  elephantDirection: 'CALL' | 'PUT' | null;
  consecutiveStrongBars: number;
  consecutiveDirection: 'CALL' | 'PUT' | null;
  directionalPressureActive: boolean;
  breakoutPullbackWatch: boolean;
  summary: string;
}

export interface SupportResistanceOtcPatternHit {
  pattern: SupportResistanceOtcPatternType;
  label: string;
  evidence: string;
  bias: 'REVERSAO' | 'CONTINUACAO' | 'CAUTELA';
}

export interface SupportResistanceOtcCycleWindow {
  windowMinutes: 5 | 15 | 30 | 45;
  barsEvaluated: number;
  classification: SupportResistanceOtcCycleClass;
  reversalRate: number;
  breakoutCount: number;
  falseBreakoutCount: number;
  sufficientData: boolean;
}

export interface SupportResistanceChecklist3 {
  respeitandoZonasAnteriores: SupportResistanceChecklistAnswer;
  chegadaComFraquezaOuRejeicao: SupportResistanceChecklistAnswer;
  zonaComCondicoesDeDefesa: SupportResistanceChecklistAnswer;
  summary: string;
}

export interface SupportResistanceZoneSnapshot {
  zoneKey: string;
  zoneType: SupportResistanceZoneType;
  timeframeSource: SupportResistanceTimeframeSource;
  timeframeSources?: string[];
  regionLow: number;
  regionHigh: number;
  upperBound?: number;
  lowerBound?: number;
  zoneWidth?: number;
  formedAt?: number;
  centerPrice: number;
  touches: number;
  distinctTouches: number;
  consecutiveTouches: number;
  rejections: number;
  breakouts: number;
  pullbacks: number;
  recencyHours: number;
  qualityScore: number;
  reactionIntensity?: number;
  zoneHealthState?: SupportResistanceZoneHealthState;
  chewedStats?: SupportResistanceChewedStats;
  lastTouchTime: number;
  lastTouchCandleIndex?: number;
  lastBreakoutTime: number | null;
  brokenDirection: 'ACIMA' | 'ABAIXO' | null;
  coolingDownAfterBreakoutLoss: boolean;
  touchDistancesBars: number[];
  touchReactions: SupportResistanceTouchReaction[];
  touchEvents: SupportResistanceTouchEvent[];
  touchStage: SupportResistanceTouchStage;
  touchCountUncertain: boolean;
  activeTouchInProgress: boolean;
  fourthTouchBreakoutObserved: boolean;
  zigzagConfirmed?: boolean;
}

export interface SupportResistanceScoreBreakdown {
  zoneQuality: number;
  priorRejections: number;
  recency: number;
  wickQuality: number;
  approachStrength: number;
  rejectionConfirmation: number;
  marketStructure: number;
  freeSpace: number;
  trendCompatibility: number;
}

export interface SupportResistanceProtectionFilters {
  strongCounterTrendBlocked: boolean;
  nonRangingMarketBlocked: boolean;
  fourthTouchBlocked: boolean;
  postBreakoutLossBlocked: boolean;
  undefinedStructureBlocked: boolean;
  regionBrokenBlocked: boolean;
  thirdTouchExpiredBlocked: boolean;
  uncertainTouchCountBlocked: boolean;
  highImpactNewsStatus: 'OK' | 'BLOQUEADO' | 'SEM_FONTE_CONFIAVEL';
}

export interface SupportResistanceLearningBreakdown {
  thirdTouch: {
    totalTrades: number;
    wins: number;
    losses: number;
    draws: number;
    winRatePercent: number | null;
  };
  fourthTouch: {
    totalObservations: number;
    breakoutsConfirmed: number;
    heldCount: number;
    breakoutRatePercent: number | null;
  };
}

export interface SupportResistanceSnapshot {
  strategyId: 'SUPORTE_RESISTENCIA';
  strategyName: 'Suporte e Resistência';
  asset: string;
  marketCategory?: MarketCategory;
  tradingSession?: SupportResistanceTradingSession;
  otcObservationWindowMinutes?: number;
  timeframeSeconds: number;
  durationMinutes: number;
  marketCondition: SupportResistanceMarketCondition;
  marketConditionLabel: string;
  marketContextClass?: SupportResistanceMarketContextClass;
  zoneType: SupportResistanceZoneType | null;
  activeZone: SupportResistanceZoneSnapshot | null;
  zones: SupportResistanceZoneSnapshot[];
  opportunityType: SupportResistanceOpportunityType;
  entryMode: EntryOpportunityType | null;
  recommendedEntryMode?: EntryOpportunityType;
  confirmation: SupportResistanceConfirmationState;
  direction: MajorityDirection;
  decisionClassification?: SupportResistanceDecisionClassification;
  decisionEvidence?: string[];
  validationStatus?: 'EXPERIMENTAL' | 'VALIDATED';
  rejectionTrigger?: SupportResistanceRejectionTrigger | null;
  intracandleRetraction?: SupportResistanceIntracandleRetraction;
  pressureInfo?: SupportResistancePressureInfo;
  otcPatternsDetected?: SupportResistanceOtcPatternHit[];
  otcCycles?: SupportResistanceOtcCycleWindow[];
  otcCycleChangeDetected?: boolean;
  checklist3Questions?: SupportResistanceChecklist3;
  score: number;
  authorized: boolean;
  reason: string;
  blockingReasons: string[];
  complementaryCandleNote: string | null;
  optionalZigZagPoints: number;
  protectionFilters: SupportResistanceProtectionFilters;
  scoreBreakdown: SupportResistanceScoreBreakdown;
  multiTimeframe: {
    h1ZonesCount: number;
    m15ZonesCount: number;
    operationalZonesCount: number;
    h1Loaded: boolean;
    m15Loaded: boolean;
  };
  closedCandleTime: number;
  timestamp: number;
}

export type PureCandleClass =
  | 'VELA_FORCA_ALTA'
  | 'VELA_FORCA_BAIXA'
  | 'REJEICAO_COMPRADORA'
  | 'REJEICAO_VENDEDORA'
  | 'INDECISAO_DOJI'
  | 'EQUILIBRIO';

export type PureMarketStructure =
  | 'TENDENCIA_ALTA'
  | 'TENDENCIA_BAIXA'
  | 'CONSOLIDACAO'
  | 'INDEFINICAO';

export interface PurePriceEvidencePillar {
  key:
    | 'estrutura'
    | 'padrao'
    | 'confirmacao'
    | 'regiao_entrada'
    | 'espaco_livre'
    | 'contexto_velas'
    | 'historico_validado'
    | 'concordancia_estrategias';
  label: string;
  score: number;
  maxScore: number;
  detail: string;
}

export interface TraderQuestionsAnswers {
  q1WhatPriceDoing: string;
  q2CurrentStructure: string;
  q3TrendOrConsolidation: string;
  q4DevelopingPattern: string;
  q5StrategyRecognized: string;
  q6ProbableDirection: MajorityDirection;
  q7WhatConfirmsEntry: string;
  q8WhatInvalidatesEntry: string;
  q9CorrectEntryTiming: string;
}

export interface PurePriceReadingSnapshot {
  asset: string;
  timeframeSeconds: number;
  candleTime: number;
  dataFresh: boolean;
  ohlc: {
    open: number;
    high: number;
    low: number;
    close: number;
    range: number;
    body: number;
    upperWick: number;
    lowerWick: number;
    bodyPercent: number;
    upperWickPercent: number;
    lowerWickPercent: number;
    bodyToWickRatio: number;
  };
  candleClass: PureCandleClass;
  candleClassLabel: string;
  sequenceSummary: string;
  structure: PureMarketStructure;
  structureLabel: string;
  structureDetail: string;
  behaviorShift: string;
  breakoutState: 'ROMPIMENTO_ALTA' | 'ROMPIMENTO_BAIXA' | 'FALSO_ROMPIMENTO' | 'NENHUM';
  pullbackState: 'PULLBACK_ALTA' | 'PULLBACK_BAIXA' | 'NENHUM';
  defenseAbove: number | null;
  defenseBelow: number | null;
  freeSpaceUpPercent: number;
  freeSpaceDownPercent: number;
  direction: MajorityDirection;
  patternIdentified: string;
  responsibleStrategy: string | null;
  evidences: string[];
  invalidations: string[];
  evidenceScore: number;
  evidenceScoreDisclaimer: string;
  evidencePillars: PurePriceEvidencePillar[];
  traderAnswers: TraderQuestionsAnswers;
  timestamp: number;
}

export type TradingKnowledgeCategory =
  | 'ENSINAMENTO'
  | 'EXEMPLO'
  | 'OPERACAO_VENCEDORA'
  | 'OPERACAO_PERDEDORA'
  | 'OPERACAO_REJEITADA'
  | 'OPORTUNIDADE_NAO_ENTRADA'
  | 'COMPORTAMENTO_REPETITIVO'
  | 'COMBINACAO_NATURAL';

export interface TradingKnowledgeEntry {
  id: string;
  category: TradingKnowledgeCategory;
  strategyId: ConcreteStrategyId | 'GERAL';
  asset: string;
  timeframeSeconds: number;
  context: string;
  title: string;
  content: string;
  direction?: MajorityDirection | null;
  outcome?: 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'NOT_EXECUTED' | null;
  tradeId?: string | null;
  source: 'USER' | 'SYSTEM_CONFIRMED';
  createdAt: number;
  updatedAt: number;
}

export type MajorityDirection = 'CALL' | 'PUT' | 'HOLD';

export type MovingAverageVoteId =
  | 'EMA_9'
  | 'EMA_21'
  | 'EMA_50'
  | 'EMA_100'
  | 'EMA_200'
  | 'SMA_20';

export interface MovingAverageVote {
  id: MovingAverageVoteId;
  label: string;
  value: number;
  priceRelation: 'ACIMA' | 'ABAIXO' | 'NA_MEDIA';
  slopeDirection: 'ALTA' | 'BAIXA' | 'LATERAL';
  vote: MajorityDirection;
  valid: boolean;
  reason: string;
}

export interface StrategyMajorityVote {
  strategyId: ConcreteStrategyId;
  strategyName: string;
  vote: MajorityDirection;
  score: number;
  authorized: boolean;
  valid: boolean;
  reason: string;
}

export interface MajorityConfluenceSnapshot {
  callVotes: number;
  putVotes: number;
  holdCount: number;
  invalidExcludedCount: number;
  totalValidVotes: number;
  strategyCallVotes: number;
  strategyPutVotes: number;
  strategyHoldCount: number;
  maCallVotes: number;
  maPutVotes: number;
  maHoldCount: number;
  majorityDirection: MajorityDirection;
  majorityLabel: string;
  marginVotes: number;
  hasClearMajority: boolean;
  finalScore: number;
  scoreDisclaimer: string;
  authorized: boolean;
  decisionReason: string;
  criticalBlockers: string[];
  contraryCriteria: string[];
  agreeingStrategyIds: ConcreteStrategyId[];
  contraryStrategyIds: ConcreteStrategyId[];
  strategyVotes: StrategyMajorityVote[];
  movingAverageVotes: MovingAverageVote[];
  evidencePillars?: PurePriceEvidencePillar[];
  strategyOnly?: boolean;
  leadStrategyId: ConcreteStrategyId | null;
  leadStrategyName: string | null;
  asset: string;
  timeframeSeconds: number;
  candleTime: number;
  dataFresh: boolean;
  timestamp: number;
}

export interface MajorityStatBucket {
  key: string;
  label: string;
  settled: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
}

export interface MajorityVoteLearningStats {
  totalRecorded: number;
  settledTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number | null;
  netProfit: number;
  byDirection: MajorityStatBucket[];
  byAsset: MajorityStatBucket[];
  byTimeframe: MajorityStatBucket[];
  topCombinations: MajorityStatBucket[];
  toleratedContraryStats: MajorityStatBucket[];
  recentOutcomes: Array<{
    id: string;
    asset: string;
    timeframeSeconds: number;
    majorityDirection: MajorityDirection;
    callVotes: number;
    putVotes: number;
    holdCount: number;
    finalScore: number;
    contraryCount: number;
    authorized: boolean;
    outcome: 'WIN' | 'LOSS' | 'EQUAL' | 'NOT_EXECUTED';
    profit: number;
    createdAt: number;
  }>;
}

export type EntryOpportunityType = 'PROXIMA_VELA' | 'VELA_ATUAL';

export type EntryTimingState =
  | 'ANALISE_IDENTIFICADA'
  | 'PREPARANDO_PROXIMA_VELA'
  | 'AGUARDANDO_RECUO'
  | 'ZONA_ENTRADA_IDENTIFICADA'
  | 'ENTRADA_VALIDADA'
  | 'ORDEM_ENVIADA'
  | 'OPERACAO_CONFIRMADA'
  | 'SINAL_INVALIDADO'
  | 'TEMPO_ENTRADA_ESGOTADO';

export interface EntryZoneCalculation {
  openPrice: number;
  idealMin: number;
  idealMax: number;
  margin: number;
  maxDistance: number;
  recentAmplitude: number;
  currentCandleRange: number;
  structureFloor: number | null;
  structureCeiling: number | null;
  inZone: boolean;
  tooFar: boolean;
  structureBroken: boolean;
  continuationConfirmed: boolean;
  reason: string;
}

export interface TimedEntrySignal {
  signalId: string;
  strategyId: ConcreteStrategyId;
  strategyName: string;
  asset: string;
  direction: TradeDirection;
  timeframeSeconds: number;
  referenceCandleTime: number;
  candleOpenTime: number;
  opportunityType: EntryOpportunityType;
  candleOpenPrice: number;
  identifiedAt: number;
  expiresAt: number;
  invalidationConditions: string[];
  score: number;
  rationale: string;
}

export interface EntryTimingOpportunitySnapshot {
  signalId: string;
  strategyId: ConcreteStrategyId;
  strategyName: string;
  asset: string;
  direction: TradeDirection;
  timeframeSeconds: number;
  opportunityType: EntryOpportunityType;
  referenceCandleTime: number;
  candleOpenTime: number;
  candleOpenPrice: number;
  currentPrice: number;
  idealZoneMin: number;
  idealZoneMax: number;
  margin: number;
  maxDistance: number;
  remainingWindowMs: number;
  windowMaxMs: number;
  identifiedAt: number;
  expiresAt: number;
  state: EntryTimingState;
  statusLabel: string;
  detail: string;
  executedAt: number | null;
  executedPrice: number | null;
  brokerOrderId: string | null;
  executedAtOpenMatch: boolean | null;
  delayMs: number | null;
  updatedAt: number;
}

export interface EntryTimingSnapshot {
  active: EntryTimingOpportunitySnapshot[];
  recent: EntryTimingOpportunitySnapshot[];
  serverClockMs: number;
  nextCandleLeadMs: number;
  currentCandleWindowMs: number;
}

export interface IndependentStrategyAnalysis {
  strategyId: ConcreteStrategyId;
  strategyName: string;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  direction: 'CALL' | 'PUT' | 'HOLD';
  score: number; // 0 to 100 dynamic
  authorized: boolean; // score > 85 && operational rules satisfied
  opportunityType?: EntryOpportunityType;
  rejectionReason?: string;
  rationale: string;
  details?: Record<string, unknown>;
  timestamp: number;
  closedCandleTime: number;
}

export interface CentralManagerDecision {
  action: 'EXECUTAR' | 'BLOQUEAR_RISCO' | 'BLOQUEAR_CONFLITO' | 'BLOQUEAR_DUPLICADO' | 'BLOQUEAR_INDISPONIVEL' | 'AGUARDAR';
  selectedSignal: IndependentStrategyAnalysis | null;
  conflictingSignals: IndependentStrategyAnalysis[];
  allSignals: IndependentStrategyAnalysis[];
  majorityConfluence?: MajorityConfluenceSnapshot;
  decisionSource?: 'MAIORIA_CONFLUENCIAS' | 'ESTRATEGIA_INDEPENDENTE';
  reason: string;
  timestamp: number;
}

export type MarketCategory = 'MERCADO_ABERTO' | 'OTC';

export type AllowedMarketFilter = 'BOTH' | 'OPEN_ONLY' | 'OTC_ONLY';

export interface GaleConfig {
  enabled: boolean; // Default: false (DESLIGADO)
  maxLevels: number; // Explicit cap: 1..5 (no infinite Gale)
  multiplier: number; // E.g. 2.0 (1.1..5.0)
}

export interface GaleLevelPreview {
  level: number;
  stake: number;
  cumulativeExposure: number;
}

export interface GaleScheduleSummary {
  enabled: boolean;
  maxLevels: number;
  multiplier: number;
  currentLevel: number;
  nextStake: number;
  baseStake: number;
  maxSequenceExposure: number;
  levels: GaleLevelPreview[];
  capReason?: string | null;
}

export type CatalogCategory =
  | 'PADRAO'
  | 'FLUXO'
  | 'SEQUENCIA_VELAS'
  | 'LOTE'
  | 'VELA_FORCA'
  | 'REGIAO_DEFESA'
  | 'ROMPIMENTO'
  | 'REVERSAO'
  | 'OPORTUNIDADE_ACEITA'
  | 'OPORTUNIDADE_REJEITADA';

export interface CatalogEntry {
  id: string;
  strategyId: string;
  strategyName: string;
  asset: string;
  marketCategory: MarketCategory;
  timeframeSeconds: number;
  durationMinutes: number;
  candleTime: number;
  category: CatalogCategory;
  patternOrEvent: string;
  direction: TradeDirection;
  decision: TradeDirection;
  accepted: boolean;
  confidenceScore: number;
  reason: string;
  flowSummary?: string;
  lotSummary?: string;
  strengthSummary?: string;
  defenseSummary?: string;
  breakoutSummary?: string;
  reversalSummary?: string;
  sequenceSummary?: string;
  metadata?: Record<string, unknown>;
  recordedAt: number;
}

export interface CatalogStrategySummary {
  strategyId: string;
  strategyName: string;
  marketCategory: MarketCategory;
  totalCataloged: number;
  acceptedCount: number;
  rejectedCount: number;
  patternsCount: number;
  breakoutsCount: number;
  reversalsCount: number;
  lotsCount: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number;
  netProfit: number;
  avgScore: number;
  lastSeenAt: number;
}

export interface BrokerCapabilities {
  supportsOpenPositionQuery: boolean;
  supportsClosedHistoryQuery: boolean;
  supportsOrderLookup: boolean;
  supportsForexCfd: boolean;
  syncNote: string;
}

export interface TradeConfigSnapshot {
  broker: BrokerId;
  accountMode: AccountMode;
  market: MarketType;
  assetSelectionMode: AssetSelectionMode;
  selectedAssets: string[];
  allowedMarketCategories: AllowedMarketFilter;
  preferredStrategy: StrategyId;
  enabledStrategies: ConcreteStrategyId[];
  stakeAmount: number;
  stakeApplied?: number;
  timeframeSeconds: number;
  durationMinutes: number;
  dailyProfitTarget: number;
  dailyLossLimit: number;
  maxConcurrentTrades: number;
  maxDailyTrades: number;
  maxConsecutiveLosses: number;
  maxExposureAmount?: number;
  galeEnabled: boolean;
  galeMaxLevels: number;
  galeMultiplier: number;
  galeLevelApplied: number;
  capturedAt: number;
}

export interface TradeSyncEvent {
  timestamp: number;
  source: SyncSource;
  fromStatus?: TradeStatus | null;
  toStatus: TradeStatus;
  executionState?: TradeExecutionState;
  brokerOrderId?: string | null;
  brokerPositionId?: string | null;
  note: string;
}

export interface TradeRecord {
  id: string;
  signalId?: string | null;
  broker?: BrokerId | null;
  brokerOrderId: string | null;
  brokerPositionId?: string | null;
  clientOrderKey?: string | null;
  modality?: MarketModality | 'unknown' | null;
  marketCategory?: MarketCategory | null;
  galeLevel?: number;
  executionState?: TradeExecutionState;
  asset: string;
  direction: TradeDirection;
  amount: number;
  durationMinutes: number;
  accountMode: AccountMode;
  entryPrice: number;
  closePrice: number | null;
  status: TradeStatus;
  profit: number;
  payoutAmount?: number | null;
  payoutPercent: number | null;
  confidenceScore: number;
  confirmedIndicators: string[];
  rejectionReason: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  expectedExpiresAt?: number | null;
  reconciliationNote?: string | null;
  timeframeSeconds?: number | null;
  strategyId?: string | null;
  strategyName?: string | null;
  configSnapshot?: TradeConfigSnapshot | null;
  syncHistory?: TradeSyncEvent[];
  reconciliationStatus?: ReconciliationStatus | null;
  entryOpportunityType?: EntryOpportunityType | null;
  targetCandleOpenTime?: number | null;
  targetCandleOpenPrice?: number | null;
  executedAtPrice?: number | null;
  entryTimingState?: EntryTimingState | null;
  majorityDecisionId?: string | null;
  openedAt: number; // ms
  closedAt: number | null; // ms
}

export type ReconciliationStatus = 'CONFIRMED' | 'UNCONFIRMED' | 'PENDING';

export type SyncSource =
  | 'IQ_OPTION_WS'
  | 'IQ_OPTION_REST'
  | 'QUOTEX_WS'
  | 'DERIV_WS'
  | 'RECONCILIATION'
  | 'ENGINE_RUNTIME'
  | 'LOCAL_CACHE';

export type SyncHealthState =
  | 'CONNECTED'
  | 'SYNCING'
  | 'SYNCHRONIZED'
  | 'RECONNECTING'
  | 'DISCONNECTED'
  | 'ERROR';

export type SyncStatusState =
  | 'SYNCHRONIZED'
  | 'SYNCING'
  | 'DIVERGENCE_ALERT'
  | 'DISCONNECTED';

export type BalanceSyncState = 'SYNCHRONIZED' | 'BALANCE_SYNCING' | 'MISMATCH';

export interface BalanceSyncInfo {
  state: BalanceSyncState;
  accountMode: AccountMode;
  confirmedBalance: number | null;
  expectedBalance: number | null;
  pendingDebits: number;
  pendingCredits: number;
  discrepancy: number;
  lastConfirmedAt: number | null;
  reason: string | null;
}

export interface CandleSyncHealth {
  asset: string;
  timeframeSeconds: number;
  status: 'OK' | 'GAPS' | 'STALE' | 'INSUFFICIENT';
  totalBars: number;
  closedBars: number;
  formingExcluded: boolean;
  gapCount: number;
  lastClosedFrom: number | null;
  lastTickAt: number | null;
  message: string | null;
}

export interface SyncErrorEntry {
  id: string;
  timestamp: number;
  module: string;
  code: string;
  message: string;
  resolved: boolean;
}

export interface SyncAlert {
  id: string;
  severity: 'info' | 'warn' | 'error';
  code:
    | 'DIVERGENCE_DETECTED'
    | 'DIVERGENCE_CORRECTED'
    | 'MISSING_LOCAL_TRADE'
    | 'BALANCE_MISMATCH'
    | 'RESULT_PENDING'
    | 'CONNECTION_INTERRUPTED'
    | 'ASSET_UNAVAILABLE'
    | 'CANDLE_GAP_DETECTED'
    | 'SYNC_ERROR';
  tradeId?: string | null;
  brokerOrderId?: string | null;
  asset?: string | null;
  message: string;
  details?: string | null;
  resolved: boolean;
  createdAt: number;
}

export interface SyncStatus {
  state: SyncStatusState;
  healthState?: SyncHealthState;
  sessionId?: string;
  eventId?: string;
  seq?: number;
  source?: SyncSource;
  updatedAt?: number;
  lastSyncedAt: number | null;
  lastBalanceCheckedAt: number | null;
  lastReconciledAt: number | null;
  lastBrokerResponseAt: number | null;
  divergencesDetectedCount: number;
  divergencesFixedCount: number;
  pendingResultCount: number;
  openPositionsOnBroker: number;
  activeAlerts: SyncAlert[];
  balanceSync?: BalanceSyncInfo;
  errors?: SyncErrorEntry[];
  candleHealth?: Record<string, CandleSyncHealth>;
  listedAssetsCount?: number;
  openAssetsCount?: number;
  purchasableAssetsCount?: number;
  assetsReady?: boolean;
  candlesReady?: boolean;
  reconnectSyncPending?: boolean;
  entrySyncReady?: boolean;
  entryBlockReason?: string | null;
  brokerCapabilities?: BrokerCapabilities;
}

export interface AnalysisHistoryItem {
  id: string;
  signalId?: string | null;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  direction: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  marketState: string;
  commandModel: CommandCandleModel;
  candleStrength: CommandCandleStrength;
  payoutPercent: number | null;
  patternsIdentified?: string[];
  patternType?: string;
  zoneType?: string;
  profit?: number;
  lotsDefensesSummary?: string;
  confluencesSummary?: string;
  explanationSummary: string;
  tradeId: string | null;
  outcome: 'PENDING' | 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'NOT_EXECUTED' | 'UNKNOWN';
  createdAt: number;
}

export interface ForexCfdConfig {
  selectedForexAssets: string[];
  activeForexAsset: string;
  timeframeSeconds: number; // 60, 300, 900, 3600
  riskPercentPerTrade: number; // 0.25 to 10%
  volumeMode: 'AUTO' | 'FIXED';
  fixedVolumeAmount: number;
  leverage: number;
  stopLossAtrMultiplier: number;
  takeProfitRiskReward: number;
  maxConcurrentPositions: number;
  dailyLossLimit: number;
  dailyProfitTarget: number;
  maxDailyTrades: number;
  minConfidence: number; // 60-95
  cooldownSeconds: number;
}

export interface ForexIntelligenceAnalysis {
  asset: string;
  timeframeSeconds: number;
  timestamp: number;
  dataFresh: boolean;
  currentPrice: number;
  trend: 'ALTA' | 'BAIXA' | 'LATERAL';
  structure: 'HH/HL' | 'LH/LL' | 'LATERAL' | 'TRANSIÇÃO';
  supportLevel: number;
  resistanceLevel: number;
  breakoutState:
    | 'ROMPIMENTO_ALTA'
    | 'ROMPIMENTO_BAIXA'
    | 'FALSO_ROMPIMENTO_ALTA'
    | 'FALSO_ROMPIMENTO_BAIXA'
    | 'RETESTE_SUPORTE'
    | 'RETESTE_RESISTENCIA'
    | 'NENHUM';
  retestDetected: boolean;
  bosDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  chochDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  liquiditySweep: 'BSL_SWEEP' | 'SSL_SWEEP' | 'NENHUM';
  premiumDiscountZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILÍBRIO';
  wyckoffPhase: WyckoffPhase;
  wyckoffPhaseLabel: string;
  wyckoffEvent: WyckoffEvent;
  wyckoffEventLabel: string;
  activeOrderBlocksCount: number;
  activeFvgCount: number;
  orderBlocks: OrderBlockZone[];
  fairValueGaps: FairValueGapZone[];
  liquidityPools: LiquidityPool[];
  liquidityZoneSummary: string;
  volatilityState: 'IDEAL' | 'BAIXA' | 'EXTREMA';
  atr14: number;
  direction: ForexDirection | 'AGUARDAR';
  confidenceScore: number;
  technicalScore?: number;
  scoreEvaluation?: TechnicalScoreEvaluation;
  empiricalStats?: EmpiricalValidityStats;
  autoEntryStatus?: ConfluenceAutoEntryState;
  confirmedModules?: string[];
  conflictingModules?: string[];
  entryBlockReason?: string | null;
  suggestedStopLoss: number | null;
  suggestedTakeProfit: number | null;
  riskRewardRatio: number | null;
  internalModulesUsed: string[];
  confirmations: string[];
  rejectionReasons: string[];
  summary: string;
  strengthWeakness?: StrengthWeaknessReversalSnapshot;
}

export interface ForexPositionRecord {
  id: string;
  brokerOrderId: string | null;
  brokerPositionId: string | null;
  asset: string;
  direction: ForexDirection;
  volume: number;
  leverage: number;
  accountMode: AccountMode;
  entryPrice: number;
  currentPrice: number | null;
  stopLoss: number;
  takeProfit: number;
  closePrice: number | null;
  status: ForexPositionStatus;
  unrealizedPnl: number | null;
  realizedPnl: number;
  confidenceScore: number;
  confirmations: string[];
  rejectionReason: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  openedAt: number;
  closedAt: number | null;
}

export interface ForexRiskStats {
  dailyProfitLoss: number;
  totalTradesToday: number;
  winsToday: number;
  lossesToday: number;
  openPositionsCount: number;
  dailyLossRemaining: number;
  dailyProfitRemaining: number;
}

export interface BotConfig {
  selectedMarket?: MarketType;
  tradingMode?: TradingEngineMode;
  assetSelectionMode?: AssetSelectionMode;
  preferredStrategy?: StrategyId;
  enabledStrategies?: ConcreteStrategyId[];
  allowedMarketCategories?: AllowedMarketFilter;
  minPayoutPercent?: number;
  allowDigitalFallback?: boolean;
  selectedAssets: string[];
  activeChartAsset: string;
  timeframeSeconds: number; // 60, 300, 900, 1800, 3600, 14400
  durationMinutes: number; // 1, 2, 5, 15, 30, 60
  referenceBalance?: number | null;
  stakeAmount: number;
  maxConcurrentTrades: number;
  dailyLossLimit: number;
  dailyProfitTarget: number;
  maxDailyTrades: number;
  maxConsecutiveLosses: number;
  minConfidence: number; // 60-95
  cooldownSeconds?: number; // Pause between trades on same asset / cycle (seconds)
  maxExposureAmount?: number; // Total simultaneous open stake cap
  requireEntryConfirmation?: boolean;
  galeConfig?: GaleConfig;
  mhiConfig?: {
    stakeAmount?: number;
    galeConfig?: GaleConfig;
    enabled?: boolean;
  };
  commandCandleThresholds: CommandCandleThresholds;
  forexConfig?: ForexCfdConfig;
}

export interface PendingEntryOpportunity {
  id: string;
  signalId?: string | null;
  asset: string;
  direction: TradeDirection;
  amount: number;
  durationMinutes: number;
  modality: MarketModality | 'unknown';
  timeframeSeconds: number;
  payoutPercent: number | null;
  qualityScore: number;
  technicalReason: string;
  strategyName: string;
  internalModulesUsed: string[];
  createdAt: number;
  expiresAt: number;
}

export interface PairDiagnosticEntry {
  asset: string;
  category: AssetMarketInfo['category'];
  otc: boolean;
  isOpen: boolean;
  modalitiesOpen: MarketModality[];
  payoutPercent: number | null;
  qualityScore: number;
  opportunityFound: boolean;
  signalConfirmed: boolean;
  direction: TradeDirection | 'AGUARDAR';
  confidenceScore: number;
  selectedStrategy: ConcreteStrategyId | null;
  decisionChecksPassed: number;
  rejectionReasons: string[];
  lastAnalyzedAt: number;
}

export interface ExecutionLifecycleRecord {
  id: string;
  asset: string;
  stage: ExecutionStage;
  modality: MarketModality | 'unknown';
  strategyId: ConcreteStrategyId | null;
  direction: TradeDirection | ForexDirection | null;
  message: string;
  orderId?: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  timestamp: number;
}

export interface BotDiagnostics {
  updatedAt: number;
  connectionStatus: ConnectionStatus;
  brokerLabel: string;
  assetSelectionMode: AssetSelectionMode;
  activeSelectedAsset: string | null;
  activeStrategy: StrategyId;
  engineLabel?: string;
  internalModulesUsed?: string[];
  autoSelectedAsset?: string | null;
  autoSelectedStrategy?: ConcreteStrategyId | null;
  autoSelectedStrategyName?: string | null;
  autoSelectedDirection?: TradeDirection | 'AGUARDAR' | null;
  autoSelectedModality?: MarketModality | 'unknown' | null;
  autoSelectedDurationMinutes?: number | null;
  marketsDetectedTotal: number;
  marketsOpenTotal: number;
  turboOpenCount: number;
  binaryOpenCount: number;
  digitalOpenCount: number;
  forexCfdOpenCount: number;
  otcOpenCount: number;
  tradableAssetsCount: number;
  pairsAnalyzedCount: number;
  opportunitiesAnalyzedCount?: number;
  opportunitiesFoundCount: number;
  signalsConfirmedCount: number;
  signalsRejectedCount: number;
  ordersSentCount: number;
  ordersAcceptedCount: number;
  ordersRejectedCount: number;
  consecutiveExecutionFailures?: number;
  internalValidationStatus?: string | null;
  executionStatusLabel?: string | null;
  mhiStatus?: MhiSnapshot | null;
  pairDiagnostics: PairDiagnosticEntry[];
  recentLifecycle: ExecutionLifecycleRecord[];
  scannerTelemetry?: ScannerTelemetrySnapshot;
}

export interface OperationalMemoryEntry {
  id: string;
  asset: string;
  timeframeSeconds: number;
  strategyId: ConcreteStrategyId;
  marketContext: string;
  entryConditions: string[];
  confidenceScore: number;
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | 'REJECTED' | 'PENDING' | 'UNKNOWN';
  profit: number;
  executionStage: ExecutionStage;
  errorMessage: string | null;
  rejectionCategory?: RejectionCategory | null;
  rawBrokerResponse?: string | null;
  createdAt: number;
}

export interface StrategyPerformanceMetric {
  strategyId: ConcreteStrategyId;
  strategyName: string;
  totalEntries: number;
  wins: number;
  losses: number;
  draws: number;
  rejected: number;
  winRatePercent: number | null;
  netProfit: number;
  avgConfidence: number;
  profitFactor: number | null;
}

export interface AssetPerformanceMetric {
  asset: string;
  settledTrades: number;
  wins: number;
  losses: number;
  draws: number;
  rejected: number;
  winRatePercent: number | null;
  netProfit: number;
}

export interface BacktestBucketMetric {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePercent: number;
  netProfit: number;
  profitFactor: number;
}

export interface BacktestConfidenceInterval {
  lowPercent: number;
  highPercent: number;
  confidenceLevelPercent: number;
}

export interface BacktestModelSummary {
  modelId: 'MODELO_A_ORIGINAL' | 'MODELO_B_MULTI_INDICADORES' | 'MODELO_C_COMPLETO';
  modelName: string;
  totalTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number;
  confidenceInterval95: BacktestConfidenceInterval;
  netProfit: number;
  maxDrawdownPercent: number;
  maxConsecutiveLosses: number;
  profitFactor: number;
  validationTrades: number;
  validationWinRatePercent: number;
  validationConfidenceInterval95: BacktestConfidenceInterval;
  validationNetProfit: number;
  validationMaxDrawdownPercent: number;
  validationMaxConsecutiveLosses: number;
  validationProfitFactor: number;
}

export interface WalkForwardFoldMetric {
  foldIndex: number;
  candlesCount: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePercent: number;
  netProfit: number;
  profitFactor: number;
  maxDrawdownPercent: number;
}

export interface BacktestSensitivityEntry {
  label: string;
  timeframeSeconds: number;
  trades: number;
  winRatePercent: number;
  netProfit: number;
  profitFactor: number;
  maxDrawdownPercent: number;
}

export interface BacktestReport {
  id: string;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  strategyFilter: StrategyId;
  candlesTotal: number;
  inSampleCandles: number;
  outOfSampleCandles: number;
  overallWinRatePercent: number;
  totalTrades: number;
  wins: number;
  losses: number;
  draws: number;
  netProfit: number;
  maxDrawdownPercent: number;
  maxConsecutiveLosses?: number;
  profitFactor: number;
  avgRiskReward: number;
  inSampleMetrics: {
    trades: number;
    winRatePercent: number;
    netProfit: number;
    profitFactor: number;
  };
  outOfSampleMetrics: {
    trades: number;
    winRatePercent: number;
    netProfit: number;
    profitFactor: number;
    maxDrawdownPercent: number;
    confidenceInterval95?: BacktestConfidenceInterval;
    maxConsecutiveLosses?: number;
  };
  byStrategy: BacktestBucketMetric[];
  byContext: BacktestBucketMetric[];
  modelComparison?: {
    modeloA: BacktestModelSummary;
    modeloB: BacktestModelSummary;
    modeloC: BacktestModelSummary;
  };
  walkForwardFolds?: WalkForwardFoldMetric[];
  sensitivityChecks?: BacktestSensitivityEntry[];
  minValidationTradesRequired?: number;
  conclusive?: boolean;
  highPrecisionValidated: boolean;
  validationNote: string;
  strengthWeaknessMetrics?: SwrBacktestMetrics;
  generatedAt: number;
}

export interface RiskStats {
  dailyProfitLoss: number;
  sessionProfitLoss?: number;
  sessionNetProfit?: number;
  applicableCosts?: number;
  sessionStartedAt?: number | null;
  sessionGoalReached?: boolean;
  goalReachedLabel?: 'META ATINGIDA' | null;
  goalReachedReason?: string | null;
  investedSession?: number;
  sessionGrossProfit?: number;
  sessionGrossLoss?: number;
  openExposureAmount?: number;
  pendingOrUnknownCount?: number;
  rejectedTradesSession?: number;
  completedTradesSession?: number;
  completedTradesTotal?: number;
  availableBalance?: number | null;
  referenceBalance?: number | null;
  currency?: string;
  galeState?: GaleScheduleSummary;
  cumulativeProfitLoss?: number;
  totalWinsAll?: number;
  totalLossesAll?: number;
  totalDrawsAll?: number;
  overallWinRatePercent?: number;
  lastTrade?: TradeRecord | null;
  totalTradesToday: number;
  winsToday: number;
  lossesToday: number;
  drawsToday: number;
  winRatePercent: number;
  consecutiveLosses: number;
  pausedByConsecutiveLosses?: boolean;
  consecutiveLossPauseReason?: string | null;
  criticalIntegrityError?: string | null;
  financialDataInvalid?: boolean;
  financialDataInvalidReason?: string | null;
  openTradesCount: number;
  dailyLossRemaining: number;
  dailyProfitRemaining: number;
}

export interface EventLogItem {
  id: string;
  level: 'info' | 'success' | 'warn' | 'error';
  category: 'auth' | 'broker' | 'analysis' | 'trade' | 'risk';
  message: string;
  createdAt: number;
}

export type IndicatorFamilyVote = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type MarketRegimeType =
  | 'TENDÊNCIA DE ALTA'
  | 'TENDÊNCIA DE BAIXA'
  | 'MERCADO LATERAL'
  | 'VOLATILIDADE ANORMAL'
  | 'MERCADO INDEFINIDO';

export interface MultiIndicatorConfig {
  adxWeakMax: number;
  adxStrongMin: number;
  atrAbnormalMultiplier: number;
  bbSqueezeRatioThreshold: number;
  minRequiredClosedCandles: number;
  minIndependentFamilies: number;
}

export interface MultiIndicatorSnapshot {
  config: MultiIndicatorConfig;
  closedCandlesCount: number;
  requiredCandlesCount: number;
  dataSufficientForFullAnalysis: boolean;
  resolutionValid: boolean;
  timeframeQualityNote: string;
  regime: MarketRegimeType;
  trend: {
    ema9: number;
    ema21: number;
    ema50: number;
    ema9Slope: number;
    ema21Slope: number;
    ema50Slope: number;
    vote: IndicatorFamilyVote;
    detail: string;
  };
  momentum: {
    rsi14: number;
    stochK: number;
    stochD: number;
    vote: IndicatorFamilyVote;
    detail: string;
  };
  impulse: {
    macdLine: number;
    macdSignal: number;
    macdHistogram: number;
    macdPrevHistogram: number;
    vote: IndicatorFamilyVote;
    detail: string;
  };
  strength: {
    adx14: number;
    plusDi14: number;
    minusDi14: number;
    classification: 'FRACA' | 'INTERMEDIA' | 'FORTE';
    vote: IndicatorFamilyVote;
    detail: string;
  };
  volatility: {
    bbUpper: number;
    bbMiddle: number;
    bbLower: number;
    bbBandwidthPercent: number;
    bbAvgBandwidthPercent: number;
    bbWidthRatio: number;
    bbCompressed: boolean;
    atr14: number;
    atrRecentAvg: number;
    atrRatio: number;
    atrAbnormal: boolean;
    acceptable: boolean;
    vote: IndicatorFamilyVote;
    detail: string;
  };
  bullishFamiliesCount: number;
  bearishFamiliesCount: number;
  neutralFamiliesCount: number;
  agreedFamiliesCount: number;
  falseSignalBlockers: string[];
  decision: 'CALL' | 'PUT' | 'HOLD';
  approved: boolean;
  reason: string;
}

export type IndependentModuleId =
  | 'MULTI_INDICADORES'
  | 'ANTI_LOSS_FLOW'
  | 'FORCA_FRAQUEZA_REVERSAO'
  | 'PRICE_ACTION'
  | 'MHI'
  | 'PRIMEIRO_REGISTO'
  | 'DUPLA_POSICAO'
  | 'VELA_DE_COMANDO'
  | 'FINAL_DE_TAXA';

export type SwrStructureTrend =
  | 'TENDÊNCIA DE ALTA'
  | 'TENDÊNCIA DE BAIXA'
  | 'CONSOLIDAÇÃO'
  | 'TRANSIÇÃO DE TENDÊNCIA';

export type SwrCandleStrengthClass =
  | 'FORÇA COMPRADORA'
  | 'FORÇA VENDEDORA'
  | 'FORÇA INSUFICIENTE';

export type SwrBreakoutClass =
  | 'ROMPIMENTO CONFIRMADO'
  | 'ROMPIMENTO NÃO CONFIRMADO'
  | 'FALSA QUEBRA'
  | 'AGUARDAR CONFIRMAÇÃO';

export type SwrMovementClass =
  | 'CONTINUAÇÃO'
  | 'CORREÇÃO'
  | 'REVERSÃO'
  | 'INDEFINIDO';

export type SwrWindowState =
  | 'INATIVO'
  | 'AGUARDANDO_CONFIRMACAO'
  | 'CONFIRMADO'
  | 'INVALIDADO'
  | 'EXPIRADO';

export type SwrTerminalTag =
  | 'ESTRUTURA'
  | 'FORÇA'
  | 'ROMPIMENTO'
  | 'CONFIRMAÇÃO'
  | 'CONTINUIDADE'
  | 'REVERSÃO'
  | 'REJEIÇÃO'
  | 'FRAQUEZA'
  | 'DECISÃO';

export interface SwrTerminalMessage {
  tag: SwrTerminalTag;
  message: string;
  level: 'info' | 'warn' | 'success';
}

export interface SwrPivotPoint {
  index: number;
  time: number;
  price: number;
  type: 'HIGH' | 'LOW';
  label: 'HH' | 'HL' | 'LH' | 'LL' | 'BASE';
  confirmedAtIndex: number;
}

export interface SwrStructureLevel {
  kind: 'RESISTANCE' | 'SUPPORT' | 'BREAKOUT_ZONE' | 'REJECTION_ZONE';
  price: number;
  lower: number;
  upper: number;
  touches: number;
  rejections: number;
  brokenCount: number;
  lastTouchedTime: number;
}

export interface SwrCandleStrengthMetrics {
  bodySize: number;
  totalRange: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  closePositionRatio: number;
  breakoutDistanceAtr: number;
  closedBeyondStructure: boolean;
  brokenStructuresCount: number;
  followThroughConfirmed: boolean;
  volumeRatio: number | null;
  volumeReliable: boolean;
  atrRatio: number;
  isWickOnlyPierce: boolean;
  classification: SwrCandleStrengthClass;
  score: number;
  reason: string;
}

export interface SwrSidePressureAssessment {
  side: 'COMPRA' | 'VENDA';
  strong: boolean;
  label: 'COMPRA FORTE' | 'VENDA FORTE' | 'NEUTRO';
  score: number;
  activeZoneReaction: boolean;
  priorMoveFailure: boolean;
  rejectionConfirmed: boolean;
  brokeOpposingStructure: boolean;
  continuityConfirmed: boolean;
  reasons: string[];
}

export interface SwrDoublePositionContext {
  evaluated: boolean;
  identified: boolean;
  type: 'COMPRA' | 'VENDA' | 'NONE';
  nearOpposingZone: boolean;
  isWeaknessSignal: boolean;
  isReversalBlockedByTrend: boolean;
  contextualNote: string;
}

export interface StrengthWeaknessReversalSnapshot {
  structure: SwrStructureTrend;
  structureBias: 'ALTA' | 'BAIXA' | 'NEUTRO';
  activeSupport: number;
  activeResistance: number;
  lastConfirmedHigh: SwrPivotPoint | null;
  lastConfirmedLow: SwrPivotPoint | null;
  recentPivots: SwrPivotPoint[];
  keyLevels: SwrStructureLevel[];
  candleStrength: SwrCandleStrengthMetrics;
  buyAssessment: SwrSidePressureAssessment;
  sellAssessment: SwrSidePressureAssessment;
  breakoutClass: SwrBreakoutClass;
  breakoutDirection: 'ALTA' | 'BAIXA' | 'NENHUM';
  movementClass: SwrMovementClass;
  falseBreakoutDetected: boolean;
  falseBreakoutReason: string | null;
  doublePositionContext: SwrDoublePositionContext;
  windowState: SwrWindowState;
  windowBarsElapsed: number;
  windowMaxBars: number;
  decision: 'CALL' | 'PUT' | 'HOLD';
  approved: boolean;
  qualityScore: number;
  primaryReason: string;
  terminalMessages: SwrTerminalMessage[];
  lastClosedCandleTime: number;
}

export interface SwrBacktestMetrics {
  totalSignalsEvaluated: number;
  confirmedBreakouts: {
    trades: number;
    wins: number;
    losses: number;
    winRatePercent: number;
    netProfit: number;
  };
  falseBreakouts: {
    detectedCount: number;
    blockedCount: number;
    counterfactualTrades: number;
    counterfactualWins: number;
    counterfactualLosses: number;
    counterfactualWinRatePercent: number;
    counterfactualNetProfit: number;
  };
  continuations: {
    trades: number;
    wins: number;
    losses: number;
    winRatePercent: number;
    netProfit: number;
  };
  reversals: {
    trades: number;
    wins: number;
    losses: number;
    winRatePercent: number;
    netProfit: number;
  };
  byExpiration: BacktestBucketMetric[];
  trainVsValidationNote: string;
}

export interface IndependentModuleVote {
  moduleId: IndependentModuleId;
  moduleName: string;
  vote: 'CALL' | 'PUT' | 'HOLD';
  applicable: boolean;
  mandatory: boolean;
  reason: string;
}

export type InternalFlowDirection = 'COMPRADOR' | 'VENDEDOR' | 'NEUTRO';

export type AntiLossFlowWindowState =
  | 'INATIVO'
  | 'AGUARDANDO_CONFIRMACAO'
  | 'CONFIRMADO'
  | 'EXPIRADO'
  | 'INVALIDADO';

export interface InternalValidationStep {
  step: number;
  name: string;
  passed: boolean;
  detail: string;
}

export interface AntiLossFlowSnapshot {
  active: boolean;
  flow: InternalFlowDirection;
  flowStrength: number; // 0..100
  manipulationDetected: boolean;
  manipulationReason: string | null;
  closedCandlesVerified: boolean;
  lastClosedCandleTime: number;
  confirmationWindowState: AntiLossFlowWindowState;
  confirmationCandlesElapsed: number; // 0..2
  confirmationWindowMaxCandles: number; // 2
  decision: 'CALL' | 'PUT' | 'HOLD';
  approved: boolean;
  validationState: 'APROVADA' | 'REJEITADA';
  steps: InternalValidationStep[];
  reason: string;
}

export interface InternalEngineStatus {
  motorStatus: 'ATIVO' | 'PAUSADO' | 'INATIVO';
  serviceAlive?: boolean;
  analysisActive?: boolean;
  scannerActive?: boolean;
  entryAuthorized?: boolean;
  executingTrade?: boolean;
  entryBlockReason?: string | null;
  authorizedSignalId?: string | null;
  regime: MarketRegimeType;
  trendVote: IndicatorFamilyVote;
  adx14?: number;
  adxClassification?: 'FRACA' | 'INTERMEDIA' | 'FORTE';
  rsi14?: number;
  stochK?: number;
  stochD?: number;
  macdVote?: IndicatorFamilyVote;
  volatilityLabel: string;
  volatilityAcceptable: boolean;
  agreedFamiliesCount: number;
  closedCandlesCount: number;
  requiredCandlesCount: number;
  flow: InternalFlowDirection;
  antiLossFlowActive: boolean;
  manipulationDetected: boolean;
  decision: 'CALL' | 'PUT' | 'HOLD';
  validationState: 'APROVADA' | 'REJEITADA';
  confirmationWindowState: AntiLossFlowWindowState;
  confirmationCandlesElapsed: number;
  moduleVotes: IndependentModuleVote[];
  strengthWeakness?: {
    structure: SwrStructureTrend;
    candleStrength: SwrCandleStrengthClass;
    breakoutClass: SwrBreakoutClass;
    movementClass: SwrMovementClass;
    windowState: SwrWindowState;
    decision: 'CALL' | 'PUT' | 'HOLD';
    qualityScore: number;
    primaryReason: string;
    latestTerminalLine: string;
  };
  asset: string | null;
  confidenceScore: number;
  technicalScore?: number;
  scoreEvaluation?: TechnicalScoreEvaluation;
  empiricalStats?: EmpiricalValidityStats;
  autoEntryStatus?: ConfluenceAutoEntryState;
  confirmedModules?: string[];
  conflictingModules?: string[];
  reason: string;
  steps: InternalValidationStep[];
  checkedAt: number;
}

export interface SessionSnapshot {
  authenticated: boolean;
  broker: BrokerId;
  userEmail: string;
  userName: string;
  connectionStatus: ConnectionStatus;
  connectionError: string | null;
  accountMode: AccountMode;
  balances: BrokerBalance[];
  activeBalance: BrokerBalance | null;
  realAccountConfirmed: boolean;
  demoValidated: boolean;
  botStatus: BotStatus;
  botStopReason: string | null;
  currentlyAnalyzingAsset: string | null;
  forexBotStatus: BotStatus;
  forexStopReason: string | null;
  forexCurrentlyAnalyzingAsset: string | null;
  selectedMarket: MarketType;
  executionStateSnapshot: ExecutionManagerSnapshot;
  stateVersion: number;
  controlNotice?: ExecutionControlNotice;
  config: BotConfig;
  riskStats: RiskStats;
  forexRiskStats: ForexRiskStats;
  availableAssets: AssetMarketInfo[];
  latestAnalysis: Record<string, TradeSignalAnalysis>;
  latestForexAnalysis: Record<string, ForexIntelligenceAnalysis>;
  chartCandles: Record<string, Candle[]>;
  trades: TradeRecord[];
  forexPositions: ForexPositionRecord[];
  blockedOperations: BlockedOperationRecord[];
  analysisHistory: AnalysisHistoryItem[];
  events: EventLogItem[];
  patternStats?: PatternPerformanceStat[];
  priceActionLearningStats?: PriceActionLearningStat[];
  diagnostics?: BotDiagnostics;
  operationalMemory?: OperationalMemoryEntry[];
  strategyMetrics?: StrategyPerformanceMetric[];
  catalogEntries?: CatalogEntry[];
  catalogSummary?: CatalogStrategySummary[];
  mhiStats?: MhiStats;
  mhiSnapshot?: MhiSnapshot | null;
  lastBacktestReport?: BacktestReport | null;
  pendingOpportunity?: PendingEntryOpportunity | null;
  internalEngineStatus?: InternalEngineStatus;
  appVersion?: string;
  syncStatus?: SyncStatus;
  syncSeq?: number;
  syncSessionId?: string;
  syncEventId?: string;
  syncSource?: SyncSource;
  syncUpdatedAt?: number;
  brokerCapabilities?: BrokerCapabilities;
  totalTradesCount?: number;
  entryTiming?: EntryTimingSnapshot;
  majorityStats?: MajorityVoteLearningStats;
  tradingKnowledge?: TradingKnowledgeEntry[];
  scannerTelemetry?: ScannerTelemetrySnapshot;
  marketSeparatedStats?: MarketSeparatedStat[];
  activeSignalCards?: LiveSignalCard[];
  candleRemainingSec?: number;
  brokerClockSynced?: boolean;
  serverTimestamp: number;
  serverTimestampMs?: number;
}

// ============================================================
// GUANY AI — CONTINUOUS LEARNING & PATTERN DISCOVERY SYSTEM
// ============================================================

export type AiPatternStatus = 'EXPERIMENTAL' | 'VALIDATED' | 'DEGRADING' | 'RETIRED';

export type AiDataSplit = 'TRAIN' | 'VALIDATION';

export type AiDecisionOutcome = 'AUTHORIZED' | 'REJECTED' | 'HOLD';

export type AiEnvironment = 'REAL' | 'DEMO' | 'BACKTEST' | 'SIMULATION';

export interface AiFeatureVector {
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  directionNumeric: number; // -1, 0, 1
  momentumSlope: number; // normalized -1..1
  volatilityNorm: number; // 0..1
  consecutiveSameColor: number; // 0..1 normalized (count / 6)
  breakoutScore: number; // 0..1
  fakeBreakoutFlag: number; // 0 or 1
  rejectionScore: number; // 0..1
  strengthLossScore: number; // 0..1
  reversalScore: number; // 0..1
  lateralizationScore: number; // 0..1
  distToHighNorm: number; // 0..1
  distToLowNorm: number; // 0..1
  freeSpaceNorm: number; // 0..1
  lotPresentScore: number; // 0..1
  defenseProximityScore: number; // 0..1
  hourBucket: number; // 0..1 (hourUtc / 23)
  marketRegimeNumeric: number; // 0 = lateral, 0.5 = bearish, 1 = bullish
}

export interface AiObservationRecord {
  id: string;
  environment?: AiEnvironment;
  asset: string;
  marketCategory: MarketCategory;
  timeframeSeconds: number;
  durationMinutes: number;
  candleTime: number;
  hourUtc: number;
  open: number;
  high: number;
  low: number;
  close: number;
  color: 'VERDE' | 'VERMELHA' | 'NEUTRA';
  bodySize: number;
  bodyRatio: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  sequenceTag: string;
  velocity: number;
  strengthLabel: string;
  breakoutDetected: boolean;
  fakeBreakoutDetected: boolean;
  priceRejectionDetected: boolean;
  continuationDetected: boolean;
  strengthLossDetected: boolean;
  reversalDetected: boolean;
  lateralizationDetected: boolean;
  prevHigh: number;
  prevLow: number;
  defenseRegion: string | null;
  lotContext: string | null;
  freeSpaceRatio: number;
  volatility: number;
  marketContext: string;
  participatingStrategies: ConcreteStrategyId[];
  potentialDirection: TradeDirection | 'HOLD';
  decision: AiDecisionOutcome;
  tradeId: string | null;
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | 'PENDING' | 'UNTRADED';
  observedOutcome: 'WIN' | 'LOSS' | 'EQUAL' | null;
  scenarioId: string | null;
  similarityScore: number;
  comboKey: string | null;
  pullbackDetected?: boolean;
  priceRegion?: string | null;
  supportResistanceJson?: string | null;
  rejectionReason?: string | null;
  featureVector: AiFeatureVector;
  dataSplit: AiDataSplit;
  observedAt: number;
}

export interface AiScenarioRecord {
  id: string;
  environment?: AiEnvironment;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  sequenceTag: string;
  marketContext: string;
  priceRegion?: string | null;
  confirmations?: string[];
  invalidations?: string[];
  lastOutcome?: 'WIN' | 'LOSS' | 'EQUAL' | null;
  observedAssets?: string[];
  observedTimeframes?: number[];
  knowledgeVersion?: number;
  potentialDirection: TradeDirection | 'HOLD';
  participatingStrategies: ConcreteStrategyId[];
  centroidFeatures: AiFeatureVector;
  sampleDifferences: string[];
  status: AiPatternStatus;
  occurrences: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  rejectedCount: number;
  observedWins: number;
  observedLosses: number;
  winRatePercent: number;
  observedWinRatePercent: number;
  recentWinRatePercent: number;
  trainWins: number;
  trainTotal: number;
  valWins: number;
  valTotal: number;
  cumulativeProfit: number;
  statisticalConfidence: number; // Wilson lower bound 0..100
  isDegrading: boolean;
  discoveredByAi: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface AiCombinationRecord {
  id: string;
  environment?: AiEnvironment;
  strategyKey: string;
  strategyIds: ConcreteStrategyId[];
  strategyNames: string[];
  direction: TradeDirection;
  asset: string;
  timeframeSeconds: number;
  occurrences: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  observedWins: number;
  observedLosses: number;
  winRatePercent: number;
  baselineMaxIndividualWinRate: number;
  synergyDelta: number;
  correlationWarning: boolean;
  correlationNote: string | null;
  cumulativeProfit: number;
  statisticalConfidence: number;
  status: AiPatternStatus;
  lastSeenAt: number;
}

export interface AiStrategyInsightRecord {
  strategyId: ConcreteStrategyId;
  strategyName: string;
  totalObservations: number;
  totalTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number;
  recentWinRatePercent: number;
  cumulativeProfit: number;
  statisticalConfidence: number;
  bestAssets: Array<{ asset: string; trades: number; winRate: number }>;
  worstAssets: Array<{ asset: string; trades: number; winRate: number }>;
  bestTimeframes: Array<{ timeframeSeconds: number; trades: number; winRate: number }>;
  bestHoursUtc: Array<{ hourUtc: number; trades: number; winRate: number }>;
  worstConditions: string[];
  consistentPatterns: string[];
  degradingPatterns: string[];
  learnedRejectConditions: string[];
  needsMoreObservations: boolean;
  driftDetected: boolean;
  sampleWarning: string | null;
}

export interface AiDecisionLogRecord {
  id: string;
  environment?: AiEnvironment;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  direction: TradeDirection | 'HOLD';
  technicalScore: number;
  historicalWinRate: number | null;
  statisticalConfidence: number;
  sampleSize: number;
  sampleStatus: 'INSUFICIENTE' | 'MODERADA' | 'CONFIAVEL';
  similarityScore: number;
  recognizedScenarioId: string | null;
  recognizedComboKey: string | null;
  participatingStrategies: ConcreteStrategyId[];
  decision: AiDecisionOutcome;
  reasons: string[];
  historicalReference: string;
  tradeId: string | null;
  outcome: 'WIN' | 'LOSS' | 'EQUAL' | 'PENDING' | null;
  createdAt: number;
}

export interface AiModelVersionRecord {
  id: string;
  environment?: AiEnvironment;
  version: number;
  source: 'ONLINE_LEARNING' | 'HISTORICAL_TRAINING' | 'ROLLBACK';
  isActive: boolean;
  trainSamples: number;
  valSamples: number;
  trainWinRate: number;
  valWinRate: number;
  recentWinRate: number;
  driftDetected: boolean;
  weights: Record<string, number>;
  notes: string;
  createdAt: number;
}

export type AiImaginedScenarioType =
  | 'REJEICAO_REVERSAO'
  | 'ROMPIMENTO_CONTINUACAO'
  | 'FALSO_ROMPIMENTO_RETORNO'
  | 'LATERALIZACAO';

export type AiImaginedScenarioStatus = 'IMAGINADO' | 'CONFIRMADO' | 'INVALIDADO' | 'PARCIAL';

export interface AiImaginedScenarioRecord {
  id: string;
  environment: AiEnvironment;
  asset: string;
  timeframeSeconds: number;
  candleTime: number;
  priceRegion: string | null;
  scenarioType: AiImaginedScenarioType;
  title: string;
  predictedDirection: TradeDirection | 'HOLD';
  evidences: string[];
  confirmations: string[];
  invalidations: string[];
  matchedScenarioIds: string[];
  historicalWinRate: number | null;
  historicalOccurrences: number;
  similarityScore: number;
  isCertainty: false;
  status: AiImaginedScenarioStatus;
  actualDirection: TradeDirection | 'EQUAL' | null;
  resolvedClose: number | null;
  comparisonNote: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface AiLiveTradeTrackingRecord {
  id: string;
  environment: AiEnvironment;
  tradeId: string;
  asset: string;
  timeframeSeconds: number;
  durationMinutes: number;
  strategyId: ConcreteStrategyId | null;
  direction: TradeDirection;
  entryPrice: number;
  currentPrice: number | null;
  maxFavorableExcursion: number;
  maxAdverseExcursion: number;
  stillValid: boolean;
  entryConditions: string[];
  invalidationConditions: string[];
  checkpoints: Array<{ timestamp: number; price: number; delta: number; stillValid: boolean; note: string }>;
  imaginedScenarioIds: string[];
  scenarioId: string | null;
  predictedThesis: string;
  confirmedOutcome: 'WIN' | 'LOSS' | 'EQUAL' | null;
  profit: number | null;
  whatWorked: string[];
  whatFailed: string[];
  lessonSummary: string | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}

export interface AiStrategyMemoryRecord {
  id: string;
  strategyId: ConcreteStrategyId;
  strategyName: string;
  version: number;
  totalObservations: number;
  executedTrades: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePercent: number;
  bestContexts: string[];
  worstContexts: string[];
  learnedLessons: string[];
  confirmedRules: string[];
  observedAssets: string[];
  observedTimeframes: number[];
  lastTradeOutcome: 'WIN' | 'LOSS' | 'EQUAL' | null;
  lastUpdatedAt: number;
}

export interface AiKnowledgeVersionRecord {
  id: string;
  entityType: 'SCENARIO' | 'STRATEGY' | 'PATTERN' | 'MODEL' | 'BACKUP';
  entityId: string;
  version: number;
  changeReason: string;
  previousState: Record<string, unknown> | null;
  newState: Record<string, unknown>;
  createdAt: number;
}

export interface AiBackupRecord {
  id: string;
  filePath: string;
  sizeBytes: number;
  status: 'OK' | 'ERROR';
  errorMessage: string | null;
  summaryJson: {
    candles: number;
    observations: number;
    scenarios: number;
    imaginedScenarios: number;
    strategyMemories: number;
    knowledgeVersions: number;
  };
  createdAt: number;
}

export interface AiDatabaseHealth {
  available: boolean;
  status: 'SAUDAVEL' | 'ATENCAO' | 'INDISPONIVEL';
  dbPath: string;
  sizeBytes: number;
  lastWriteAt: number | null;
  lastError: string | null;
  lastBackupAt: number | null;
  lastBackupStatus: 'OK' | 'ERROR' | 'PENDENTE';
  lastBackupPath: string | null;
}

export interface AiKnowledgeConsultationResult {
  asset: string;
  timeframeSeconds: number;
  priceReading: string;
  activeStrategy: ConcreteStrategyId | null;
  similarScenarios: Array<{
    scenario: AiScenarioRecord;
    similarityScore: number;
    differences: string[];
  }>;
  strategyMemory: AiStrategyMemoryRecord | null;
  imaginedScenarios: AiImaginedScenarioRecord[];
  confirmations: string[];
  invalidations: string[];
  advisoryNotes: string[];
  savedExperienceId: string | null;
}

export interface AiEvaluationResult {
  allowed: boolean;
  decision: AiDecisionOutcome;
  technicalScore: number;
  historicalWinRate: number | null;
  statisticalConfidence: number;
  sampleSize: number;
  sampleStatus: 'INSUFICIENTE' | 'MODERADA' | 'CONFIAVEL';
  similarityScore: number;
  recognizedScenarioId: string | null;
  recognizedComboKey: string | null;
  comboSynergyDelta: number | null;
  unfavorableConditions: string[];
  reasons: string[];
  historicalReference: string;
  observationId: string | null;
  decisionLogId: string;
}

export interface AiAuditSnapshot {
  authorizedCount: number;
  rejectedCount: number;
  holdCount: number;
  rejectedCounterfactualWins: number;
  rejectedCounterfactualLosses: number;
  rejectionReasons: Array<{ reason: string; count: number }>;
  executionErrors: Array<{ timestamp: number; asset: string; message: string; category?: string | null }>;
  syncIssues: Array<{ timestamp: number; asset: string; status: string; message: string }>;
  persistedCandlesCount: number;
}

export interface AiDashboardSnapshot {
  environmentFilter: AiEnvironment | 'ALL';
  environmentBreakdown: Record<AiEnvironment, { observations: number; trades: number; winRatePercent: number }>;
  learning: {
    state: 'ATIVA' | 'EM_APRENDIZAGEM' | 'DERIVA_DETETADA' | 'AGUARDANDO_DADOS';
    totalObservations: number;
    untradedObservations: number;
    catalogedScenarios: number;
    newExperimentalPatterns: number;
    validatedPatterns: number;
    combinationsIdentified: number;
    activeModelVersion: number;
    trainSamples: number;
    valSamples: number;
    lastObservationAt: number | null;
    accumulatedExperiences: number;
    recoveredPastScenariosCount: number;
    activeStrategyMemoriesCount: number;
    imaginedScenariosCount: number;
    evolutionSeries: Array<{
      bucketLabel: string;
      observations: number;
      trades: number;
      winRatePercent: number;
    }>;
  };
  performance: {
    favorableScenarios: AiScenarioRecord[];
    unfavorableScenarios: AiScenarioRecord[];
    observedWinRatePercent: number;
    executedWinRatePercent: number;
    executedTradesTotal: number;
    executedWins: number;
    executedLosses: number;
    executedDraws: number;
    cumulativeProfit: number;
    byStrategy: AiStrategyInsightRecord[];
    byAsset: Array<{ asset: string; trades: number; wins: number; losses: number; draws: number; winRatePercent: number; profit: number }>;
    byTimeframe: Array<{ timeframeSeconds: number; trades: number; wins: number; losses: number; draws: number; winRatePercent: number; profit: number }>;
  };
  discoveries: {
    workingPatterns: AiScenarioRecord[];
    failingPatterns: AiScenarioRecord[];
    bestCombinations: AiCombinationRecord[];
    experimentalScenarios: AiScenarioRecord[];
    degradingPatterns: AiScenarioRecord[];
  };
  decisions: AiDecisionLogRecord[];
  imaginedScenarios: AiImaginedScenarioRecord[];
  liveTradeLessons: AiLiveTradeTrackingRecord[];
  strategyMemories: AiStrategyMemoryRecord[];
  knowledgeVersions: AiKnowledgeVersionRecord[];
  backups: AiBackupRecord[];
  databaseHealth: AiDatabaseHealth;
  audit: AiAuditSnapshot;
  modelVersions: AiModelVersionRecord[];
  activeModel: AiModelVersionRecord | null;
}

export type AiVideoStudyStatus =
  | 'AGUARDANDO_ESTUDO'
  | 'EM_ANALISE'
  | 'ESTUDADO'
  | 'CONHECIMENTO_EXTRAIDO'
  | 'A_VALIDAR'
  | 'VALIDADO'
  | 'COM_ERROS_LEITURA';

export interface AiVideoStudyRecord {
  id: string;
  userKey: string;
  environment: AiEnvironment;
  title: string;
  sourceType: 'FILE' | 'URL' | 'TEXT_NOTE';
  sourceUrlOrPath: string;
  strategyCategory: ConcreteStrategyId | 'OUTROS';
  status: AiVideoStudyStatus;
  professorOrSource: string;
  durationSeconds: number;
  transcriptJson: Array<{ timestampSec: number; speaker?: string; text: string }>;
  extractedRules: {
    entryRules: string[];
    exitRules: string[];
    confirmations: string[];
    invalidations: string[];
    timeframes: string[];
    examples: Array<{ scenario: string; outcome: string; note: string }>;
    mistakesToAvoid: string[];
    keyTimestamps: Array<{ timeSec: number; title: string; notes: string }>;
  };
  visualAnalysisNotes: string[];
  comprehensionScorePercent: number;
  validatedByUser: boolean;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

