export function GuanyBrandLogo({ className = 'w-10 h-10' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="guany-logo-grad" x1="8" y1="56" x2="56" y2="8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#00A86B" />
          <stop offset="100%" stopColor="#00FF91" />
        </linearGradient>
      </defs>
      {/* Rising bars matching GUANY IQ BOT emblem */}
      <rect x="10" y="42" width="8" height="12" rx="1.5" fill="url(#guany-logo-grad)" opacity="0.85" />
      <rect x="22" y="34" width="8" height="20" rx="1.5" fill="url(#guany-logo-grad)" opacity="0.92" />
      <rect x="34" y="25" width="8" height="29" rx="1.5" fill="url(#guany-logo-grad)" />
      <rect x="46" y="16" width="8" height="38" rx="1.5" fill="url(#guany-logo-grad)" />
      {/* Upward momentum trajectory arrow */}
      <path
        d="M8 38C19 31 32 21 50 9"
        stroke="#00FF91"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path d="M40 8L53 7L51 20L40 8Z" fill="#00FF91" />
    </svg>
  );
}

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

export function DigitalBullVisual() {
  return (
    <div className="relative w-full h-full min-h-[300px] select-none pointer-events-none overflow-hidden">
      {/* Ambient emerald glow */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 65% 60% at 48% 42%, rgba(0, 255, 145, 0.16), rgba(0, 120, 72, 0.06) 52%, transparent 78%)',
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
          <linearGradient id="bull-dark-facet" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#0d261a" />
            <stop offset="100%" stopColor="#030a07" />
          </linearGradient>
          <linearGradient id="bull-mid-facet" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#123826" />
            <stop offset="100%" stopColor="#05120c" />
          </linearGradient>
          <linearGradient id="bull-bright-edge" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#00FF91" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#00A86B" stopOpacity="0.25" />
          </linearGradient>
          <linearGradient id="candle-bull-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#00FF91" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#00A86B" stopOpacity="0.35" />
          </linearGradient>
          <linearGradient id="candle-bear-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#D6866A" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#7C4435" stopOpacity="0.25" />
          </linearGradient>
          <filter id="neon-glow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Perspective technical grid lines */}
        <g opacity="0.2" stroke="#00FF91" strokeWidth="0.6">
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
                stroke={c.bull ? '#00FF91' : '#C47E67'}
                strokeWidth="1.2"
                strokeOpacity={c.bull ? 0.72 : 0.48}
              />
              <rect
                x={c.x}
                y={c.y}
                width="9"
                height={c.h}
                rx="1"
                fill={c.bull ? 'url(#candle-bull-fill)' : 'url(#candle-bear-fill)'}
                stroke={c.bull ? '#00FF91' : '#C47E67'}
                strokeWidth="0.7"
                strokeOpacity={c.bull ? 0.6 : 0.35}
              />
            </g>
          ))}
        </g>

        {/* Subtle circuit aura & glowing network nodes */}
        <g stroke="#00FF91" strokeOpacity="0.28" strokeWidth="0.9">
          <path d="M18 220L82 178L130 198" />
          <path d="M52 278L116 244L170 264" />
          <path d="M192 98L252 64L295 82" />
        </g>

        {/* Polygonal Digital Bull Silhouette (Shoulder, Neck, Head, Horns) */}
        <g>
          {/* Shoulder & muscular torso */}
          <polygon points="10,335 38,215 110,165 152,250 112,335" fill="url(#bull-dark-facet)" stroke="#00FF91" strokeOpacity="0.35" strokeWidth="1" />
          <polygon points="38,215 110,165 162,126 176,198 110,235" fill="url(#bull-mid-facet)" stroke="#00FF91" strokeOpacity="0.5" strokeWidth="1.1" />
          <polygon points="110,235 176,198 205,275 152,335 112,335" fill="url(#bull-dark-facet)" stroke="#00FF91" strokeOpacity="0.3" strokeWidth="1" />
          <polygon points="162,126 226,112 232,168 176,198" fill="url(#bull-mid-facet)" stroke="#00FF91" strokeOpacity="0.55" strokeWidth="1.1" />
          <polygon points="176,198 232,168 248,244 205,275" fill="url(#bull-dark-facet)" stroke="#00FF91" strokeOpacity="0.4" strokeWidth="1" />

          {/* Back Horn (curved upward) */}
          <polygon points="212,102 222,64 202,42 198,74" fill="url(#bull-dark-facet)" stroke="#00FF91" strokeOpacity="0.5" strokeWidth="1" />
          <polygon points="222,64 202,42 184,32 206,54" fill="#0c261a" stroke="#00FF91" strokeOpacity="0.7" strokeWidth="1" />

          {/* Front Horn (sweeping forward/upward) */}
          <polygon points="236,112 272,98 308,68 292,84 252,118" fill="url(#bull-mid-facet)" stroke="#00FF91" strokeOpacity="0.82" strokeWidth="1.2" />
          <polygon points="308,68 326,44 318,64 292,84" fill="#123a27" stroke="#00FF91" strokeOpacity="0.95" strokeWidth="1.3" />

          {/* Ear & Brow Crown */}
          <polygon points="190,118 226,112 248,128 214,142" fill="#0d2a1c" stroke="#00FF91" strokeOpacity="0.6" strokeWidth="1" />
          <polygon points="226,112 268,124 278,152 248,148" fill="url(#bull-mid-facet)" stroke="#00FF91" strokeOpacity="0.72" strokeWidth="1.2" />

          {/* Forehead & Face Plates */}
          <polygon points="248,148 278,152 296,178 264,186" fill="#0c2519" stroke="#00FF91" strokeOpacity="0.65" strokeWidth="1.1" />
          <polygon points="264,186 296,178 308,214 276,222" fill="url(#bull-dark-facet)" stroke="#00FF91" strokeOpacity="0.55" strokeWidth="1.1" />
          <polygon points="232,168 264,186 276,222 248,244" fill="#07160f" stroke="#00FF91" strokeOpacity="0.48" strokeWidth="1" />

          {/* Snout & Jaw */}
          <polygon points="276,222 308,214 316,238 286,248" fill="#103121" stroke="#00FF91" strokeOpacity="0.7" strokeWidth="1.2" />
          <polygon points="248,244 276,222 286,248 262,258" fill="#081a11" stroke="#00FF91" strokeOpacity="0.45" strokeWidth="1" />

          {/* Glowing Wireframe Ridge Highlights */}
          <polyline
            points="38,215 110,165 162,126 226,112 272,98 308,68 326,44"
            stroke="url(#bull-bright-edge)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#neon-glow)"
          />
          <polyline
            points="248,148 278,152 296,178 308,214 316,238"
            stroke="#00FF91"
            strokeOpacity="0.75"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />

          {/* Glowing Bull Eyes */}
          <polygon
            points="250,156 266,154 261,164 248,162"
            fill="#00FF91"
            filter="url(#neon-glow)"
          />
          <polygon
            points="282,160 293,160 289,167 280,165"
            fill="#00FF91"
            filter="url(#neon-glow)"
          />

          {/* Subtle Neon Nodes */}
          <circle cx="110" cy="165" r="2.5" fill="#00FF91" filter="url(#neon-glow)" />
          <circle cx="162" cy="126" r="2.2" fill="#00FF91" filter="url(#neon-glow)" />
          <circle cx="226" cy="112" r="2.2" fill="#00FF91" />
          <circle cx="278" cy="152" r="2" fill="#00FF91" />
          <circle cx="176" cy="198" r="2" fill="#00FF91" opacity="0.75" />
          <circle cx="38" cy="215" r="2.2" fill="#00FF91" opacity="0.85" />
        </g>
      </svg>

      {/* Smooth dark gradient vignette around bottom & edges */}
      <div
        className="absolute inset-x-0 bottom-0 h-28"
        style={{
          background: 'linear-gradient(to top, #020805 18%, rgba(2, 8, 5, 0.7) 58%, transparent 100%)',
        }}
      />
    </div>
  );
}
