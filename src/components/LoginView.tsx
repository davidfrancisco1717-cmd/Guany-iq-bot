import { useState, type FormEvent } from 'react';
import { AlertCircle, Eye, EyeOff, Info, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import type { BrokerId, SessionSnapshot } from '../../shared/types.ts';
import { apiClient } from '../api/client.ts';

interface LoginViewProps {
  onAuthenticated: (snapshot: SessionSnapshot) => void;
}

export function LoginView({ onAuthenticated }: LoginViewProps) {
  const [broker, setBroker] = useState<BrokerId>('IQ_OPTION');
  const [authMethod, setAuthMethod] = useState<'credentials' | 'ssid'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [ssidInput, setSsidInput] = useState('');

  // 2FA / PIN state when broker demands verification
  const [twoFactorState, setTwoFactorState] = useState<{
    token: string;
    method: string;
    message: string;
    broker: BrokerId;
  } | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isQuotex = broker === 'QUOTEX';
  const brokerLabel = isQuotex ? 'Quotex' : 'IQ Option';
  const brokerDomain = isQuotex ? 'qxbroker.com' : 'iqoption.com';

  const handleBrokerChange = (nextBroker: BrokerId) => {
    setBroker(nextBroker);
    setTwoFactorState(null);
    setTwoFactorCode('');
    setError(null);
  };

  const handleCredentialsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiClient.loginWithCredentials(email, password, broker);
      if (res.status === '2FA_REQUIRED' && res.twoFactorToken) {
        setTwoFactorState({
          token: res.twoFactorToken,
          method: res.twoFactorMethod || '2FA',
          message: res.message || `Introduza o código de verificação enviado pela ${brokerLabel}.`,
          broker,
        });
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
    setLoading(true);
    try {
      const res = await apiClient.verifyTwoFactor(
        twoFactorState.token,
        twoFactorCode,
        email,
        twoFactorState.broker,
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
    setLoading(true);
    try {
      const res = await apiClient.loginWithSsid(ssidInput, broker);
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

  return (
    <div className="min-h-screen bg-[#080B0A] text-[#F2F7F4] flex flex-col justify-between overflow-x-hidden">
      <header className="w-full border-b border-[#25332B] bg-[#101512]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-7 h-7 rounded bg-[#00D68F]/15 border border-[#00D68F]/40 flex items-center justify-center">
              <span className="font-mono text-xs font-bold text-[#00D68F]">GQ</span>
            </div>
            <span className="font-display text-base sm:text-lg font-bold tracking-tight text-[#F2F7F4] whitespace-nowrap">
              GUANY IQ BOT
            </span>
          </div>
          <span className="text-xs text-[#8C9B92] hidden md:inline whitespace-nowrap">
            Terminal de Opções Binárias · IQ Option &amp; Quotex
          </span>
          <span className="text-[11px] font-mono text-[#00D68F] whitespace-nowrap">
            DEMO obrigatória antes de REAL
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:py-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left column: Architecture & safety brief */}
          <section className="lg:col-span-5 bg-[#101512] border border-[#25332B] rounded-lg p-6 sm:p-7 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <p className="text-xs font-mono uppercase tracking-wider text-[#00D68F]">
                Terminal Profissional de Execução
              </p>
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#F2F7F4] leading-tight [text-wrap:balance]">
                Ligação direta à sua conta IQ Option ou Quotex
              </h1>
              <p className="text-sm text-[#8C9B92] leading-relaxed">
                O GUANY IQ BOT liga-se diretamente aos servidores WebSocket oficiais da corretora selecionada,
                analisa velas fechadas com a metodologia A Lógica do Preço e executa operações de opções binárias com gestão de risco rígida.
              </p>
            </div>

            <div className="space-y-3 border-t border-[#25332B] pt-5 text-xs text-[#8C9B92]">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-4 h-4 text-[#00D68F] shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-[#F2F7F4]">Proteção de Credenciais e Sessões</p>
                  <p className="mt-0.5 leading-relaxed">
                    A sua palavra-passe nunca é guardada em texto simples ou exposta no navegador. Os tokens de sessão são cifrados no servidor.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Lock className="w-4 h-4 text-[#00A86B] shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-[#F2F7F4]">Bloqueio de Segurança da Conta REAL</p>
                  <p className="mt-0.5 leading-relaxed">
                    Todas as sessões iniciam em conta DEMO (PRACTICE). A conta REAL exige validação e confirmação explícita.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Right column: Authentication Form */}
          <section className="lg:col-span-7 bg-[#101512] border border-[#25332B] rounded-lg p-6 sm:p-7 flex flex-col justify-between gap-6">
            <div>
              {/* Broker Selector */}
              {!twoFactorState && (
                <div className="mb-5">
                  <span className="block text-[11px] font-medium text-[#8C9B92] mb-2">
                    Corretora
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleBrokerChange('IQ_OPTION')}
                      className={`min-h-[44px] py-2.5 px-4 rounded-lg border text-xs font-semibold transition-colors ${
                        broker === 'IQ_OPTION'
                          ? 'bg-[#00D68F]/15 border-[#00D68F] text-[#00D68F]'
                          : 'bg-[#161E19] border-[#25332B] text-[#8C9B92] hover:text-[#F2F7F4]'
                      }`}
                    >
                      IQ Option
                    </button>
                    <button
                      type="button"
                      onClick={() => handleBrokerChange('QUOTEX')}
                      className={`min-h-[44px] py-2.5 px-4 rounded-lg border text-xs font-semibold transition-colors ${
                        broker === 'QUOTEX'
                          ? 'bg-[#00D68F]/15 border-[#00D68F] text-[#00D68F]'
                          : 'bg-[#161E19] border-[#25332B] text-[#8C9B92] hover:text-[#F2F7F4]'
                      }`}
                    >
                      Quotex
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-4 mb-5">
                <div>
                  <h2 className="font-display text-xl font-semibold text-[#F2F7F4]">
                    {twoFactorState
                      ? `Verificação em Dois Fatores (${twoFactorState.broker === 'QUOTEX' ? 'Quotex' : 'IQ Option'})`
                      : `Entrar na ${brokerLabel}`}
                  </h2>
                  <p className="text-xs text-[#8C9B92] mt-1">
                    {twoFactorState
                      ? `Método solicitado: ${twoFactorState.method}`
                      : `Autenticação real via protocolo WebSocket da ${brokerLabel}`}
                  </p>
                </div>
              </div>

              {!twoFactorState && (
                <div className="grid grid-cols-2 gap-1 p-1 bg-[#161E19] border border-[#25332B] rounded-lg mb-6">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMethod('credentials');
                      setError(null);
                    }}
                    className={`min-h-[40px] py-2 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      authMethod === 'credentials'
                        ? 'bg-[#00D68F] text-[#080B0A]'
                        : 'text-[#8C9B92] hover:text-[#F2F7F4]'
                    }`}
                  >
                    Opção A · Email e Senha
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMethod('ssid');
                      setError(null);
                    }}
                    className={`min-h-[40px] py-2 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                      authMethod === 'ssid'
                        ? 'bg-[#00D68F] text-[#080B0A]'
                        : 'text-[#8C9B92] hover:text-[#F2F7F4]'
                    }`}
                  >
                    Token de Sessão (SSID)
                  </button>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-lg bg-[#FF4D5A]/12 border border-[#FF4D5A]/40 text-xs text-[#FF4D5A] flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {twoFactorState ? (
                <form onSubmit={handleTwoFactorSubmit} className="space-y-4">
                  <p className="text-xs text-[#F2F7F4] bg-[#161E19] border border-[#25332B] rounded-lg p-3">
                    {twoFactorState.message}
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-[#F2F7F4] mb-1.5">
                      Código de Verificação (PIN / Email / App Autenticador)
                    </label>
                    <input
                      type="text"
                      required
                      autoFocus
                      value={twoFactorCode}
                      onChange={(e) => setTwoFactorCode(e.target.value)}
                      placeholder="Ex: 123456"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4] placeholder-[#8C9B92]/60 focus:outline-none focus:border-[#00D68F]"
                    />
                  </div>
                  <div className="flex items-center gap-3 pt-2">
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 min-h-[44px] py-2.5 px-4 rounded-lg bg-[#00D68F] hover:bg-[#00A86B] disabled:opacity-50 text-sm font-bold text-[#080B0A] transition-colors"
                    >
                      {loading ? 'A validar código...' : 'Confirmar Código'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTwoFactorState(null);
                        setTwoFactorCode('');
                        setError(null);
                      }}
                      className="min-h-[44px] py-2.5 px-4 rounded-lg border border-[#25332B] bg-[#161E19] text-xs font-medium text-[#8C9B92] hover:text-[#F2F7F4]"
                    >
                      Voltar
                    </button>
                  </div>
                </form>
              ) : authMethod === 'credentials' ? (
                <form onSubmit={handleCredentialsSubmit} className="space-y-4">
                  <div>
                    <label htmlFor="broker-email" className="block text-xs font-medium text-[#F2F7F4] mb-1.5">
                      Email da Conta {brokerLabel}
                    </label>
                    <input
                      id="broker-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="seu.email@exemplo.com"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#161E19] border border-[#25332B] text-sm text-[#F2F7F4] placeholder-[#8C9B92]/60 focus:outline-none focus:border-[#00D68F]"
                    />
                  </div>

                  <div>
                    <label htmlFor="broker-password" className="block text-xs font-medium text-[#F2F7F4] mb-1.5">
                      Palavra-passe
                    </label>
                    <div className="relative">
                      <input
                        id="broker-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={`Introduza a palavra-passe ${brokerLabel}`}
                        className="w-full min-h-[44px] px-3.5 py-2.5 pr-11 rounded-lg bg-[#161E19] border border-[#25332B] text-sm text-[#F2F7F4] placeholder-[#8C9B92]/60 focus:outline-none focus:border-[#00D68F]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Ocultar palavra-passe' : 'Mostrar palavra-passe'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8C9B92] hover:text-[#F2F7F4] p-2"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full min-h-[46px] py-3 px-4 rounded-lg bg-[#00D68F] hover:bg-[#00A86B] disabled:opacity-50 text-sm font-bold text-[#080B0A] transition-colors"
                  >
                    {loading ? 'A autenticar e sincronizar sessão...' : `Entrar na Conta ${brokerLabel}`}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleSsidSubmit} className="space-y-4">
                  <div className="p-3.5 rounded-lg bg-[#161E19] border border-[#25332B] text-xs text-[#8C9B92] space-y-1">
                    <p className="font-medium text-[#F2F7F4] flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-[#00D68F]" />
                      Alternativa legítima quando há CAPTCHA, Cloudflare ou login social
                    </p>
                    {isQuotex ? (
                      <p className="leading-relaxed">
                        Entre na sua conta em <span className="text-[#F2F7F4]">{brokerDomain}</span>, abra as Ferramentas do Programador (F12),
                        copie o cookie <code className="font-mono text-[#00D68F]">ssid</code> ou o frame WebSocket{' '}
                        <code className="font-mono text-[#00D68F]">42["authorization",&#123;"session":"..."&#125;]</code> e cole abaixo.
                      </p>
                    ) : (
                      <p className="leading-relaxed">
                        Se a IQ Option exigir verificação no navegador ou se usar login social no site oficial,
                        copie o valor do cookie <code className="font-mono text-[#00D68F]">ssid</code> da sua sessão ativa em{' '}
                        <span className="text-[#F2F7F4]">{brokerDomain}</span> e cole abaixo.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="broker-ssid" className="block text-xs font-medium text-[#F2F7F4] mb-1.5">
                      Token SSID da Sessão {brokerLabel}
                    </label>
                    <input
                      id="broker-ssid"
                      type="password"
                      required
                      value={ssidInput}
                      onChange={(e) => setSsidInput(e.target.value)}
                      placeholder={
                        isQuotex
                          ? 'Cole o token ssid ou payload 42["authorization",...]'
                          : 'Cole o token ssid da sessão autenticada'
                      }
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#161E19] border border-[#25332B] text-sm font-mono text-[#F2F7F4] placeholder-[#8C9B92]/60 focus:outline-none focus:border-[#00D68F]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full min-h-[46px] py-3 px-4 rounded-lg bg-[#00D68F] hover:bg-[#00A86B] disabled:opacity-50 text-sm font-bold text-[#080B0A] transition-colors"
                  >
                    {loading ? 'A validar sessão SSID...' : `Ligar à ${brokerLabel} com SSID`}
                  </button>
                </form>
              )}
            </div>

            {/* Option B Transparency Notice */}
            <div className="border-t border-[#25332B] pt-4 text-xs text-[#8C9B92] flex items-start gap-2.5">
              <Info className="w-4 h-4 text-[#F5C451] shrink-0 mt-0.5" />
              <div>
                <span className="font-medium text-[#F2F7F4]">Opção B — Entrar com Google indisponível: </span>
                A {brokerLabel} não disponibiliza fluxo OAuth oficial da Google para aplicações externas. Por segurança e conformidade, não simulamos login Google nem solicitamos a sua palavra-passe Google. Caso a sua conta use Google ou Cloudflare em {brokerDomain}, utilize o separador <span className="text-[#F2F7F4]">Token de Sessão (SSID)</span>.
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
