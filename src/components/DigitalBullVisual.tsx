import { memo } from 'react';
import { useBrokerTheme } from '../context/ThemeContext.tsx';

export const GuanyBrandLogo = memo(function GuanyBrandLogo({
  className = 'w-10 h-10',
}: {
  className?: string;
}) {
  const { theme } = useBrokerTheme();
  const gradId = `guany-logo-grad-${theme.id}`;

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="8" y1="56" x2="56" y2="8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={theme.accentSecondary} />
          <stop offset="100%" stopColor={theme.accentNeon} />
        </linearGradient>
      </defs>
      {/* Rising bars matching GUANY IQ BOT emblem */}
      <rect x="10" y="42" width="8" height="12" rx="1.5" fill={`url(#${gradId})`} opacity="0.85" />
      <rect x="22" y="34" width="8" height="20" rx="1.5" fill={`url(#${gradId})`} opacity="0.92" />
      <rect x="34" y="25" width="8" height="29" rx="1.5" fill={`url(#${gradId})`} />
      <rect x="46" y="16" width="8" height="38" rx="1.5" fill={`url(#${gradId})`} />
      {/* Upward momentum trajectory arrow */}
      <path
        d="M8 38C19 31 32 21 50 9"
        stroke={theme.accentNeon}
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path d="M40 8L53 7L51 20L40 8Z" fill={theme.accentNeon} />
    </svg>
  );
});

const CANDLES = [
  { x: 256, y: 185, h: 24, wickTop: 175, wickBot: 222, bull: false },
  { x: 274, y: 162, h: 36, wickTop: 150, wickBot: 206, bull: true },
  { x: 292, y: 174, h: 22, wickTop: 164, wickBot: 208, bull: false },
  { x: 310, y: 142, h: 42, wickTop: 130, wickBot: 192, bull: true },
  { x: 328, y: 120, h: 34, wickTop: 108, wickBot: 166, bull: true },
  { x: 346, y: 128, h: 26, wickTop: 118, wickBot: 168, bull: false },
  { x: 364, y: 98, h: 46, wickTop: 84, wickBot: 154, bull: true },
  { x: 382, y: 74, h: 44, wickTop: 60, wickBot: 130, bull: true },
  { x: 400, y: 84, h: 24, wickTop: 72, wickBot: 120, bull: false },
  { x: 418, y: 52, h: 48, wickTop: 38, wickBot: 110, bull: true },
  { x: 436, y: 34, h: 38, wickTop: 20, wickBot: 84, bull: true },
];

