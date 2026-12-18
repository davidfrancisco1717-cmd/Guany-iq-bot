import type { BrokerId, MarketType } from './types.ts';

export function normalizeMarketType(raw: unknown, fallback: MarketType = 'BINARY'): MarketType {
  if (raw === 'FOREX' || raw === 'FOREX_CFD') return 'FOREX';
  if (raw === 'BINARY') return 'BINARY';
  return fallback;
}

export function getMotorForMarket(market: MarketType): 'A Lógica do Preço' | 'SMC & Wyckoff' {
  return market === 'FOREX' ? 'SMC & Wyckoff' : 'A Lógica do Preço';
}

export function getBrokerLabel(broker: BrokerId | undefined): string {
  switch (broker) {
    case 'EXNOVA':
      return 'Exnova';
    case 'POLARIUM':
      return 'Polarium';
    case 'QUOTEX':
      return 'Quotex';
    case 'BULLEX':
      return 'Bullex';
    case 'POCKET_OPTION':
      return 'Pocket Option';
    case 'IQ_OPTION':
    default:
      return 'IQ Option';
  }
}

export function getBrokerDomain(broker: BrokerId | undefined): string {
  switch (broker) {
    case 'EXNOVA':
      return 'exnova.com';
    case 'POLARIUM':
      return 'polariumbroker.com';
    case 'QUOTEX':
      return 'qxbroker.com';
    case 'BULLEX':
      return 'bull-ex.com';
    case 'POCKET_OPTION':
      return 'po.market';
    case 'IQ_OPTION':
    default:
      return 'iqoption.com';
  }
}

