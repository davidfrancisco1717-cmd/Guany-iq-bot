export type BrokerId = 'IQ_OPTION' | 'EXNOVA' | 'POLARIUM' | 'QUOTEX' | 'BULLEX' | 'POCKET_OPTION';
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

export interface ExecutionManagerSnapshot {
  selectedMarket: MarketType;
  activeMotor: ExecutionMotorName;
  operationalState: CentralExecutionState;
  executionId: string | null;
  startedAt: number | null;
  updatedAt: number;
  lastError: string | null;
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
  | 'WYCKOFF';
export type ConcreteStrategyId = Exclude<StrategyId, 'AUTO'>;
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
  category: 'FOREX' | 'OTC' | 'CRYPTO' | 'COMMODITIES';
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

export interface IndicatorSnapshot {
  ema9: number;
  ema21: number;
  rsi14: number;
  macdLine: number;
  macdSignal: number;
  macdHistogram: number;
  bbUpper: number;
  bbMiddle: number;
  bbLower: number;
  bbBandwidthPercent: number;
  atr14: number;
  supportLevel: number;
  resistanceLevel: number;
  trend: 'ALTA' | 'BAIXA' | 'LATERAL';
  structure: string;
  volatilityState: 'IDEAL' | 'BAIXA' | 'EXTREMA';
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
  diagnosticsSummary?: string;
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

export interface TradeRecord {
  id: string;
  signalId?: string | null;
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
  openedAt: number; // ms
  closedAt: number | null; // ms
}

export type SyncSource =
  | 'IQ_OPTION_WS'
  | 'IQ_OPTION_REST'
  | 'QUOTEX_WS'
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
  adx14: number;
  adxClassification: 'FRACA' | 'INTERMEDIA' | 'FORTE';
  rsi14: number;
  stochK: number;
  stochD: number;
  macdVote: IndicatorFamilyVote;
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
  serverTimestamp: number;
  serverTimestampMs?: number;
}