export const DigitalBullVisual = memo(function DigitalBullVisual() {
  const { theme } = useBrokerTheme();
  const accent = theme.accentNeon;
  const secondary = theme.accentSecondary;
  const bearTone = theme.id === 'BULLEX' ? '#737373' : '#B97864';
  const bearDark = theme.id === 'BULLEX' ? '#404040' : '#6A3E32';

  return (
    <div className="relative w-full h-full min-h-[300px] select-none pointer-events-none overflow-hidden">
      {/* Ambient broker-tinted radial glow */}
      <div
        className="absolute inset-0 transition-all duration-300"
        style={{
          background: `radial-gradient(ellipse 65% 60% at 48% 42%, ${theme.accentSoftStrong}, ${theme.accentSoft} 52%, transparent 78%)`,
        }}
      />

      <svg
        viewBox="0 0 470 360"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full object-contain"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`bull-dark-${theme.id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={theme.bgElevated} />
            <stop offset="100%" stopColor={theme.bgCanvas} />
          </linearGradient>
          <linearGradient id={`bull-mid-${theme.id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={theme.bgSurface} />
            <stop offset="100%" stopColor={theme.bgPanel} />
          </linearGradient>
          <linearGradient id={`bull-edge-${theme.id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity="0.95" />
            <stop offset="100%" stopColor={secondary} stopOpacity="0.3" />
          </linearGradient>
          <linearGradient id={`candle-bull-${theme.id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity="0.9" />
            <stop offset="100%" stopColor={secondary} stopOpacity="0.35" />
          </linearGradient>
          <linearGradient id={`candle-bear-${theme.id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={bearTone} stopOpacity="0.6" />
            <stop offset="100%" stopColor={bearDark} stopOpacity="0.24" />
          </linearGradient>
        </defs>

        {/* Perspective technical grid lines */}
        <g opacity="0.22" stroke={accent} strokeWidth="0.6">
          <line x1="20" y1="265" x2="460" y2="265" />
          <line x1="20" y1="215" x2="460" y2="215" />
          <line x1="20" y1="165" x2="460" y2="165" />
          <line x1="20" y1="115" x2="460" y2="115" />
          <line x1="240" y1="15" x2="240" y2="300" />
          <line x1="305" y1="15" x2="305" y2="300" />
          <line x1="370" y1="15" x2="370" y2="300" />
          <line x1="435" y1="15" x2="435" y2="300" />
        </g>

        {/* Background rising Japanese candlesticks */}
        <g opacity="0.88">
          {CANDLES.map((c, idx) => (
            <g key={idx}>
              <line
                x1={c.x + 4.5}
                y1={c.wickTop}
                x2={c.x + 4.5}
                y2={c.wickBot}
                stroke={c.bull ? accent : bearTone}
                strokeWidth="1.2"
                strokeOpacity={c.bull ? 0.72 : 0.48}
              />
              <rect
                x={c.x}
                y={c.y}
                width="9"
                height={c.h}
                rx="1"
                fill={c.bull ? `url(#candle-bull-${theme.id})` : `url(#candle-bear-${theme.id})`}
                stroke={c.bull ? accent : bearTone}
                strokeWidth="0.7"
                strokeOpacity={c.bull ? 0.6 : 0.35}
              />
            </g>
          ))}
        </g>

        {/* Subtle circuit aura & glowing network nodes */}
        <g stroke={accent} strokeOpacity="0.28" strokeWidth="0.9">
          <path d="M18 220L82 178L130 198" />
          <path d="M52 278L116 244L170 264" />
          <path d="M192 98L252 64L295 82" />
        </g>

        {/* Polygonal Digital Bull Silhouette (Shoulder, Neck, Head, Horns) */}
        <g>
          <polygon points="10,335 38,215 110,165 152,250 112,335" fill={`url(#bull-dark-${theme.id})`} stroke={accent} strokeOpacity="0.35" strokeWidth="1" />
          <polygon points="38,215 110,165 162,126 176,198 110,235" fill={`url(#bull-mid-${theme.id})`} stroke={accent} strokeOpacity="0.5" strokeWidth="1.1" />
          <polygon points="110,235 176,198 205,275 152,335 112,335" fill={`url(#bull-dark-${theme.id})`} stroke={accent} strokeOpacity="0.3" strokeWidth="1" />
          <polygon points="162,126 226,112 232,168 176,198" fill={`url(#bull-mid-${theme.id})`} stroke={accent} strokeOpacity="0.55" strokeWidth="1.1" />
          <polygon points="176,198 232,168 248,244 205,275" fill={`url(#bull-dark-${theme.id})`} stroke={accent} strokeOpacity="0.4" strokeWidth="1" />

          {/* Back Horn */}
          <polygon points="212,102 222,64 202,42 198,74" fill={`url(#bull-dark-${theme.id})`} stroke={accent} strokeOpacity="0.5" strokeWidth="1" />
          <polygon points="222,64 202,42 184,32 206,54" fill={theme.bgElevated} stroke={accent} strokeOpacity="0.7" strokeWidth="1" />

          {/* Front Horn */}
          <polygon points="236,112 272,98 308,68 292,84 252,118" fill={`url(#bull-mid-${theme.id})`} stroke={accent} strokeOpacity="0.82" strokeWidth="1.2" />
          <polygon points="308,68 326,44 318,64 292,84" fill={theme.bgElevated} stroke={accent} strokeOpacity="0.95" strokeWidth="1.3" />

          {/* Ear & Brow Crown */}
          <polygon points="190,118 226,112 248,128 214,142" fill={theme.bgSurface} stroke={accent} strokeOpacity="0.6" strokeWidth="1" />
          <polygon points="226,112 268,124 278,152 248,148" fill={`url(#bull-mid-${theme.id})`} stroke={accent} strokeOpacity="0.72" strokeWidth="1.2" />

          {/* Forehead & Face Plates */}
          <polygon points="248,148 278,152 296,178 264,186" fill={theme.bgSurface} stroke={accent} strokeOpacity="0.65" strokeWidth="1.1" />
          <polygon points="264,186 296,178 308,214 276,222" fill={`url(#bull-dark-${theme.id})`} stroke={accent} strokeOpacity="0.55" strokeWidth="1.1" />
          <polygon points="232,168 264,186 276,222 248,244" fill={theme.bgPanel} stroke={accent} strokeOpacity="0.48" strokeWidth="1" />

          {/* Snout & Jaw */}
          <polygon points="276,222 308,214 316,238 286,248" fill={theme.bgElevated} stroke={accent} strokeOpacity="0.7" strokeWidth="1.2" />
          <polygon points="248,244 276,222 286,248 262,258" fill={theme.bgPanel} stroke={accent} strokeOpacity="0.45" strokeWidth="1" />

          {/* Dual-stroke glow highlights (zero feGaussianBlur) */}
          <polyline
            points="38,215 110,165 162,126 226,112 272,98 308,68 326,44"
            stroke={accent}
            strokeOpacity="0.22"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            points="38,215 110,165 162,126 226,112 272,98 308,68 326,44"
            stroke={`url(#bull-edge-${theme.id})`}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            points="248,148 278,152 296,178 308,214 316,238"
            stroke={accent}
            strokeOpacity="0.75"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />

          {/* Glowing Bull Eyes */}
          <polygon points="250,156 266,154 261,164 248,162" fill={accent} fillOpacity="0.26" stroke={accent} strokeOpacity="0.35" strokeWidth="3" />
          <polygon points="250,156 266,154 261,164 248,162" fill={accent} />
          <polygon points="282,160 293,160 289,167 280,165" fill={accent} fillOpacity="0.26" stroke={accent} strokeOpacity="0.35" strokeWidth="2.5" />
          <polygon points="282,160 293,160 289,167 280,165" fill={accent} />

          {/* Subtle Neon Nodes */}
          <circle cx="110" cy="165" r="5" fill={accent} fillOpacity="0.22" />
          <circle cx="110" cy="165" r="2.5" fill={accent} />
          <circle cx="162" cy="126" r="4.5" fill={accent} fillOpacity="0.22" />
          <circle cx="162" cy="126" r="2.2" fill={accent} />
          <circle cx="226" cy="112" r="2.2" fill={accent} />
          <circle cx="278" cy="152" r="2" fill={accent} />
          <circle cx="176" cy="198" r="2" fill={accent} opacity="0.75" />
          <circle cx="38" cy="215" r="2.2" fill={accent} opacity="0.85" />
        </g>
      </svg>

      {/* Smooth dark gradient vignette around bottom & edges */}
      <div
        className="absolute inset-x-0 bottom-0 h-28"
        style={{
          background: `linear-gradient(to top, ${theme.bgCanvas} 18%, ${theme.bgOverlay} 58%, transparent 100%)`,
        }}
      />
    </div>
  );
});
