import type { AssetMarketInfo } from '../../shared/types.ts';

export interface ActiveDefinition {
  id: number;
  name: string;
  category: AssetMarketInfo['category'];
}

export function normalizeIQSymbol(rawName: string): string {
  const trimmed = String(rawName || '').trim();
  if (!trimmed) return '';
  const withoutPrefix = trimmed.includes('.') ? trimmed.split('.').pop() || trimmed : trimmed;
  let upper = withoutPrefix
    .toUpperCase()
    .replace(/[()]/g, '')
    .replace(/\s+/g, '')
    .replace(/\//g, '');
  if (upper.endsWith('-OP')) {
    upper = upper.slice(0, -3);
  }
  if (upper.endsWith('_OTC')) {
    upper = `${upper.slice(0, -4)}-OTC`;
  } else if (upper.endsWith('OTC') && !upper.endsWith('-OTC') && upper.length > 3) {
    upper = `${upper.slice(0, -3)}-OTC`;
  }
  return upper;
}

export function inferIQCategory(symbol: string): AssetMarketInfo['category'] {
  const upper = symbol.toUpperCase();
  if (upper.includes('OTC')) return 'OTC';
  if (
    upper.includes('BTC') ||
    upper.includes('ETH') ||
    upper.includes('LTC') ||
    upper.includes('XRP') ||
    upper.includes('SOL') ||
    upper.includes('ADA') ||
    upper.includes('DOGE') ||
    upper.includes('BNB') ||
    upper.includes('DOT') ||
    upper.includes('AVAX') ||
    upper.includes('LINK') ||
    upper.includes('MATIC') ||
    upper.includes('SHIB') ||
    upper.includes('TON') ||
    upper.includes('TRX') ||
    upper.includes('EOS') ||
    upper.includes('DASH') ||
    upper.includes('ZEC')
  ) {
    return 'CRYPTO';
  }
  if (
    upper.includes('XAU') ||
    upper.includes('XAG') ||
    upper.includes('OIL') ||
    upper.includes('UKOIL') ||
    upper.includes('USOIL') ||
    upper.includes('BRENT') ||
    upper.includes('WTI') ||
    upper.includes('GOLD') ||
    upper.includes('SILVER') ||
    upper.includes('NATGAS') ||
    upper.includes('COPPER') ||
    upper.includes('PLATINUM')
  ) {
    return 'COMMODITIES';
  }
  if (
    /(SP500|S&P|US500|US30|WALLST|DOW|NAS100|US100|TECH100|NDX|UK100|FTSE|GER30|GER40|DAX|FRA40|CAC|ESP35|IBEX|JP225|NIKKEI|ASX200|HK50|HSI|RUSSELL|VIX|EU50|STOXX|AEX|SMI)/.test(
      upper,
    )
  ) {
    return 'INDICES';
  }
  if (
    /(AAPL|APPLE|AMZN|AMAZON|GOOGL|GOOGLE|MSFT|MICROSOFT|TSLA|TESLA|META|FB|NVDA|NVIDIA|NFLX|NETFLIX|BABA|ALIBABA|INTC|INTEL|IBM|JPM|KO|COCA|MCD|BA|BOEING|DIS|DISNEY|SNAP|SPOT|AMD|ORCL|PYPL|VISA|MA|WMT|PG|NIKE|NKE|ADBE|CRM|UBER|COIN|ZM|PLTR|PFIZER|PFE|CITI|GS|BAC|TSM)/.test(
      upper,
    )
  ) {
    return 'STOCKS';
  }
  return 'FOREX';
}

// Active IDs directly verified from iqoptionapi/constants.py (v6.8.9.1)
export const IQ_ACTIVES: ActiveDefinition[] = [
  { id: 1, name: 'EURUSD', category: 'FOREX' },
  { id: 2, name: 'EURGBP', category: 'FOREX' },
  { id: 3, name: 'GBPJPY', category: 'FOREX' },
  { id: 4, name: 'EURJPY', category: 'FOREX' },
  { id: 5, name: 'GBPUSD', category: 'FOREX' },
  { id: 6, name: 'USDJPY', category: 'FOREX' },
  { id: 7, name: 'AUDCAD', category: 'FOREX' },
  { id: 8, name: 'NZDUSD', category: 'FOREX' },
  { id: 72, name: 'USDCHF', category: 'FOREX' },
  { id: 99, name: 'AUDUSD', category: 'FOREX' },
  { id: 100, name: 'USDCAD', category: 'FOREX' },
  { id: 101, name: 'AUDJPY', category: 'FOREX' },
  { id: 102, name: 'GBPCAD', category: 'FOREX' },
  { id: 103, name: 'GBPCHF', category: 'FOREX' },
  { id: 104, name: 'GBPAUD', category: 'FOREX' },
  { id: 105, name: 'EURCAD', category: 'FOREX' },
  { id: 106, name: 'CHFJPY', category: 'FOREX' },
  { id: 107, name: 'CADCHF', category: 'FOREX' },
  { id: 108, name: 'EURAUD', category: 'FOREX' },
  { id: 212, name: 'EURNZD', category: 'FOREX' },
  { id: 945, name: 'CADJPY', category: 'FOREX' },
  { id: 946, name: 'EURCHF', category: 'FOREX' },
  { id: 947, name: 'GBPNZD', category: 'FOREX' },

  // OTC (available during weekends & extended hours)
  { id: 76, name: 'EURUSD-OTC', category: 'OTC' },
  { id: 77, name: 'EURGBP-OTC', category: 'OTC' },
  { id: 78, name: 'USDCHF-OTC', category: 'OTC' },
  { id: 79, name: 'EURJPY-OTC', category: 'OTC' },
  { id: 80, name: 'NZDUSD-OTC', category: 'OTC' },
  { id: 81, name: 'GBPUSD-OTC', category: 'OTC' },
  { id: 84, name: 'GBPJPY-OTC', category: 'OTC' },
  { id: 85, name: 'USDJPY-OTC', category: 'OTC' },
  { id: 86, name: 'AUDCAD-OTC', category: 'OTC' },

  // Commodities & Crypto
  { id: 74, name: 'XAUUSD', category: 'COMMODITIES' },
  { id: 75, name: 'XAGUSD', category: 'COMMODITIES' },
  { id: 816, name: 'BTCUSD', category: 'CRYPTO' },
  { id: 818, name: 'ETHUSD', category: 'CRYPTO' },
  { id: 819, name: 'LTCUSD', category: 'CRYPTO' },
  { id: 817, name: 'XRPUSD', category: 'CRYPTO' },
];

export const ACTIVE_BY_NAME = new Map<string, ActiveDefinition>(
  IQ_ACTIVES.map((item) => [item.name, item]),
);

export const ACTIVE_BY_ID = new Map<number, ActiveDefinition>(
  IQ_ACTIVES.map((item) => [item.id, item]),
);
