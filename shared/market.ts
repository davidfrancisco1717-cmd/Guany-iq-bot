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
    case 'DERIV':
      return 'Deriv';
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
    case 'DERIV':
      return 'app.deriv.com';
    case 'IQ_OPTION':
    default:
      return 'iqoption.com';
  }
}

export const DERIV_LOGO_URL =
  '/assets/aistudio/IMG_386f0333-cbff-4827-b051-08cbea72cc50_6dd6b005.jpg';

export function getBrokerLogoUrl(broker: BrokerId | undefined): string {
  switch (broker) {
    case 'EXNOVA':
      return '/assets/aistudio/IMG_443b7772-42c4-46ae-876b-f182d519feba_a85cbb43.png';
    case 'POLARIUM':
      return '/assets/aistudio/IMG_40fff206-0b3b-4c2b-86a0-09c5e3eea104_51ed31e6.png';
    case 'QUOTEX':
      return '/assets/aistudio/IMG_2c644beb-91a8-4624-bf71-9766b41e69fe_d417cbbb.png';
    case 'BULLEX':
      return '/assets/aistudio/IMG_0345f077-f447-4398-824e-3b8161d58c30_96660e43.png';
    case 'POCKET_OPTION':
      return '/assets/aistudio/IMG_81fcef9a-adde-4060-878a-53c28e5fb114_727b3b03.png';
    case 'DERIV':
      return DERIV_LOGO_URL;
    case 'IQ_OPTION':
    default:
      return '/assets/aistudio/IMG_018fd7bb-9a4e-4d05-b487-c7242b02f17c_7744b956.jpg';
  }
}
