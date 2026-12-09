import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BrainCircuit,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
  TrendingUp,
  User,
  Zap,
} from 'lucide-react';
import type { BrokerId, SessionSnapshot } from '../../shared/types.ts';
import { apiClient } from '../api/client.ts';
import { DigitalBullVisual, GuanyBrandLogo } from './DigitalBullVisual.tsx';

interface LoginViewProps {
  onAuthenticated: (snapshot: SessionSnapshot) => void;
}

type ServerHealthState = 'checking' | 'online' | 'offline';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginView({ onAuthenticated }: LoginViewProps) {
  const [broker, setBroker] = useState<BrokerId>('IQ_OPTION');
  const [authMethod, setAuthMethod] = useState<'credentials' | 'ssid'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberSession, setRememberSession] = useState(false);
  const [ssidInput, setSsidInput] = useState('');

  const [twoFactorState, setTwoFactorState] = useState<{
    token: string;
    method: string;
    message: string;
    broker: BrokerId;
  } | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [showSupportPanel, setShowSupportPanel] = useState(false);
  const [showBrokerOptions, setShowBrokerOptions] = useState(false);

  const [serverState, setServerState] = useState<ServerHealthState>('checking');
  const [appVersion, setAppVersion] = useState<string>('2.0.0');

  const isQuotex = broker === 'QUOTEX';
  const brokerLabel = isQuotex ? 'Quotex' : 'IQ Option';
  const brokerDomain = isQuotex ? 'qxbroker.com' : 'iqoption.com';

  useEffect(() => {
    let active = true;

    const pingHealth = async () => {
      try {
        const health = await apiClient.checkHealth();
        if (!active) return;
        setServerState(health.ok ? 'online' : 'offline');
        if (health.version) {
          setAppVersion(health.version);
        }
      } catch {
        if (!active) return;
        setServerState('offline');
      }
    };

    void pingHealth();
    const timer = window.setInterval(() => {
      void pingHealth();
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const handleBrokerChange = (nextBroker: BrokerId) => {
    setBroker(nextBroker);
    setTwoFactorState(null);
    setTwoFactorCode('');
    setError(null);
    setNotice(null);
  };

  const handleCredentialsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Introduza o seu utilizador ou e-mail de acesso.');
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Introduza um endereço de e-mail válido para autenticar a sessão.');
      return;
    }
    if (!password) {
      setError('Introduza a sua palavra-passe.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.loginWithCredentials(
        trimmedEmail,
        password,
        broker,
        rememberSession,
      );
      if (res.status === '2FA_REQUIRED' && res.twoFactorToken) {
        setTwoFactorState({
          token: res.twoFactorToken,
          method: res.twoFactorMethod || '2FA',
          message: res.message || `Introduza o código de verificação enviado pela ${brokerLabel}.`,
          broker,
        });
        setNotice(`Verificação em dois fatores solicitada pela ${brokerLabel}.`);
        setPassword('');
        return;
      }
      if (res.status === 'SUCCESS' && res.snapshot) {
        setPassword('');
        onAuthenticated(res.snapshot);
      } else {
        setError(res.error || `Não foi possível autenticar na ${brokerLabel}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Erro ao ligar à ${brokerLabel}.`);
    } finally {
      setLoading(false);
    }
  };

  const handleTwoFactorSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!twoFactorState) return;
    setError(null);
    setNotice(null);

    const trimmedCode = twoFactorCode.trim();
    if (!trimmedCode) {
      setError('Introduza o código de verificação.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.verifyTwoFactor(
        twoFactorState.token,
        trimmedCode,
        email.trim(),
        twoFactorState.broker,
        rememberSession,
      );
      if (res.status === 'SUCCESS' && res.snapshot) {
        onAuthenticated(res.snapshot);
      } else {
        setError(res.error || 'Código de verificação inválido.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na verificação 2FA.');
    } finally {
      setLoading(false);
    }
  };

  const handleSsidSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedSsid = ssidInput.trim();
    if (!trimmedSsid) {
      setError('Cole o token de sessão (SSID) antes de continuar.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.loginWithSsid(trimmedSsid, broker, rememberSession);
      if (res.status === 'SUCCESS' && res.snapshot) {
        setSsidInput('');
        onAuthenticated(res.snapshot);
      } else {
        setError(res.error || 'Token SSID inválido ou expirado.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao autenticar com SSID.');
    } finally {
      setLoading(false);
    }
  };

  const brokerConnectionText = loading
    ? 'A ligar...'
    : error
      ? 'Erro na ligação'
      : 'Desligada (aguarda sessão)';

  return (
    <div className="min-h-screen guany-login-canvas text-[#EAF7F0] flex flex-col justify-between overflow-x-hidden relative">
      {/* Subtle geometric corner lines */}
      <div
        className="pointer-events-none fixed inset-0 opacity-30"
        aria-hidden="true"
        style={{
          backgroundImage:
            'radial-gradient(circle at 82% 85%, rgba(0, 255, 145, 0.08), transparent 36%)',
        }}
      />

      {/* Top Header */}
      <header className="relative z-10 w-full border-b border-[#00FF91]/15 bg-[#020805]/80 backdrop-blur-md">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-3.5 sm:py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <GuanyBrandLogo className="w-9 h-9 sm:w-11 sm:h-11 shrink-0" />
            <div className="min-w-0">
              <div className="font-display text-lg sm:text-2xl font-extrabold italic tracking-wide text-[#F2FBF6] leading-none truncate">
                GUANY IQ BOT
              </div>
              <div className="text-[10px] sm:text-[11px] font-mono tracking-[0.22em] text-[#8EA699] uppercase mt-1 truncate">
                TRADE INTELLIGENCE PLATFORM
              </div>
            </div>
          </div>

          <div className="hidden sm:flex flex-col items-end text-right shrink-0">
            <span className="font-display text-base md:text-lg italic font-semibold text-[#EAF7F0] tracking-tight">
              A Lógica do Preço
            </span>
            <span className="text-xs text-[#9BB3A6] tracking-wide">
              Precisão <span className="text-[#00FF91] mx-1">•</span> Disciplina{' '}
              <span className="text-[#00FF91] mx-1">•</span> Resultados
            </span>
            <div className="flex items-center gap-1 mt-1.5" aria-hidden="true">
              {Array.from({ length: 6 }).map((_, idx) => (
                <span
                  key={idx}
                  className="w-2.5 h-1.5 -skew-x-12 bg-[#00FF91]"
                  style={{ opacity: 0.35 + idx * 0.11 }}
                />
              ))}
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-4 sm:px-8 py-6 sm:py-10">
        <div className="w-full max-w-[1360px] grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          {/* Left Column: Visual Showcase + Brand Promise */}
          <section className="lg:col-span-7 flex flex-col justify-between gap-5">
            {/* Compact Mobile Headline Banner */}
            <div className="lg:hidden rounded-xl border border-[#00FF91]/20 bg-[#05100a]/80 p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono uppercase tracking-[0.16em] text-[#00FF91]">
                  A Lógica do Preço
                </span>
                <span className="text-[11px] text-[#8EA699]">Opções Binárias</span>
              </div>
              <h1 className="font-display text-xl font-extrabold italic leading-tight text-[#F2FBF6]">
                ANÁLISE INTELIGENTE. DECISÕES PRECISAS.{' '}
                <span className="text-[#00FF91]">RESULTADOS REAIS.</span>
              </h1>
            </div>

            {/* Desktop Digital Bull + Candlestick Artwork + Overlaid Headline */}
            <div className="hidden lg:block relative rounded-2xl border border-[#00FF91]/15 bg-[#030b07]/70 overflow-hidden min-h-[410px]">
              <div className="absolute inset-0">
                <DigitalBullVisual />
              </div>

              <div className="relative z-10 h-full min-h-[410px] flex flex-col justify-end p-8">
                <div className="max-w-xl">
                  <h1 className="font-display text-3xl xl:text-[38px] font-extrabold italic tracking-tight leading-[1.12] text-[#F2FBF6] drop-shadow-[0_4px_18px_rgba(0,0,0,0.85)]">
                    ANÁLISE INTELIGENTE.
                    <br />
                    DECISÕES PRECISAS.
                    <br />
                    <span className="text-[#00FF91]">RESULTADOS REAIS.</span>
                  </h1>
                </div>
              </div>
            </div>

            {/* 4 Bottom Capability Indicators */}
            <div className="grid grid-cols-2 sm:grid-cols-4 rounded-xl border border-[#00FF91]/20 bg-[#040d08]/80 divide-y sm:divide-y-0 sm:divide-x divide-[#00FF91]/15">
              <div className="flex flex-col items-center justify-center gap-1.5 py-3.5 px-3 text-center">
                <BrainCircuit className="w-5 h-5 text-[#00FF91]" aria-hidden="true" />
                <span className="text-xs font-medium text-[#D8EAE0]">IA Avançada</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 py-3.5 px-3 text-center">
                <TrendingUp className="w-5 h-5 text-[#00FF91]" aria-hidden="true" />
                <span className="text-xs font-medium text-[#D8EAE0]">Análise Técnica</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 py-3.5 px-3 text-center">
                <ShieldCheck className="w-5 h-5 text-[#00FF91]" aria-hidden="true" />
                <span className="text-xs font-medium text-[#D8EAE0]">Segurança</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-1.5 py-3.5 px-3 text-center">
                <Zap className="w-5 h-5 text-[#00FF91]" aria-hidden="true" />
                <span className="text-xs font-medium text-[#D8EAE0]">Execução Rápida</span>
              </div>
            </div>
          </section>

          {/* Right Column: Futuristic Login Card */}
          <section className="lg:col-span-5 w-full max-w-[468px] mx-auto">
            <div className="guany-login-card rounded-2xl p-6 sm:p-8">
              {/* Top glowing accent line */}
              <div
                className="pointer-events-none absolute inset-x-10 -top-px h-[2px] bg-gradient-to-r from-transparent via-[#00FF91] to-transparent"
                aria-hidden="true"
              />

              {/* Card Header */}
              <div className="text-center mb-6">
                <h2 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-[#F2FBF6]">
                  {twoFactorState ? (
                    <>
                      VERIFICAÇÃO <span className="text-[#00FF91]">2FA</span>
                    </>
                  ) : (
                    <>
                      ACESSO AO <span className="text-[#00FF91]">GUANY IQ BOT</span>
                    </>
                  )}
                </h2>
                <p className="text-xs sm:text-sm text-[#9BB3A6] mt-1.5">
                  {twoFactorState
                    ? `Confirme o código de segurança da ${twoFactorState.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option'}`
                    : authMethod === 'ssid'
                      ? `Autenticação direta por token SSID (${brokerLabel})`
                      : 'Entre na sua plataforma de trading'}
                </p>
              </div>

              {/* Error & Notice Feedback */}
              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3.5 rounded-xl bg-[#FF4655]/12 border border-[#FF4655]/45 text-xs text-[#FF8A94] flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 text-[#FF4655] shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {notice && !error && (
                <div
                  role="status"
                  className="mb-4 p-3.5 rounded-xl bg-[#00FF91]/10 border border-[#00FF91]/35 text-xs text-[#B8FFE0] flex items-start gap-2.5"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#00FF91] shrink-0 mt-0.5" />
                  <span>{notice}</span>
                </div>
              )}

              {/* 2FA Flow */}
              {twoFactorState ? (
                <form onSubmit={handleTwoFactorSubmit} className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-[#040d08] border border-[#00FF91]/20 text-xs text-[#CFE4D8] leading-relaxed">
                    {twoFactorState.message}
                  </div>

                  <div>
                    <label
                      htmlFor="login-2fa"
                      className="block text-xs font-medium text-[#CFE4D8] mb-1.5"
                    >
                      Código de Verificação ({twoFactorState.method})
                    </label>
                    <div className="flex items-center min-h-[48px] rounded-xl bg-[#050e09]/95 border border-[#00FF91]/25 focus-within:border-[#00FF91] focus-within:shadow-[0_0_0_2px_rgba(0,255,145,0.16)] px-3.5">
                      <ShieldCheck className="w-4 h-4 text-[#00FF91] shrink-0" />
                      <span className="h-5 w-px bg-[#00FF91]/20 mx-3 shrink-0" aria-hidden="true" />
                      <input
                        id="login-2fa"
                        type="text"
                        required
                        autoFocus
                        value={twoFactorCode}
                        onChange={(e) => setTwoFactorCode(e.target.value)}
                        placeholder="Ex: 123456"
                        className="login-input-bare w-full py-2.5 text-base sm:text-sm font-mono text-[#EAF7F0] placeholder-[#7B9487]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-3 pt-1">
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 min-h-[48px] px-4 py-3 rounded-xl bg-[#00FF91] hover:bg-[#1bff9d] disabled:opacity-60 text-[#020805] font-display font-bold text-sm tracking-wide flex items-center justify-center gap-2 shadow-[0_0_24px_rgba(0,255,145,0.28)]"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>A VALIDAR...</span>
                        </>
                      ) : (
                        <span>CONFIRMAR CÓDIGO</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTwoFactorState(null);
                        setTwoFactorCode('');
                        setError(null);
                        setNotice(null);
                      }}
                      className="min-h-[48px] px-4 rounded-xl border border-[#00FF91]/25 bg-[#050e09] text-xs font-medium text-[#9BB3A6] hover:text-[#EAF7F0]"
                    >
                      Voltar
                    </button>
                  </div>
                </form>
              ) : authMethod === 'credentials' ? (
                /* Standard Platform Credentials Login Form */
                <form onSubmit={handleCredentialsSubmit} className="space-y-4" noValidate>
                  <div>
                    <label htmlFor="platform-user" className="sr-only">
                      Utilizador ou e-mail
                    </label>
                    <div className="flex items-center min-h-[48px] rounded-xl bg-[#050e09]/95 border border-[#00FF91]/22 focus-within:border-[#00FF91] focus-within:shadow-[0_0_0_2px_rgba(0,255,145,0.16)] px-3.5 transition-colors">
                      <User className="w-4 h-4 text-[#00FF91] shrink-0" aria-hidden="true" />
                      <span className="h-5 w-px bg-[#00FF91]/20 mx-3 shrink-0" aria-hidden="true" />
                      <input
                        id="platform-user"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Utilizador ou e-mail"
                        className="login-input-bare w-full py-2.5 text-base sm:text-sm text-[#EAF7F0] placeholder-[#7B9487]"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="platform-password" className="sr-only">
                      Palavra-passe
                    </label>
                    <div className="flex items-center min-h-[48px] rounded-xl bg-[#050e09]/95 border border-[#00FF91]/22 focus-within:border-[#00FF91] focus-within:shadow-[0_0_0_2px_rgba(0,255,145,0.16)] pl-3.5 pr-1.5 transition-colors">
                      <Lock className="w-4 h-4 text-[#00FF91] shrink-0" aria-hidden="true" />
                      <span className="h-5 w-px bg-[#00FF91]/20 mx-3 shrink-0" aria-hidden="true" />
                      <input
                        id="platform-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Palavra-passe"
                        className="login-input-bare w-full py-2.5 text-base sm:text-sm text-[#EAF7F0] placeholder-[#7B9487]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Ocultar palavra-passe' : 'Mostrar palavra-passe'}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[#8EA699] hover:text-[#00FF91] shrink-0"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* Remember session + Forgot password row */}
                  <div className="flex items-center justify-between gap-3 pt-0.5 text-xs">
                    <label className="inline-flex items-center gap-2.5 cursor-pointer select-none min-h-[36px] text-[#CFE4D8]">
                      <span className="relative inline-flex items-center justify-center">
                        <input
                          type="checkbox"
                          checked={rememberSession}
                          onChange={(e) => setRememberSession(e.target.checked)}
                          className="peer sr-only"
                        />
                        <span className="w-4 h-4 rounded border border-[#00FF91]/45 bg-[#050e09] peer-checked:bg-[#00FF91] peer-checked:border-[#00FF91] peer-focus-visible:ring-2 peer-focus-visible:ring-[#00FF91]/60 flex items-center justify-center transition-colors">
                          {rememberSession && <Check className="w-3 h-3 text-[#020805] stroke-[3]" />}
                        </span>
                      </span>
                      <span>Manter sessão iniciada</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => setShowForgotHelp((prev) => !prev)}
                      className="text-[#00FF91] hover:underline underline-offset-4 font-medium min-h-[36px] px-1"
                    >
                      Esqueceu a palavra-passe?
                    </button>
                  </div>

                  {/* Honest Inline Password Recovery Guidance */}
                  {showForgotHelp && (
                    <div className="p-3.5 rounded-xl bg-[#040d08] border border-[#00FF91]/25 text-xs text-[#9BB3A6] space-y-2 leading-relaxed">
                      <p className="font-semibold text-[#EAF7F0] flex items-center gap-1.5">
                        <HelpCircle className="w-3.5 h-3.5 text-[#00FF91]" />
                        Recuperação de acesso
                      </p>
                      <p>
                        A autenticação é validada diretamente na sua corretora ({brokerLabel}). Para redefinir a
                        palavra-passe, utilize a recuperação oficial em{' '}
                        <span className="text-[#EAF7F0] font-medium">{brokerDomain}</span> ou aceda através do{' '}
                        <button
                          type="button"
                          onClick={() => {
                            setAuthMethod('ssid');
                            setShowForgotHelp(false);
                            setError(null);
                          }}
                          className="text-[#00FF91] underline underline-offset-2 font-medium"
                        >
                          Token de Sessão (SSID)
                        </button>
                        .
                      </p>
                    </div>
                  )}

                  {/* Primary CTA Button */}
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full min-h-[50px] px-5 py-3 rounded-xl bg-gradient-to-r from-[#00E07F] to-[#00FF91] hover:from-[#00FF91] hover:to-[#3dffaa] disabled:opacity-60 text-[#020805] font-display font-extrabold text-sm tracking-wider flex items-center justify-center gap-3 shadow-[0_0_26px_rgba(0,255,145,0.28)]"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin text-[#020805]" />
                        <span>A INICIAR SESSÃO...</span>
                      </>
                    ) : (
                      <>
                        <span className="w-6 h-6 rounded-full bg-[#020805] text-[#00FF91] flex items-center justify-center shrink-0">
                          <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                        <span>INICIAR SESSÃO</span>
                      </>
                    )}
                  </button>
                </form>
              ) : (
                /* SSID Token Flow */
                <form onSubmit={handleSsidSubmit} className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-[#040d08] border border-[#00FF91]/20 text-xs text-[#9BB3A6] space-y-1.5">
                    <p className="font-semibold text-[#EAF7F0] flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-[#00FF91]" />
                      Ligação por Token de Sessão ({brokerLabel})
                    </p>
                    {isQuotex ? (
                      <p className="leading-relaxed">
                        Inicie sessão em <span className="text-[#EAF7F0]">{brokerDomain}</span>, abra as Ferramentas do
                        Programador (F12) e cole o cookie <code className="font-mono text-[#00FF91]">ssid</code> ou o
                        frame <code className="font-mono text-[#00FF91]">42["authorization",...]</code>.
                      </p>
                    ) : (
                      <p className="leading-relaxed">
                        Utilize este método se usar login social ou verificação no navegador em{' '}
                        <span className="text-[#EAF7F0]">{brokerDomain}</span>. Cole o valor do cookie{' '}
                        <code className="font-mono text-[#00FF91]">ssid</code> abaixo.
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="broker-ssid" className="sr-only">
                      Token SSID da sessão
                    </label>
                    <div className="flex items-center min-h-[48px] rounded-xl bg-[#050e09]/95 border border-[#00FF91]/25 focus-within:border-[#00FF91] focus-within:shadow-[0_0_0_2px_rgba(0,255,145,0.16)] px-3.5">
                      <KeyRound className="w-4 h-4 text-[#00FF91] shrink-0" />
                      <span className="h-5 w-px bg-[#00FF91]/20 mx-3 shrink-0" aria-hidden="true" />
                      <input
                        id="broker-ssid"
                        type="password"
                        required
                        value={ssidInput}
                        onChange={(e) => setSsidInput(e.target.value)}
                        placeholder={
                          isQuotex
                            ? 'Cole o token ssid ou payload authorization'
                            : 'Cole o token ssid da sessão ativa'
                        }
                        className="login-input-bare w-full py-2.5 text-base sm:text-sm font-mono text-[#EAF7F0] placeholder-[#7B9487]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-xs">
                    <label className="inline-flex items-center gap-2.5 cursor-pointer select-none min-h-[36px] text-[#CFE4D8]">
                      <span className="relative inline-flex items-center justify-center">
                        <input
                          type="checkbox"
                          checked={rememberSession}
                          onChange={(e) => setRememberSession(e.target.checked)}
                          className="peer sr-only"
                        />
                        <span className="w-4 h-4 rounded border border-[#00FF91]/45 bg-[#050e09] peer-checked:bg-[#00FF91] peer-checked:border-[#00FF91] flex items-center justify-center transition-colors">
                          {rememberSession && <Check className="w-3 h-3 text-[#020805] stroke-[3]" />}
                        </span>
                      </span>
                      <span>Manter sessão iniciada</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => {
                        setAuthMethod('credentials');
                        setError(null);
                      }}
                      className="text-[#00FF91] hover:underline underline-offset-4 font-medium min-h-[36px]"
                    >
                      Voltar às credenciais
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full min-h-[50px] px-5 py-3 rounded-xl bg-gradient-to-r from-[#00E07F] to-[#00FF91] hover:from-[#00FF91] hover:to-[#3dffaa] disabled:opacity-60 text-[#020805] font-display font-extrabold text-sm tracking-wider flex items-center justify-center gap-2.5 shadow-[0_0_26px_rgba(0,255,145,0.28)]"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin text-[#020805]" />
                        <span>A VALIDAR TOKEN SSID...</span>
                      </>
                    ) : (
                      <span>LIGAR À {brokerLabel.toUpperCase()} COM SSID</span>
                    )}
                  </button>
                </form>
              )}

              {/* Secondary Broker Connector Area ("ou") */}
              {!twoFactorState && (
                <>
                  <div className="relative flex items-center justify-center my-5">
                    <div className="w-full border-t border-[#00FF91]/18" />
                    <span className="px-3 text-xs text-[#9BB3A6] bg-[#040d08] shrink-0">ou</span>
                    <div className="w-full border-t border-[#00FF91]/18" />
                  </div>

                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setShowBrokerOptions((prev) => !prev);
                        setError(null);
                      }}
                      aria-expanded={showBrokerOptions}
                      className="w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-[#00FF91]/35 bg-[#04100a]/90 hover:bg-[#071a10] text-sm font-medium text-[#EAF7F0] flex items-center justify-center gap-3"
                    >
                      <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-extrabold shrink-0 ${
                          isQuotex
                            ? 'bg-[#2E7CF6] text-white'
                            : 'bg-[#FF6B1A] text-white'
                        }`}
                        aria-hidden="true"
                      >
                        {isQuotex ? 'QX' : 'IQ'}
                      </span>
                      <span>Entrar com {brokerLabel}</span>
                    </button>

                    {showBrokerOptions && (
                      <div className="p-3 rounded-xl border border-[#00FF91]/20 bg-[#040d08]/90 space-y-2.5">
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => handleBrokerChange('IQ_OPTION')}
                            className={`min-h-[40px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                              broker === 'IQ_OPTION'
                                ? 'border-[#00FF91] bg-[#00FF91]/12 text-[#00FF91]'
                                : 'border-[#00FF91]/18 bg-[#06110b] text-[#9BB3A6] hover:text-[#EAF7F0]'
                            }`}
                          >
                            IQ Option
                          </button>
                          <button
                            type="button"
                            onClick={() => handleBrokerChange('QUOTEX')}
                            className={`min-h-[40px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                              broker === 'QUOTEX'
                                ? 'border-[#00FF91] bg-[#00FF91]/12 text-[#00FF91]'
                                : 'border-[#00FF91]/18 bg-[#06110b] text-[#9BB3A6] hover:text-[#EAF7F0]'
                            }`}
                          >
                            Quotex
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setAuthMethod('credentials');
                              setError(null);
                            }}
                            className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium ${
                              authMethod === 'credentials'
                                ? 'border-[#00FF91]/60 bg-[#00FF91]/10 text-[#EAF7F0]'
                                : 'border-[#00FF91]/15 text-[#8EA699] hover:text-[#EAF7F0]'
                            }`}
                          >
                            Email e Senha
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAuthMethod('ssid');
                              setError(null);
                            }}
                            className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium ${
                              authMethod === 'ssid'
                                ? 'border-[#00FF91]/60 bg-[#00FF91]/10 text-[#EAF7F0]'
                                : 'border-[#00FF91]/15 text-[#8EA699] hover:text-[#EAF7F0]'
                            }`}
                          >
                            Token SSID
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Bottom Support Prompt */}
              <div className="mt-5 text-center">
                <p className="text-xs text-[#9BB3A6]">
                  Não tem conta?{' '}
                  <button
                    type="button"
                    onClick={() => setShowSupportPanel((prev) => !prev)}
                    className="text-[#00FF91] hover:underline underline-offset-4 font-semibold"
                  >
                    Contacte o suporte
                  </button>
                </p>

                {showSupportPanel && (
                  <div className="mt-3 p-3.5 rounded-xl bg-[#040d08] border border-[#00FF91]/25 text-left text-xs text-[#9BB3A6] space-y-1.5 leading-relaxed">
                    <p className="font-semibold text-[#EAF7F0]">Suporte &amp; Registo de Conta</p>
                    <p>
                      O GUANY IQ BOT liga-se à sua conta real ou de treino em{' '}
                      <span className="text-[#EAF7F0]">iqoption.com</span> ou{' '}
                      <span className="text-[#EAF7F0]">qxbroker.com</span>. Todas as sessões iniciam em modo{' '}
                      <span className="text-[#F5C451] font-medium">DEMO</span> por segurança.
                    </p>
                    <p>
                      Se encontrar bloqueio Cloudflare ou usar login Google na corretora, utilize a opção{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setAuthMethod('ssid');
                          setShowSupportPanel(false);
                          setError(null);
                        }}
                        className="text-[#00FF91] underline underline-offset-2 font-medium"
                      >
                        Token SSID
                      </button>{' '}
                      acima.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </main>

      {/* Bottom Real-Time Status Bar */}
      <footer className="relative z-10 w-full border-t border-[#00FF91]/15 bg-[#020805]/90 backdrop-blur-md">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {/* Real Server Health Indicator */}
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  serverState === 'online'
                    ? 'bg-[#00FF91] shadow-[0_0_8px_#00FF91]'
                    : serverState === 'checking'
                      ? 'bg-[#F5C451]'
                      : 'bg-[#FF4655]'
                }`}
                aria-hidden="true"
              />
              <span className="text-[#9BB3A6]">
                Servidor{' '}
                <strong
                  className={
                    serverState === 'online'
                      ? 'text-[#00FF91] font-semibold'
                      : serverState === 'checking'
                        ? 'text-[#F5C451] font-semibold'
                        : 'text-[#FF4655] font-semibold'
                  }
                >
                  {serverState === 'online'
                    ? 'Online'
                    : serverState === 'checking'
                      ? 'A verificar...'
                      : 'Offline'}
                </strong>
              </span>
            </div>

            <span className="hidden sm:inline text-[#00FF91]/25" aria-hidden="true">
              |
            </span>

            {/* Honest Broker Connection Indicator */}
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  loading ? 'bg-[#F5C451]' : error ? 'bg-[#FF4655]' : 'bg-[#60796D]'
                }`}
                aria-hidden="true"
              />
              <span className="text-[#9BB3A6]">
                Ligação à {brokerLabel}:{' '}
                <strong
                  className={
                    loading
                      ? 'text-[#F5C451] font-medium'
                      : error
                        ? 'text-[#FF4655] font-medium'
                        : 'text-[#CFE4D8] font-medium'
                  }
                >
                  {brokerConnectionText}
                </strong>
              </span>
            </div>

            <span className="hidden sm:inline text-[#00FF91]/25" aria-hidden="true">
              |
            </span>

            {/* Initial Mode Indicator */}
            <div className="flex items-center gap-2">
              <span className="text-[#9BB3A6]">Modo:</span>
              <span className="px-2 py-0.5 rounded border border-[#F5C451]/45 bg-[#F5C451]/10 font-mono text-[11px] font-bold text-[#F5C451]">
                DEMO
              </span>
              <span className="text-[#7B9487] text-[11px]">(Padrão inicial)</span>
            </div>
          </div>

          <div className="font-mono text-xs font-semibold text-[#CFE4D8] tracking-wide">
            GUANY IQ BOT <span className="text-[#00FF91]">v{appVersion}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
