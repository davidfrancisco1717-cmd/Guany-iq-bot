(() => {
  'use strict';

  const APP_TOKEN_KEY = 'guany_app_auth_token';
  const BROKER_TOKEN_KEY = 'guany_broker_session_token';

  const BROKER_LABELS = {
    IQ_OPTION: 'IQ Option',
    QUOTEX: 'Quotex',
    DERIV: 'Deriv',
    EXNOVA: 'Exnova',
    POLARIUM: 'Polarium',
    BULLEX: 'Bullex',
    POCKET_OPTION: 'Pocket Option',
  };

  const state = {
    plan: 'Plano Pro',
    appAuthMode: 'login',
    appToken: '',
    appUser: null,
    brokerToken: '',
    selectedBroker: 'IQ_OPTION',
    brokerAuthMethod: 'credentials',
    twoFactorToken: '',
    twoFactorEmail: '',
    snapshot: null,
    ws: null,
    wsReconnectTimer: null,
    wsHeartbeatTimer: null,
    wsLastMessageAt: 0,
    wsRetryDelayMs: 1500,
    pollTimer: null,
    pollInFlight: false,
    lastStateVersion: -1,
    lastSyncSessionId: '',
    renderRafId: null,
    pendingRenderSnap: null,
    lastAssetsSig: '',
    actionLocks: new Set(),
    inFlightRequests: new Map(),
    modalTempAccount: 'PRACTICE',
    pendingRealSwitch: false,
  };

  const PRIMARY_STRATEGIES = [
    'SUPORTE_RESISTENCIA',
    'LOGICA_DO_PRECO',
    'PULLBACK',
    'VELAS_DE_FORCA',
    'DETECTOR_FRAQUEZA',
  ];

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(message, type = 'info') {
    const container = $('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = String(message || '');
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = '0.3s ease';
      setTimeout(() => toast.remove(), 320);
    }, 3400);
  }

  function setInlineMsg(id, message) {
    const el = $(id);
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.textContent = String(message);
    el.classList.remove('hidden');
  }

  function formatMoney(value, currency) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    const curr = (currency || 'USD').toUpperCase();
    try {
      return num.toLocaleString('pt-BR', { style: 'currency', currency: curr });
    } catch {
      return `${curr} ${num.toFixed(2)}`;
    }
  }

  function openModal(id) {
    const el = $(id);
    if (el) el.classList.add('open');
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.remove('open');
  }
  window.closeModal = closeModal;

  function saveToken(key, token, persist) {
    try {
      if (token) {
        if (persist) {
          localStorage.setItem(key, token);
          sessionStorage.removeItem(key);
        } else {
          sessionStorage.setItem(key, token);
          localStorage.removeItem(key);
        }
      } else {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
      }
    } catch {
      // Storage unavailable
    }
  }

  function loadToken(key) {
    try {
      return localStorage.getItem(key) || sessionStorage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  function setTextIfChanged(el, text) {
    if (!el) return;
    const next = String(text ?? '');
    if (el.textContent !== next) {
      el.textContent = next;
    }
  }

  async function withActionLock(lockKey, btn, busyText, fn) {
    if (state.actionLocks.has(lockKey)) return undefined;
    state.actionLocks.add(lockKey);
    const prevDisabled = btn ? btn.disabled : false;
    const textTarget = btn ? (btn.querySelector('span') || btn) : null;
    const prevText = textTarget && busyText ? textTarget.textContent : null;
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-busy');
      btn.setAttribute('aria-busy', 'true');
    }
    if (textTarget && busyText) {
      textTarget.textContent = busyText;
    }
    try {
      return await fn();
    } catch (err) {
      const msg = err && err.message ? err.message : 'Erro inesperado ao executar ação.';
      showToast(msg, 'error');
      return undefined;
    } finally {
      state.actionLocks.delete(lockKey);
      if (btn) {
        btn.classList.remove('is-busy');
        btn.removeAttribute('aria-busy');
        if (!btn.dataset.lockManagedBySnapshot) {
          btn.disabled = prevDisabled;
        }
      }
      if (textTarget && prevText !== null && !(btn && btn.dataset.lockManagedBySnapshot)) {
        textTarget.textContent = prevText;
      }
    }
  }

  async function apiFetch(url, options = {}, token = '', meta = {}) {
    const dedupKey = meta && meta.dedupKey ? String(meta.dedupKey) : '';
    if (dedupKey && state.inFlightRequests.has(dedupKey)) {
      return state.inFlightRequests.get(dedupKey);
    }

    const timeoutMs = Number(meta && meta.timeoutMs) > 0 ? Number(meta.timeoutMs) : 12000;
    const exec = async () => {
      const headers = {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const controller = new AbortController();
      const startedAt = Date.now();
      const timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }, timeoutMs);

      try {
        const resp = await fetch(url, {
          ...options,
          headers,
          signal: options.signal || controller.signal,
        });
        const rawText = await resp.text();
        let data = {};
        if (rawText) {
          try {
            data = JSON.parse(rawText);
          } catch {
            data = {
              error: resp.ok
                ? 'Resposta inválida do servidor (JSON malformado).'
                : `Erro HTTP ${resp.status} do servidor.`,
            };
          }
        }
        return {
          ok: resp.ok,
          status: resp.status,
          data,
          durationMs: Date.now() - startedAt,
        };
      } catch (err) {
        const isTimeout = Boolean(err && (err.name === 'AbortError' || /abort/i.test(String(err.message || ''))));
        return {
          ok: false,
          status: 0,
          isTimeout,
          isNetworkError: !isTimeout,
          durationMs: Date.now() - startedAt,
          data: {
            error: isTimeout
              ? `Tempo limite excedido (${Math.round(timeoutMs / 1000)}s). Verifique a ligação e tente novamente.`
              : 'Falha de rede ao comunicar com o servidor.',
          },
        };
      } finally {
        clearTimeout(timer);
      }
    };

    const promise = exec();
    if (dedupKey) {
      state.inFlightRequests.set(dedupKey, promise);
      promise.finally(() => {
        if (state.inFlightRequests.get(dedupKey) === promise) {
          state.inFlightRequests.delete(dedupKey);
        }
      });
    }
    return promise;
  }

  /* =========================================================
     NAVBAR & PAGE NAVIGATION
  ========================================================= */
  function updateNavbar(view) {
    $('salesNav').classList.add('hidden');
    $('salesNavActions').classList.add('hidden');
    $('loginNavActions').classList.add('hidden');
    $('brokerNavActions').classList.add('hidden');
    $('robotNavActions').classList.add('hidden');
    $('mobileMenu').classList.remove('open');

    const isAdmin = state.appUser && state.appUser.role === 'ADMIN';
    $('brokerAdminBtn').classList.toggle('hidden', !isAdmin);
    $('robotAdminBtn').classList.toggle('hidden', !isAdmin);
    $('panelAdminBtn').classList.toggle('hidden', !isAdmin);

    if (view === 'sales') {
      $('salesNav').classList.remove('hidden');
      $('salesNavActions').classList.remove('hidden');
    } else if (view === 'login') {
      $('loginNavActions').classList.remove('hidden');
    } else if (view === 'broker') {
      $('brokerNavActions').classList.remove('hidden');
      $('brokerUserChip').textContent = state.appUser ? state.appUser.email : '';
    } else if (view === 'robot') {
      $('robotNavActions').classList.remove('hidden');
      $('userChip').textContent = state.appUser ? state.appUser.email : '';
    }
  }

  function hideAllPages() {
    $('salesPage').classList.add('hidden');
    $('loginPage').classList.add('hidden');
    $('brokerPage').classList.add('hidden');
    $('robotPage').classList.add('hidden');
  }

  function showSalesPage() {
    hideAllPages();
    $('salesPage').classList.remove('hidden');
    updateNavbar('sales');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  window.showSalesPage = showSalesPage;

  function setAppAuthMode(mode) {
    state.appAuthMode = mode === 'register' ? 'register' : 'login';
    document.querySelectorAll('#appAuthModeToggle .acc-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.appAuthMode);
    });
    const isRegister = state.appAuthMode === 'register';
    $('nameGroup').classList.toggle('hidden', !isRegister);
    $('submitText').textContent = isRegister ? 'Criar conta e continuar' : 'Entrar e continuar';
    setInlineMsg('loginErrorBox', '');
    setInlineMsg('loginInfoBox', '');
  }

  function openLogin(planName = 'Plano Selecionado', mode = 'login') {
    state.plan = planName;
    $('selectedPlanLabel').textContent = planName;
    setAppAuthMode(mode);
    if (state.appUser && state.appToken) {
      if (state.snapshot && state.brokerToken) {
        openRobotPage();
      } else {
        openBrokerPage();
      }
      return;
    }
    hideAllPages();
    $('loginPage').classList.remove('hidden');
    updateNavbar('login');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  window.openLogin = openLogin;

  function preselectBroker(brokerId, displayName, isActive) {
    if (!isActive) {
      showToast(`A integração com ${displayName} ainda está em expansão. Escolha uma das 7 corretoras ativas.`, 'error');
      return;
    }
    state.selectedBroker = brokerId;
    $('brokerSelect').value = brokerId;
    applyBrokerMethodDefaults(brokerId);
    showToast(`Corretora ${displayName} selecionada.`, 'info');
    if (state.appUser && state.appToken) {
      openBrokerPage();
    } else {
      openLogin(state.plan, 'login');
    }
  }
  window.preselectBroker = preselectBroker;

  function openBrokerPage() {
    if (!state.appUser || !state.appToken) {
      openLogin(state.plan, 'login');
      return;
    }
    hideAllPages();
    $('brokerPage').classList.remove('hidden');
    $('loggedUserLabel').textContent =
      state.appUser.role === 'ADMIN' ? `${state.appUser.email} (ADMIN)` : state.appUser.email;
    $('brokerSelect').value = state.selectedBroker;
    $('resumeRobotBtn').classList.toggle('hidden', !(state.brokerToken && state.snapshot));
    applyBrokerMethodDefaults(state.selectedBroker);
    updateNavbar('broker');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  window.openBrokerPage = openBrokerPage;

  function openRobotPage() {
    if (!state.appUser || !state.appToken) {
      openLogin(state.plan, 'login');
      return;
    }
    if (!state.brokerToken || !state.snapshot) {
      openBrokerPage();
      return;
    }
    hideAllPages();
    $('robotPage').classList.remove('hidden');
    updateNavbar('robot');
    renderSnapshot(state.snapshot);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  window.openRobotPage = openRobotPage;

  /* =========================================================
     STEP 2: REAL GUANY APP AUTH
  ========================================================= */
  $('menuToggle').addEventListener('click', () => $('mobileMenu').classList.toggle('open'));
  $('mobileMenu').querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => $('mobileMenu').classList.remove('open'));
  });
  $('brandLink').addEventListener('click', () => {
    if (state.snapshot && state.brokerToken && state.appUser) {
      openRobotPage();
    } else {
      showSalesPage();
    }
  });

  document.querySelectorAll('#appAuthModeToggle .acc-btn').forEach((btn) => {
    btn.addEventListener('click', () => setAppAuthMode(btn.dataset.mode));
  });

  $('togglePass').addEventListener('click', () => {
    const input = $('password');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    $('togglePass').textContent = isPass ? '🙈' : '👁';
  });

  $('forgotLink').addEventListener('click', async () => {
    const email = $('email').value.trim();
    setInlineMsg('loginErrorBox', '');
    setInlineMsg('loginInfoBox', '');
    if (!email || !email.includes('@')) {
      setInlineMsg('loginErrorBox', 'Introduza o seu e-mail para solicitar a recuperação da palavra-passe.');
      $('email').focus();
      return;
    }
    await withActionLock('forgot-password', $('forgotLink'), 'A enviar...', async () => {
      const res = await apiFetch(
        '/api/app-auth/forgot-password',
        {
          method: 'POST',
          body: JSON.stringify({ email }),
        },
        '',
        { timeoutMs: 15000, dedupKey: 'forgot-password' },
      );
      if (!res.ok) {
        setInlineMsg('loginErrorBox', res.data.error || 'Erro ao solicitar recuperação.');
        return;
      }
      setInlineMsg('loginInfoBox', res.data.message || 'Pedido registado.');
    });
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineMsg('loginErrorBox', '');
    setInlineMsg('loginInfoBox', '');

    const email = $('email').value.trim();
    const password = $('password').value;
    const name = $('fullName').value.trim();
    const remember = $('remember').checked;

    if (!email || !email.includes('@')) {
      setInlineMsg('loginErrorBox', 'Informe um endereço de e-mail válido.');
      $('email').focus();
      return;
    }
    if (password.length < 8) {
      setInlineMsg('loginErrorBox', 'A palavra-passe deve ter pelo menos 8 caracteres.');
      $('password').focus();
      return;
    }

    const endpoint = state.appAuthMode === 'register' ? '/api/app-auth/register' : '/api/app-auth/login';
    const payload = state.appAuthMode === 'register' ? { name, email, password } : { email, password };

    const submitBtn = $('submitBtn');
    const submitText = $('submitText');
    const prevText = submitText.textContent;
    submitBtn.disabled = true;
    submitText.textContent = 'A autenticar no servidor...';

    try {
      const res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      if (!res.ok || !res.data.token || !res.data.user) {
        setInlineMsg('loginErrorBox', res.data.error || 'Não foi possível validar as credenciais.');
        return;
      }
      state.appToken = res.data.token;
      state.appUser = res.data.user;
      saveToken(APP_TOKEN_KEY, state.appToken, remember);
      showToast(
        state.appUser.role === 'ADMIN'
          ? 'Sessão de Administrador iniciada.'
          : 'Sessão GUANY iniciada com sucesso.',
        'success',
      );
      openBrokerPage();
    } catch {
      setInlineMsg('loginErrorBox', 'Erro de ligação ao servidor.');
    } finally {
      submitBtn.disabled = false;
      submitText.textContent = prevText;
    }
  });

  async function logout() {
    if (state.actionLocks.has('logout')) return;
    state.actionLocks.add('logout');
    try {
      stopAllRuntimeTimers();
      disconnectWs();
      const bTok = state.brokerToken;
      const aTok = state.appToken;
      if (bTok) {
        await apiFetch('/api/auth/logout', { method: 'POST' }, bTok, { timeoutMs: 5000 }).catch(() => {});
      }
      if (aTok) {
        await apiFetch('/api/app-auth/logout', { method: 'POST' }, aTok, { timeoutMs: 5000 }).catch(() => {});
      }
      state.appToken = '';
      state.appUser = null;
      state.brokerToken = '';
      state.snapshot = null;
      state.lastStateVersion = -1;
      state.lastSyncSessionId = '';
      state.lastAssetsSig = '';
      activeTradeRowMap.clear();
      historyTradeRowMap.clear();
      saveToken(APP_TOKEN_KEY, '', true);
      saveToken(BROKER_TOKEN_KEY, '', true);
      showToast('Sessão terminada.', 'info');
      showSalesPage();
    } finally {
      state.actionLocks.delete('logout');
    }
  }
  window.logout = logout;

  /* =========================================================
     STEP 3: REAL BROKER CONNECTION
  ========================================================= */
  function setBrokerAuthMethod(method) {
    state.brokerAuthMethod = method === 'ssid' ? 'ssid' : 'credentials';
    document.querySelectorAll('#brokerAuthMethodToggle .acc-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.method === state.brokerAuthMethod);
    });
    const isSsid = state.brokerAuthMethod === 'ssid';
    $('brokerCredentialsFields').classList.toggle('hidden', isSsid);
    $('brokerSsidFields').classList.toggle('hidden', !isSsid);
    $('broker2faGroup').classList.add('hidden');
    state.twoFactorToken = '';
    $('brokerSsidLabel').textContent =
      state.selectedBroker === 'DERIV'
        ? 'Deriv API Token (app.deriv.com/account/api-token)'
        : 'Token SSID oficial da corretora';
  }

  function applyBrokerMethodDefaults(brokerId) {
    if (brokerId === 'DERIV') {
      setBrokerAuthMethod('ssid');
      setInlineMsg(
        'brokerInfoBox',
        'A Deriv utiliza autenticação oficial por API Token (crie em app.deriv.com/account/api-token com permissões Read e Trade).',
      );
    } else {
      setInlineMsg('brokerInfoBox', '');
    }
  }

  $('brokerSelect').addEventListener('change', (e) => {
    state.selectedBroker = e.target.value;
    setInlineMsg('brokerErrorBox', '');
    if (state.selectedBroker === 'DERIV') {
      applyBrokerMethodDefaults('DERIV');
    } else {
      setInlineMsg('brokerInfoBox', '');
      $('brokerSsidLabel').textContent = 'Token SSID oficial da corretora';
    }
  });

  document.querySelectorAll('#brokerAuthMethodToggle .acc-btn').forEach((btn) => {
    btn.addEventListener('click', () => setBrokerAuthMethod(btn.dataset.method));
  });

  $('toggleBrokerPass').addEventListener('click', () => {
    const input = $('brokerPassword');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    $('toggleBrokerPass').textContent = isPass ? '🙈' : '👁';
  });

  $('toggleBrokerSsid').addEventListener('click', () => {
    const input = $('brokerSsid');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    $('toggleBrokerSsid').textContent = isPass ? '🙈' : '👁';
  });

  $('brokerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineMsg('brokerErrorBox', '');

    const broker = $('brokerSelect').value;
    state.selectedBroker = broker;
    const submitBtn = $('brokerSubmitBtn');
    const submitText = $('brokerSubmitText');
    const prevText = 'Conectar Conta e Aceder ao Robô';

    submitBtn.disabled = true;
    submitText.textContent = `A ligar à ${BROKER_LABELS[broker] || broker}...`;

    try {
      let res;
      if (state.twoFactorToken) {
        const code = $('broker2faCode').value.trim();
        if (!code) {
          setInlineMsg('brokerErrorBox', 'Introduza o código 2FA recebido.');
          return;
        }
        res = await apiFetch('/api/auth/verify-2fa', {
          method: 'POST',
          body: JSON.stringify({
            broker,
            twoFactorToken: state.twoFactorToken,
            code,
            email: state.twoFactorEmail,
          }),
        });
      } else if (state.brokerAuthMethod === 'ssid') {
        const ssid = $('brokerSsid').value.trim();
        if (ssid.length < 10) {
          setInlineMsg('brokerErrorBox', 'Introduza um Token SSID / API Token válido.');
          return;
        }
        res = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ broker, ssid }),
        });
      } else {
        const email = $('brokerEmail').value.trim();
        const password = $('brokerPassword').value;
        if (!email || !password) {
          setInlineMsg('brokerErrorBox', 'Informe o e-mail e a palavra-passe da corretora.');
          return;
        }
        res = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ broker, email, password }),
        });
      }

      if (res.data && res.data.status === '2FA_REQUIRED') {
        state.twoFactorToken = res.data.twoFactorToken || '';
        state.twoFactorEmail = $('brokerEmail').value.trim();
        $('broker2faGroup').classList.remove('hidden');
        setInlineMsg('brokerInfoBox', res.data.message || 'Introduza o código 2FA enviado pela corretora.');
        return;
      }

      if (!res.ok || res.data.status !== 'SUCCESS' || !res.data.token) {
        setInlineMsg('brokerErrorBox', res.data.error || `Falha ao autenticar na ${BROKER_LABELS[broker] || broker}.`);
        return;
      }

      state.twoFactorToken = '';
      state.brokerToken = res.data.token;
      state.snapshot = res.data.snapshot;
      saveToken(BROKER_TOKEN_KEY, state.brokerToken, true);
      connectWs(state.brokerToken);
      showToast(`Ligado à ${BROKER_LABELS[broker] || broker} com sucesso.`, 'success');
      openRobotPage();
    } catch {
      setInlineMsg('brokerErrorBox', 'Erro de comunicação ao ligar à corretora.');
    } finally {
      submitBtn.disabled = false;
      submitText.textContent = prevText;
    }
  });

  /* =========================================================
     WEBSOCKET REAL-TIME SYNC
  ========================================================= */
  function stopAllRuntimeTimers() {
    if (state.renderRafId !== null) {
      cancelAnimationFrame(state.renderRafId);
      state.renderRafId = null;
    }
    if (activeTradesTicker) {
      clearInterval(activeTradesTicker);
      activeTradesTicker = null;
    }
  }

  function clearWsTimers() {
    if (state.wsReconnectTimer) {
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = null;
    }
    if (state.wsHeartbeatTimer) {
      clearInterval(state.wsHeartbeatTimer);
      state.wsHeartbeatTimer = null;
    }
  }

  function stopFallbackPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function disconnectWs() {
    clearWsTimers();
    stopFallbackPolling();
    if (state.ws) {
      const oldWs = state.ws;
      state.ws = null;
      oldWs.onopen = null;
      oldWs.onmessage = null;
      oldWs.onerror = null;
      oldWs.onclose = null;
      try {
        oldWs.close();
      } catch {
        // Ignore
      }
    }
  }

  function shouldAcceptSnapshot(incoming) {
    if (!incoming || typeof incoming !== 'object') return false;
    const incomingSession = String(incoming.syncSessionId || '');
    const incomingVer = Number(incoming.stateVersion);
    if (incomingSession && state.lastSyncSessionId && incomingSession !== state.lastSyncSessionId) {
      state.lastSyncSessionId = incomingSession;
      state.lastStateVersion = Number.isFinite(incomingVer) ? incomingVer : -1;
      return true;
    }
    if (incomingSession) state.lastSyncSessionId = incomingSession;
    if (Number.isFinite(incomingVer) && incomingVer > 0) {
      if (state.lastStateVersion > 0 && incomingVer < state.lastStateVersion) {
        return false;
      }
      state.lastStateVersion = incomingVer;
    }
    return true;
  }

  function applyIncomingSnapshot(incoming, isPatch = false) {
    if (!incoming || !incoming.authenticated && !isPatch) return;
    if (!shouldAcceptSnapshot(incoming)) return;
    state.snapshot = isPatch && state.snapshot ? { ...state.snapshot, ...incoming } : incoming;
    if (!$('robotPage').classList.contains('hidden')) {
      scheduleRender(state.snapshot);
    }
  }

  function scheduleRender(snap) {
    if (!snap) return;
    state.pendingRenderSnap = snap;
    if (state.renderRafId !== null) return;
    state.renderRafId = requestAnimationFrame(() => {
      state.renderRafId = null;
      const target = state.pendingRenderSnap;
      state.pendingRenderSnap = null;
      if (target && !$('robotPage').classList.contains('hidden')) {
        renderSnapshot(target);
      }
    });
  }

  function startFallbackPolling() {
    if (state.pollTimer || !state.brokerToken) return;
    state.pollTimer = setInterval(async () => {
      if (!state.brokerToken || document.hidden || state.pollInFlight) return;
      if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
      state.pollInFlight = true;
      try {
        const res = await apiFetch('/api/state', {}, state.brokerToken, {
          timeoutMs: 8000,
          dedupKey: 'poll-state',
        });
        if (res.ok && res.data && res.data.authenticated) {
          applyIncomingSnapshot(res.data, false);
        } else if (res.status === 401) {
          disconnectWs();
        }
      } finally {
        state.pollInFlight = false;
      }
    }, 8000);
  }

  function connectWs(token) {
    if (!token) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearWsTimers();
    startFallbackPolling();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      state.wsReconnectTimer = setTimeout(() => connectWs(state.brokerToken), state.wsRetryDelayMs);
      return;
    }
    state.ws = ws;
    state.wsLastMessageAt = Date.now();

    ws.onopen = () => {
      if (state.ws !== ws) return;
      state.wsLastMessageAt = Date.now();
      state.wsRetryDelayMs = 1500;
      stopFallbackPolling();
      if (state.wsHeartbeatTimer) clearInterval(state.wsHeartbeatTimer);
      state.wsHeartbeatTimer = setInterval(() => {
        if (state.ws !== ws) return;
        if (Date.now() - state.wsLastMessageAt > 35000) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        if (ws.readyState === WebSocket.OPEN && !document.hidden) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {
            // ignore
          }
        }
      }, 15000);
    };

    ws.onmessage = (event) => {
      if (state.ws !== ws) return;
      state.wsLastMessageAt = Date.now();
      try {
        const msg = JSON.parse(event.data);
        if (!msg) return;
        if (msg.type === 'snapshot' && msg.data) {
          applyIncomingSnapshot(msg.data, false);
        } else if (msg.type === 'statePatch' && msg.data) {
          applyIncomingSnapshot(msg.data, true);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onerror = () => {
      if (state.ws !== ws) return;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };

    ws.onclose = (ev) => {
      if (state.ws !== ws) return;
      state.ws = null;
      clearWsTimers();
      if (ev.code === 4001) {
        stopFallbackPolling();
        return;
      }
      if (state.brokerToken && !document.hidden) {
        startFallbackPolling();
        const delay = state.wsRetryDelayMs;
        state.wsRetryDelayMs = Math.min(10000, Math.round(state.wsRetryDelayMs * 1.8));
        state.wsReconnectTimer = setTimeout(() => connectWs(state.brokerToken), delay);
      }
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopFallbackPolling();
      return;
    }
    if (state.brokerToken) {
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        startFallbackPolling();
        connectWs(state.brokerToken);
      }
      if (state.snapshot && !$('robotPage').classList.contains('hidden')) {
        updateActiveTradeCountdowns();
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    stopAllRuntimeTimers();
    disconnectWs();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    ['realConfirmModal', 'settingsModal', 'aiModal', 'adminModal'].forEach((id) => {
      const el = $(id);
      if (el && el.classList.contains('open')) {
        closeModal(id);
      }
    });
  });

  /* =========================================================
     STEP 4: REAL ROBOT PANEL RENDERING & ACTIONS
  ========================================================= */
  function getCurrency(snap) {
    return (snap && snap.activeBalance && snap.activeBalance.currency) || (snap && snap.riskStats && snap.riskStats.currency) || 'USD';
  }

  function getBalanceByMode(snap, mode) {
    if (!snap || !Array.isArray(snap.balances)) return null;
    return snap.balances.find((b) => b.mode === mode) || null;
  }

  function getOperationalState(snap) {
    const execSnap = snap && snap.executionStateSnapshot;
    if (execSnap && execSnap.operationalState) return String(execSnap.operationalState);
    if (snap && snap.botStatus === 'RUNNING') return 'RUNNING';
    if (snap && snap.botStatus === 'PAUSED') return 'PAUSED';
    return 'STOPPED';
  }

  function renderSnapshot(snap) {
    if (!snap) return;
    const curr = getCurrency(snap);
    const brokerName = BROKER_LABELS[snap.broker] || snap.broker;
    const modeLabel = snap.accountMode === 'PRACTICE' ? 'DEMO' : snap.accountMode === 'TOURNAMENT' ? 'TORNEIO' : 'REAL';
    const opState = getOperationalState(snap);
    const isStarting = opState === 'STARTING';
    const isPausing = opState === 'PAUSING';
    const isStopping = opState === 'STOPPING';
    const isRunning = opState === 'RUNNING' || isStarting;
    const isPaused = opState === 'PAUSED' || isPausing;
    const isError = opState === 'ERROR';

    const sourceTradesForStatus = (Array.isArray(snap.trades) ? snap.trades : []).filter(
      (t) => !t.accountMode || t.accountMode === snap.accountMode,
    );
    const activeTradesForStatus = sourceTradesForStatus.filter(
      (t) => t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN',
    );
    const primaryActive = activeTradesForStatus[0] || null;
    const rawStopReason = snap.botStopReason
      ? String(snap.botStopReason)
          .replace(/\[[^\]]*(?:lógica|suporte|pullback|velas|fraqueza|mhi|ema|rsi|macd|adx|atr|bollinger|vwap|experimental)[^\]]*\]\s*/gi, '')
          .trim()
      : '';

    setTextIfChanged($('brokerLabel'), brokerName);
    setTextIfChanged($('accountBrokerLabel'), brokerName);
    setTextIfChanged($('activeAccountTag'), modeLabel);
    setTextIfChanged($('accountTypeLabel'), modeLabel);
    setTextIfChanged(
      $('robotSubtitle'),
      primaryActive
        ? `Operação a decorrer: ${primaryActive.asset || '—'} · ${primaryActive.direction === 'CALL' ? 'CALL ▲' : 'PUT ▼'} · ${primaryActive.durationMinutes || 1}m`
        : isStarting
          ? 'A iniciar motor no servidor...'
          : isStopping
            ? 'A encerrar ciclo no servidor...'
            : rawStopReason
              ? rawStopReason
              : isRunning
                ? `A analisar o mercado (${Number((snap.config || {}).timeframeSeconds) === 300 ? '5m' : Number((snap.config || {}).timeframeSeconds) === 900 ? '15m' : '1m'})`
                : 'Robô de operações automáticas',
    );

    setTextIfChanged($('balanceValue'), snap.activeBalance ? formatMoney(snap.activeBalance.amount, curr) : '—');

    document.querySelectorAll('#accountTabs .acc-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.acc === snap.accountMode);
    });

    ['PRACTICE', 'REAL', 'TOURNAMENT'].forEach((mode) => {
      const bal = getBalanceByMode(snap, mode);
      const text = bal ? formatMoney(bal.amount, bal.currency || curr) : 'Indisp.';
      document.querySelectorAll(`[data-balance="${mode}"]`).forEach((node) => {
        setTextIfChanged(node, text);
      });
    });

    // Status badge & header
    const header = $('robotHeader');
    const badge = $('statusBadge');
    header.classList.toggle('running', isRunning);
    header.classList.toggle('paused', isPaused || isError);
    badge.classList.toggle('running', isRunning || (!isPaused && !isError && activeTradesForStatus.length > 0));
    badge.classList.toggle('paused', isPaused || isError);
    if (isStarting) {
      setTextIfChanged(badge, 'A INICIAR...');
    } else if (isStopping) {
      setTextIfChanged(badge, 'A PARAR...');
    } else if (isRunning) {
      setTextIfChanged(
        badge,
        activeTradesForStatus.length > 0
          ? `EM OPERAÇÃO · ${activeTradesForStatus.length} ${activeTradesForStatus.length === 1 ? 'ABERTA' : 'ABERTAS'}`
          : 'EM OPERAÇÃO',
      );
    } else if (isPausing) {
      setTextIfChanged(badge, 'A PAUSAR...');
    } else if (isPaused) {
      setTextIfChanged(badge, 'PAUSADO');
    } else if (isError) {
      setTextIfChanged(badge, 'ERRO');
    } else if (activeTradesForStatus.length > 0) {
      setTextIfChanged(badge, `${activeTradesForStatus.length} ${activeTradesForStatus.length === 1 ? 'OPERAÇÃO ABERTA' : 'OPERAÇÕES ABERTAS'}`);
    } else {
      setTextIfChanged(badge, 'EM ESPERA');
    }

    // Meta atingida / Stop Loss atingido alert banner
    const risk = snap.riskStats || {};
    const alertBox = $('goalStopAlert');
    if (alertBox) {
      const stopReason = String(snap.botStopReason || '');
      if (risk.sessionGoalReached || /meta atingida/i.test(stopReason)) {
        setTextIfChanged(alertBox, `🎯 META ATINGIDA${stopReason ? ` · ${stopReason}` : ''}`);
        alertBox.className = 'goal-alert goal';
      } else if (/stop loss|perda máxima|perdas consecutivas|limite de perda/i.test(stopReason)) {
        setTextIfChanged(alertBox, `🛑 STOP LOSS ATINGIDO · ${stopReason}`);
        alertBox.className = 'goal-alert stop';
      } else if (isError && stopReason) {
        setTextIfChanged(alertBox, `⚠ ${stopReason}`);
        alertBox.className = 'goal-alert stop';
      } else {
        alertBox.className = 'goal-alert hidden';
        setTextIfChanged(alertBox, '');
      }
    }

    const startLockedByClick = state.actionLocks.has('bot-start');
    const pauseLockedByClick = state.actionLocks.has('bot-pause');
    const stopLockedByClick = state.actionLocks.has('bot-stop');
    const btnStart = $('btnStart');
    const btnPause = $('btnPause');
    const btnStop = $('btnStop');
    btnStart.dataset.lockManagedBySnapshot = '1';
    btnPause.dataset.lockManagedBySnapshot = '1';
    btnStop.dataset.lockManagedBySnapshot = '1';

    btnStart.disabled = startLockedByClick || isRunning || isPaused || isStopping;
    setTextIfChanged(
      $('btnStartText'),
      isStarting || startLockedByClick
        ? 'A iniciar...'
        : isRunning
          ? 'Robô em Execução'
          : 'Iniciar Robô',
    );
    btnPause.disabled = pauseLockedByClick || (!isRunning && !isPaused) || isStarting || isStopping;
    setTextIfChanged(
      $('btnPauseText'),
      pauseLockedByClick
        ? 'A processar...'
        : isPausing
          ? 'A pausar...'
          : isPaused
            ? 'Retomar'
            : 'Pausar',
    );
    btnStop.disabled = stopLockedByClick || (!isRunning && !isPaused) || isStopping;
    $('progressCard').classList.toggle('hidden', !isRunning && !isPaused);

    // Sync parameter fields only when stopped (unlocked)
    const locked = isRunning || isPaused || isStopping;
    const cfg = snap.config || {};
    const inputs = ['pAssetMode', 'pEntry', 'pGoal', 'pStop', 'pMaxConcurrent', 'pAsset', 'pTimeframe', 'pExpiry'];
    inputs.forEach((id) => {
      const el = $(id);
      if (el) el.disabled = locked;
    });

    // Populate real asset selector ONLY when the asset list/open/payout actually changes
    const assetSelect = $('pAsset');
    const assets = Array.isArray(snap.availableAssets) ? snap.availableAssets : [];
    const currentAsset = (cfg.selectedAssets && cfg.selectedAssets[0]) || cfg.activeChartAsset || '';
    if (assets.length > 0 && !locked && document.activeElement !== assetSelect) {
      const assetsSig = `${currentAsset}|${assets.length}|${assets
        .map((a) => `${a.asset}:${a.isOpen ? 1 : 0}:${Math.round(Number(a.payoutPercent || 0))}`)
        .join(',')}`;
      if (assetsSig !== state.lastAssetsSig) {
        state.lastAssetsSig = assetsSig;
        const currentVal = assetSelect.value;
        const sortedAssets = [...assets].sort((a, b) => {
          const aOpen = a.isOpen ? 1 : 0;
          const bOpen = b.isOpen ? 1 : 0;
          if (aOpen !== bOpen) return bOpen - aOpen;
          const aPay = Number(a.payoutPercent || 0);
          const bPay = Number(b.payoutPercent || 0);
          if (aPay !== bPay) return bPay - aPay;
          return String(a.asset || '').localeCompare(String(b.asset || ''));
        });
        const seenNames = new Set();
        const optionRows = [];
        if (currentAsset && !sortedAssets.some((a) => a.asset === currentAsset)) {
          seenNames.add(currentAsset);
          optionRows.push({ asset: currentAsset, label: currentAsset });
        }
        sortedAssets.forEach((a) => {
          if (!a || !a.asset || seenNames.has(a.asset)) return;
          seenNames.add(a.asset);
          const statusTag = a.isOpen
            ? (Number.isFinite(Number(a.payoutPercent)) && Number(a.payoutPercent) > 0 ? `${Math.round(Number(a.payoutPercent))}%` : 'Aberto')
            : 'Fechado';
          optionRows.push({
            asset: a.asset,
            label: `${a.asset} · ${a.category || 'FOREX'} (${statusTag})`,
          });
        });
        const frag = document.createDocumentFragment();
        optionRows.forEach((item) => {
          const opt = document.createElement('option');
          opt.value = item.asset;
          opt.textContent = item.label;
          frag.appendChild(opt);
        });
        assetSelect.textContent = '';
        assetSelect.appendChild(frag);
        assetSelect.value = seenNames.has(currentAsset)
          ? currentAsset
          : seenNames.has(currentVal)
            ? currentVal
            : optionRows[0]
              ? optionRows[0].asset
              : '';
      } else if (currentAsset && assetSelect.value !== currentAsset) {
        assetSelect.value = currentAsset;
      }
    }

    if (!locked) {
      const modeVal = cfg.assetSelectionMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
      if (document.activeElement !== $('pAssetMode') && $('pAssetMode').value !== modeVal) {
        $('pAssetMode').value = modeVal;
      }
      $('pAsset').disabled = modeVal === 'AUTO';

      if (cfg.stakeAmount && document.activeElement !== $('pEntry') && $('pEntry').value !== String(cfg.stakeAmount)) $('pEntry').value = String(cfg.stakeAmount);
      if (cfg.dailyProfitTarget && document.activeElement !== $('pGoal') && $('pGoal').value !== String(cfg.dailyProfitTarget)) $('pGoal').value = String(cfg.dailyProfitTarget);
      if (cfg.dailyLossLimit && document.activeElement !== $('pStop') && $('pStop').value !== String(cfg.dailyLossLimit)) $('pStop').value = String(cfg.dailyLossLimit);
      if (cfg.maxConcurrentTrades && document.activeElement !== $('pMaxConcurrent') && $('pMaxConcurrent').value !== String(cfg.maxConcurrentTrades)) $('pMaxConcurrent').value = String(cfg.maxConcurrentTrades);
      if (cfg.timeframeSeconds && document.activeElement !== $('pTimeframe') && $('pTimeframe').value !== String(cfg.timeframeSeconds)) $('pTimeframe').value = String(cfg.timeframeSeconds);
      if (cfg.durationMinutes && document.activeElement !== $('pExpiry') && $('pExpiry').value !== String(cfg.durationMinutes)) $('pExpiry').value = String(cfg.durationMinutes);
    }

    // Metrics
    const pnl = Number.isFinite(Number(risk.sessionProfitLoss))
      ? Number(risk.sessionProfitLoss)
      : Number(risk.dailyProfitLoss) || 0;
    const tradesCount = Number(risk.totalTradesToday) || 0;
    const winsCount = Number(risk.winsToday) || 0;
    const openCount = Number(risk.openTradesCount) || 0;
    const goal = Number(cfg.dailyProfitTarget) || 0;

    setTextIfChanged($('mResult'), `${pnl >= 0 ? '+ ' : '- '}${formatMoney(Math.abs(pnl), curr)}`);
    const nextResClass = pnl >= 0 ? 'positive' : 'negative';
    if ($('mResult').className !== nextResClass) $('mResult').className = nextResClass;
    if ($('mOpen')) setTextIfChanged($('mOpen'), String(openCount));
    setTextIfChanged($('mTrades'), String(tradesCount));
    setTextIfChanged($('mWins'), tradesCount > 0 ? String(winsCount) : '—');
    setTextIfChanged($('mRate'), tradesCount > 0 && Number.isFinite(Number(risk.winRatePercent)) ? `${Math.round(Number(risk.winRatePercent))}%` : '—');

    const pct = goal > 0 ? Math.min(100, Math.max(0, (pnl / goal) * 100)) : 0;
    $('progressFill').style.width = `${pct}%`;
    setTextIfChanged($('progressValue'), `${formatMoney(pnl, curr)} / ${formatMoney(goal, curr)}`);

    // Active Operations (live countdown) & Trade History (strictly scoped to active accountMode)
    const sourceTrades = sourceTradesForStatus;
    renderActiveTrades(activeTradesForStatus, curr);
    renderTrades(sourceTrades, curr);
  }

  let activeTradesTicker = null;
  let currentActiveTrades = [];
  const activeTradeRowMap = new Map();

  function formatCountdown(targetMs) {
    if (!Number.isFinite(targetMs) || targetMs <= 0) return '—';
    const remSec = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
    const mins = Math.floor(remSec / 60);
    const secs = remSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function updateActiveTradeCountdowns() {
    if (activeTradeRowMap.size === 0) return;
    activeTradeRowMap.forEach((entry) => {
      if (!entry.timerEl) return;
      const expMs = entry.expMs;
      if (expMs <= 0) {
        setTextIfChanged(entry.timerEl, '—');
        return;
      }
      setTextIfChanged(entry.timerEl, Date.now() >= expMs ? '00:00' : formatCountdown(expMs));
    });
  }

  function ensureActiveTradesTicker() {
    if (activeTradesTicker) return;
    activeTradesTicker = setInterval(() => {
      if (activeTradeRowMap.size === 0) {
        clearInterval(activeTradesTicker);
        activeTradesTicker = null;
        return;
      }
      if (!document.hidden) updateActiveTradeCountdowns();
    }, 1000);
  }

  function renderActiveTrades(openTrades, curr) {
    const card = $('activeTradesCard');
    const list = $('activeTradesList');
    const badgeText = $('activeTradesBadgeText');
    if (!card || !list) return;

    currentActiveTrades = Array.isArray(openTrades) ? openTrades : [];
    if (currentActiveTrades.length === 0) {
      card.classList.add('hidden');
      if (activeTradeRowMap.size > 0) {
        list.textContent = '';
        activeTradeRowMap.clear();
      }
      if (activeTradesTicker) {
        clearInterval(activeTradesTicker);
        activeTradesTicker = null;
      }
      return;
    }

    card.classList.remove('hidden');
    if (badgeText) {
      setTextIfChanged(badgeText, `${currentActiveTrades.length} A DECORRER`);
    }

    const nextIds = new Set();
    currentActiveTrades.forEach((t, idx) => {
      const id = String(t.id || '');
      nextIds.add(id);
      const isCall = t.direction === 'CALL';
      const openTimeStr = t.openedAt ? new Date(t.openedAt).toTimeString().slice(0, 8) : '--:--:--';
      const metaText = `Entrada: ${formatMoney(t.amount, curr)} · ${t.durationMinutes || 1}m · Início ${openTimeStr}`;
      const expMs = Number(t.expectedExpiresAt) || ((Number(t.openedAt) || 0) + (Number(t.durationMinutes) || 1) * 60000);
      const statusText =
        t.status === 'OPEN'
          ? 'A decorrer'
          : t.status === 'PENDING'
            ? 'A confirmar'
            : 'A reconciliar';

      let entry = activeTradeRowMap.get(id);
      if (!entry) {
        const row = document.createElement('div');
        row.className = 'active-trade-row';
        row.dataset.tradeId = id;

        const main = document.createElement('div');
        main.className = 'active-trade-main';
        const top = document.createElement('div');
        top.className = 'active-trade-top';
        const assetEl = document.createElement('span');
        assetEl.className = 'active-trade-asset';
        const dirEl = document.createElement('span');
        top.appendChild(assetEl);
        top.appendChild(dirEl);
        const metaEl = document.createElement('div');
        metaEl.className = 'active-trade-meta';
        main.appendChild(top);
        main.appendChild(metaEl);

        const timerWrap = document.createElement('div');
        timerWrap.className = 'active-trade-timer-wrap';
        const timerEl = document.createElement('span');
        timerEl.className = 'active-trade-timer';
        timerEl.dataset.activeTimer = id;
        const statusEl = document.createElement('span');
        statusEl.className = 'active-trade-status';
        timerWrap.appendChild(timerEl);
        timerWrap.appendChild(statusEl);

        row.appendChild(main);
        row.appendChild(timerWrap);
        entry = { row, assetEl, dirEl, metaEl, timerEl, statusEl, expMs };
        activeTradeRowMap.set(id, entry);
      }

      entry.expMs = expMs;
      setTextIfChanged(entry.assetEl, t.asset || '—');
      const nextDirClass = `h-dir ${isCall ? 'call' : 'put'}`;
      if (entry.dirEl.className !== nextDirClass) entry.dirEl.className = nextDirClass;
      setTextIfChanged(entry.dirEl, isCall ? 'CALL ▲' : 'PUT ▼');
      setTextIfChanged(entry.metaEl, metaText);
      setTextIfChanged(entry.timerEl, formatCountdown(expMs));
      setTextIfChanged(entry.statusEl, statusText);

      const currentChild = list.children[idx];
      if (currentChild !== entry.row) {
        list.insertBefore(entry.row, currentChild || null);
      }
    });

    activeTradeRowMap.forEach((entry, id) => {
      if (!nextIds.has(id)) {
        entry.row.remove();
        activeTradeRowMap.delete(id);
      }
    });

    ensureActiveTradesTicker();
  }

  let cachedHistoryEmpty = $('historyEmpty');
  const historyTradeRowMap = new Map();

  function getHistoryEmptyNode() {
    if (cachedHistoryEmpty) return cachedHistoryEmpty;
    const wrapper = document.createElement('div');
    wrapper.id = 'historyEmpty';
    wrapper.className = 'history-empty';
    const icon = document.createElement('div');
    icon.className = 'empty-icon';
    icon.textContent = '📊';
    const p = document.createElement('p');
    p.textContent = 'Sem operações registadas nesta sessão';
    const small = document.createElement('small');
    small.textContent = 'As operações aparecerão aqui conforme forem confirmadas pela corretora.';
    wrapper.appendChild(icon);
    wrapper.appendChild(p);
    wrapper.appendChild(small);
    cachedHistoryEmpty = wrapper;
    return wrapper;
  }

  function renderTrades(trades, curr) {
    const list = $('historyList');
    if (!list) return;
    const empty = getHistoryEmptyNode();
    const slice = Array.isArray(trades) ? trades.slice(0, 60) : [];

    if (slice.length === 0) {
      historyTradeRowMap.forEach((entry) => entry.el.remove());
      historyTradeRowMap.clear();
      empty.classList.remove('hidden');
      if (empty.parentNode !== list) list.appendChild(empty);
      return;
    }

    const prevScrollTop = list.scrollTop;
    empty.classList.add('hidden');
    if (empty.parentNode === list) empty.remove();

    const nextIds = new Set();
    let renderIdx = 0;
    slice.forEach((t, rawIdx) => {
      const id = String(t.brokerOrderId || t.id || `idx-${rawIdx}`);
      if (nextIds.has(id)) return;
      nextIds.add(id);
      const idx = renderIdx;
      renderIdx += 1;

      const statusLower = t.status === 'WIN' ? 'win' : t.status === 'LOSS' ? 'loss' : 'open';
      const isCall = t.direction === 'CALL';
      const isActive = t.status === 'OPEN' || t.status === 'PENDING' || t.status === 'UNKNOWN';
      const profitNum = Number(t.profit) || 0;
      const prefix = t.status === 'WIN' ? '+ ' : t.status === 'LOSS' ? '- ' : '';
      const resultText = isActive ? 'A DECORRER' : `${prefix}${formatMoney(Math.abs(profitNum), curr)}`;
      const statusLabel =
        t.status === 'WIN'
          ? 'Vitória'
          : t.status === 'LOSS'
            ? 'Derrota'
            : t.status === 'EQUAL'
              ? 'Empate'
              : t.status === 'OPEN'
                ? 'Aberta'
                : t.status === 'PENDING'
                  ? 'A confirmar'
                  : t.status === 'UNKNOWN'
                    ? 'A reconciliar'
                    : String(t.status || '');
      const d = t.openedAt ? new Date(t.openedAt) : null;
      const timeText = d && !Number.isNaN(d.getTime()) ? d.toTimeString().slice(0, 5) : '--:--';
      const tfText = `${t.durationMinutes || 1}m`;
      const amountText = `Entrada: ${formatMoney(t.amount, curr)}`;
      const sig = `${statusLower}|${t.asset}|${isCall}|${amountText}|${resultText}|${statusLabel}|${timeText}|${tfText}`;

      let entry = historyTradeRowMap.get(id);
      if (!entry) {
        const item = document.createElement('div');
        item.className = `history-item ${statusLower}`;
        item.dataset.tradeId = id;

        const timeCol = document.createElement('div');
        timeCol.className = 'h-time';
        const timeStrong = document.createElement('strong');
        const tfSpan = document.createElement('span');
        timeCol.appendChild(timeStrong);
        timeCol.appendChild(tfSpan);

        const infoCol = document.createElement('div');
        infoCol.className = 'h-info';
        const assetDiv = document.createElement('div');
        assetDiv.className = 'h-asset';
        const metaDiv = document.createElement('div');
        metaDiv.className = 'h-meta';
        const dirSpan = document.createElement('span');
        const metaTextNode = document.createTextNode('');
        metaDiv.appendChild(dirSpan);
        metaDiv.appendChild(metaTextNode);
        infoCol.appendChild(assetDiv);
        infoCol.appendChild(metaDiv);

        const resCol = document.createElement('div');
        resCol.className = `h-result ${statusLower}`;
        const resValueNode = document.createTextNode('');
        const statusSmall = document.createElement('small');
        resCol.appendChild(resValueNode);
        resCol.appendChild(statusSmall);

        item.appendChild(timeCol);
        item.appendChild(infoCol);
        item.appendChild(resCol);
        entry = {
          el: item,
          sig: '',
          timeStrong,
          tfSpan,
          assetDiv,
          dirSpan,
          metaTextNode,
          resCol,
          resValueNode,
          statusSmall,
        };
        historyTradeRowMap.set(id, entry);
      }

      if (entry.sig !== sig) {
        entry.sig = sig;
        const nextItemClass = `history-item ${statusLower}`;
        if (entry.el.className !== nextItemClass) entry.el.className = nextItemClass;
        setTextIfChanged(entry.timeStrong, timeText);
        setTextIfChanged(entry.tfSpan, tfText);
        setTextIfChanged(entry.assetDiv, t.asset || '—');
        const nextDirClass = `h-dir ${isCall ? 'call' : 'put'}`;
        if (entry.dirSpan.className !== nextDirClass) entry.dirSpan.className = nextDirClass;
        setTextIfChanged(entry.dirSpan, isCall ? 'CALL ▲' : 'PUT ▼');
        if (entry.metaTextNode.nodeValue !== amountText) entry.metaTextNode.nodeValue = amountText;
        const nextResClass = `h-result ${statusLower}`;
        if (entry.resCol.className !== nextResClass) entry.resCol.className = nextResClass;
        if (entry.resValueNode.nodeValue !== resultText) entry.resValueNode.nodeValue = resultText;
        setTextIfChanged(entry.statusSmall, statusLabel);
      }

      const currentChild = list.children[idx];
      if (currentChild !== entry.el) {
        list.insertBefore(entry.el, currentChild || null);
      }
    });

    historyTradeRowMap.forEach((entry, id) => {
      if (!nextIds.has(id)) {
        entry.el.remove();
        historyTradeRowMap.delete(id);
      }
    });

    if (list.scrollTop !== prevScrollTop) {
      list.scrollTop = prevScrollTop;
    }
  }

  async function saveCurrentParams(extra = {}) {
    if (!state.brokerToken) return false;
    const assetMode = $('pAssetMode').value === 'MANUAL' ? 'MANUAL' : 'AUTO';
    const asset = $('pAsset').value;
    const payload = {
      assetSelectionMode: assetMode,
      selectedAssets: asset ? [asset] : [],
      activeChartAsset: asset || undefined,
      stakeAmount: Number($('pEntry').value) || 10,
      dailyProfitTarget: Number($('pGoal').value) || 50,
      dailyLossLimit: Number($('pStop').value) || 30,
      maxConcurrentTrades: Math.max(1, Math.min(10, Math.round(Number($('pMaxConcurrent').value) || 1))),
      timeframeSeconds: Number($('pTimeframe').value) || 60,
      durationMinutes: Number($('pExpiry').value) || 1,
      ...extra,
    };
    const res = await apiFetch('/api/bot/config', { method: 'PUT', body: JSON.stringify(payload) }, state.brokerToken);
    if (!res.ok) {
      showToast(res.data.error || 'Erro ao guardar parâmetros.', 'error');
      return false;
    }
    state.snapshot = res.data;
    renderSnapshot(res.data);
    return true;
  }

  ['pAssetMode', 'pAsset', 'pEntry', 'pGoal', 'pStop', 'pMaxConcurrent', 'pTimeframe', 'pExpiry'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('change', async () => {
      if (id === 'pAssetMode') {
        const locked = state.snapshot && (state.snapshot.botStatus === 'RUNNING' || state.snapshot.botStatus === 'PAUSED');
        $('pAsset').disabled = locked || $('pAssetMode').value === 'AUTO';
      }
      const locked = state.snapshot && (state.snapshot.botStatus === 'RUNNING' || state.snapshot.botStatus === 'PAUSED');
      if (locked || !state.brokerToken) return;
      const ok = await saveCurrentParams();
      if (ok) showToast('Configuração atualizada.', 'success');
    });
  });

  async function switchAccount(mode, confirmPhrase, sourceBtn = null) {
    if (!state.brokerToken) return;
    if (mode === 'REAL' && !confirmPhrase) {
      if (state.snapshot && !state.snapshot.demoValidated) {
        const valRes = await apiFetch(
          '/api/account/validate-demo',
          { method: 'POST' },
          state.brokerToken,
          { timeoutMs: 8000, dedupKey: 'validate-demo' },
        );
        if (valRes.ok) {
          applyIncomingSnapshot(valRes.data, false);
        }
      }
      if (state.snapshot && !state.snapshot.realAccountConfirmed) {
        state.pendingRealSwitch = true;
        $('realConfirmInput').value = '';
        openModal('realConfirmModal');
        return;
      }
    }

    await withActionLock('account-switch', sourceBtn, null, async () => {
      const res = await apiFetch(
        '/api/account/switch',
        { method: 'POST', body: JSON.stringify({ mode, confirmPhrase }) },
        state.brokerToken,
        { timeoutMs: 10000, dedupKey: 'account-switch' },
      );
      if (!res.ok) {
        showToast(res.data.error || 'Não foi possível trocar de conta.', 'error');
        return;
      }
      applyIncomingSnapshot(res.data, false);
      const label = mode === 'PRACTICE' ? 'DEMO' : mode === 'TOURNAMENT' ? 'TORNEIO' : 'REAL';
      showToast(`Conta ativa alterada para ${label}.`, 'success');
    });
  }

  $('realConfirmSubmitBtn').addEventListener('click', async () => {
    const phrase = $('realConfirmInput').value.trim().toUpperCase();
    if (phrase !== 'CONFIRMAR REAL') {
      showToast('Escreva exatamente CONFIRMAR REAL.', 'error');
      return;
    }
    await withActionLock('real-confirm', $('realConfirmSubmitBtn'), 'A ativar...', async () => {
      closeModal('realConfirmModal');
      state.pendingRealSwitch = false;
      await switchAccount('REAL', phrase);
    });
  });

  document.querySelectorAll('#accountTabs .acc-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      switchAccount(tab.dataset.acc, undefined, tab);
    });
  });

  $('btnStart').addEventListener('click', async () => {
    if (!state.brokerToken) return;
    const btn = $('btnStart');
    const txt = $('btnStartText');
    btn.dataset.lockManagedBySnapshot = '1';
    await withActionLock('bot-start', btn, null, async () => {
      setTextIfChanged(txt, 'A iniciar...');
      setTextIfChanged($('statusBadge'), 'A INICIAR...');
      const saved = await saveCurrentParams();
      if (!saved) return;
      const res = await apiFetch(
        '/api/bot/control',
        { method: 'POST', body: JSON.stringify({ action: 'start' }) },
        state.brokerToken,
        { timeoutMs: 15000, dedupKey: 'bot-control-start' },
      );
      if (!res.ok) {
        showToast(res.data.error || 'Erro ao iniciar robô.', 'error');
        if (res.data.snapshot) {
          applyIncomingSnapshot(res.data.snapshot, false);
        } else if (state.snapshot) {
          renderSnapshot(state.snapshot);
        }
        return;
      }
      applyIncomingSnapshot(res.data, false);
      showToast('Robô iniciado no servidor.', 'success');
    });
    if (state.snapshot) renderSnapshot(state.snapshot);
  });

  $('btnPause').addEventListener('click', async () => {
    if (!state.brokerToken || !state.snapshot) return;
    const btn = $('btnPause');
    btn.dataset.lockManagedBySnapshot = '1';
    const action = getOperationalState(state.snapshot) === 'PAUSED' ? 'start' : 'pause';
    await withActionLock('bot-pause', btn, null, async () => {
      setTextIfChanged($('btnPauseText'), 'A processar...');
      const res = await apiFetch(
        '/api/bot/control',
        { method: 'POST', body: JSON.stringify({ action }) },
        state.brokerToken,
        { timeoutMs: 10000, dedupKey: `bot-control-${action}` },
      );
      if (!res.ok) {
        showToast(res.data.error || 'Erro ao alterar estado do robô.', 'error');
        return;
      }
      applyIncomingSnapshot(res.data, false);
      showToast(action === 'pause' ? 'Operações em pausa.' : 'Operações retomadas.', 'info');
    });
    if (state.snapshot) renderSnapshot(state.snapshot);
  });

  $('btnStop').addEventListener('click', async () => {
    if (!state.brokerToken) return;
    const btn = $('btnStop');
    btn.dataset.lockManagedBySnapshot = '1';
    await withActionLock('bot-stop', btn, null, async () => {
      setTextIfChanged($('statusBadge'), 'A PARAR...');
      const res = await apiFetch(
        '/api/bot/control',
        { method: 'POST', body: JSON.stringify({ action: 'stop' }) },
        state.brokerToken,
        { timeoutMs: 10000, dedupKey: 'bot-control-stop' },
      );
      if (!res.ok) {
        showToast(res.data.error || 'Erro ao parar robô.', 'error');
        return;
      }
      applyIncomingSnapshot(res.data, false);
      showToast('Robô parado.', 'info');
    });
    if (state.snapshot) renderSnapshot(state.snapshot);
  });

  /* =========================================================
     SETTINGS MODAL
  ========================================================= */
  $('openSettingsBtn').addEventListener('click', () => {
    const snap = state.snapshot;
    if (!snap) return;
    state.modalTempAccount = snap.accountMode;
    $('cfgMaxOps').value = String((snap.config && snap.config.maxDailyTrades) || 20);
    $('cfgMaxLosses').value = String((snap.config && snap.config.maxConsecutiveLosses) || 3);
    $('cfgMarketType').value = (snap.config && snap.config.selectedMarket) || 'BINARY';
    document.querySelectorAll('#modalAccountGrid .modal-acc').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.acc === state.modalTempAccount);
    });
    openModal('settingsModal');
  });

  $('closeSettingsBtn').addEventListener('click', () => closeModal('settingsModal'));
  $('cancelSettingsBtn').addEventListener('click', () => closeModal('settingsModal'));
  ['settingsModal', 'realConfirmModal', 'aiModal', 'adminModal'].forEach((modalId) => {
    const overlay = $(modalId);
    if (overlay) {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal(modalId);
      });
    }
  });

  document.querySelectorAll('#modalAccountGrid .modal-acc').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.modalTempAccount = btn.dataset.acc;
      document.querySelectorAll('#modalAccountGrid .modal-acc').forEach((b) => {
        b.classList.toggle('active', b.dataset.acc === state.modalTempAccount);
      });
    });
  });

  $('saveSettingsBtn').addEventListener('click', async () => {
    await withActionLock('save-settings', $('saveSettingsBtn'), 'A guardar...', async () => {
      const ok = await saveCurrentParams({
        maxDailyTrades: Number($('cfgMaxOps').value) || 20,
        maxConsecutiveLosses: Number($('cfgMaxLosses').value) || 3,
        selectedMarket: $('cfgMarketType').value === 'FOREX' ? 'FOREX' : 'BINARY',
      });
      if (!ok) return;
      if (state.snapshot && state.modalTempAccount !== state.snapshot.accountMode) {
        closeModal('settingsModal');
        await switchAccount(state.modalTempAccount);
        return;
      }
      closeModal('settingsModal');
      showToast('Configurações guardadas no servidor.', 'success');
    });
  });

  /* =========================================================
     DEEPSEEK AI MODAL
  ========================================================= */
  function applyAiStatusBox(ai) {
    const statusBox = $('aiStatusBox');
    if (!statusBox || !ai) return;
    const stateName = ai.connectionState || (ai.connected ? 'CONNECTED' : ai.configured ? 'CONFIGURED_UNTESTED' : 'NOT_CONFIGURED');
    statusBox.className = stateName === 'CONNECTED' ? 'inline-info' : stateName === 'CONFIGURED_UNTESTED' ? 'inline-info' : 'inline-error';
    const requests = ai.usage ? ai.usage.totalRequests : 0;
    const okCount = ai.usage ? ai.usage.successfulRequests : 0;
    statusBox.textContent = `${ai.message} · Modelo: ${ai.model} · Pedidos: ${requests} (OK: ${okCount})`;
  }

  async function refreshAiModalStatus() {
    const statusBox = $('aiStatusBox');
    statusBox.className = 'inline-info';
    statusBox.textContent = 'A verificar estado real do serviço DeepSeek...';

    const res = await apiFetch('/api/ai/deepseek/status', {}, state.appToken);
    if (!res.ok) {
      statusBox.className = 'inline-error';
      statusBox.textContent = res.data.error || 'Erro ao consultar estado do DeepSeek.';
      return;
    }
    applyAiStatusBox(res.data);
  }

  async function openAiModal() {
    if (!state.appUser || state.appUser.role !== 'ADMIN') {
      showToast('Acesso reservado ao administrador.', 'error');
      return;
    }
    $('aiResponseWrap').classList.add('hidden');
    openModal('aiModal');
    await refreshAiModalStatus();
  }
  window.openAiModal = openAiModal;

  if ($('aiTestBtn')) {
    $('aiTestBtn').addEventListener('click', async () => {
      if (!state.appToken) return;
      const btn = $('aiTestBtn');
      btn.disabled = true;
      btn.textContent = 'A testar API real...';
      try {
        const res = await apiFetch('/api/ai/deepseek/test', { method: 'POST' }, state.appToken);
        const statusInfo = res.data && res.data.statusInfo;
        if (statusInfo) {
          applyAiStatusBox(statusInfo);
        }
        $('aiResponseWrap').classList.remove('hidden');
        if (res.ok && res.data && res.data.ok) {
          const r = res.data.result || {};
          $('aiResponseText').textContent = `Teste real bem-sucedido (${r.model || 'deepseek-chat'}, HTTP ${r.upstreamHttpStatus || 200}, ${r.latencyMs || 0}ms): "${r.content || ''}"`;
          showToast('DeepSeek CONECTADO e validado por chamada real.', 'success');
        } else {
          const r = (res.data && res.data.result) || {};
          $('aiResponseText').textContent = r.errorMessage || res.data.error || 'Falha no teste real à API DeepSeek.';
          showToast('Falha no teste real à API DeepSeek.', 'error');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Testar Ligação Real';
      }
    });
  }

  $('aiAnalyzeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prompt = $('aiPromptInput').value.trim();
    if (!prompt) {
      showToast('Escreva uma pergunta para o assistente DeepSeek.', 'error');
      return;
    }
    const strategyId = $('aiStrategySelect') ? $('aiStrategySelect').value : '';
    const saveObservation = $('aiSaveObservation') ? $('aiSaveObservation').checked : false;
    const btn = $('aiSendBtn');
    btn.disabled = true;
    btn.textContent = 'A consultar DeepSeek...';
    try {
      const headers = state.brokerToken ? { 'X-Broker-Token': state.brokerToken } : {};
      const res = await apiFetch(
        '/api/ai/deepseek/analyze',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            prompt,
            strategyId: strategyId || undefined,
            includeSystemContext: true,
            saveObservation,
          }),
        },
        state.appToken,
      );
      $('aiResponseWrap').classList.remove('hidden');
      if (!res.ok) {
        $('aiResponseText').textContent = res.data.errorMessage || res.data.error || 'Serviço DeepSeek indisponível.';
        return;
      }
      const note = res.data.savedObservationId ? '\n\n[Observação guardada na memória persistente]' : '';
      $('aiResponseText').textContent = (res.data.content || 'Resposta vazia.') + note;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Analisar com DeepSeek';
      await refreshAiModalStatus();
    }
  });

  /* =========================================================
     ADMIN PANEL & TEACHING CENTER
  ========================================================= */
  function setAdminTab(tab) {
    document.querySelectorAll('#adminTabs .acc-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    $('adminTabOverview').classList.toggle('hidden', tab !== 'overview');
    $('adminTabUsers').classList.toggle('hidden', tab !== 'users');
    $('adminTabTeaching').classList.toggle('hidden', tab !== 'teaching');
    $('adminTabAudit').classList.toggle('hidden', tab !== 'audit');
  }

  async function openAdminModal() {
    if (!state.appUser || state.appUser.role !== 'ADMIN') {
      showToast('Acesso reservado ao administrador principal.', 'error');
      return;
    }
    setInlineMsg('adminErrorBox', '');
    setAdminTab('overview');
    openModal('adminModal');
    await Promise.all([loadAdminOverview(), loadAdminUsers(), loadAdminDocs(), loadAdminAudit()]);
  }
  window.openAdminModal = openAdminModal;

  document.querySelectorAll('#adminTabs .acc-btn').forEach((btn) => {
    btn.addEventListener('click', () => setAdminTab(btn.dataset.tab));
  });

  async function loadAdminOverview() {
    const res = await apiFetch('/api/admin/overview', {}, state.appToken);
    if (!res.ok) {
      setInlineMsg('adminErrorBox', res.data.error || 'Erro ao carregar visão geral.');
      return;
    }
    const db = res.data.database || {};
    const metrics = $('adminOverviewMetrics');
    metrics.textContent = '';
    [
      ['Utilizadores', db.usersCount],
      ['Materiais', db.documentsCount],
      ['Operações', db.tradesCount],
      ['Auditoria', db.auditLogsCount],
    ].forEach(([label, value]) => {
      const box = document.createElement('div');
      box.className = 'metric-item';
      const s = document.createElement('small');
      s.textContent = String(label);
      const st = document.createElement('strong');
      st.textContent = String(value ?? 0);
      box.appendChild(s);
      box.appendChild(st);
      metrics.appendChild(box);
    });

    const list = $('adminStrategiesList');
    list.textContent = '';
    (res.data.strategies || []).forEach((s) => {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const t = document.createElement('div');
      t.className = 'admin-row-title';
      t.textContent = `${s.label} (${s.id})`;
      const m = document.createElement('div');
      m.className = 'admin-row-meta';
      m.textContent = `Auxiliares: ${(s.auxiliaryModules || []).join(', ') || 'Nenhum'}`;
      row.appendChild(t);
      row.appendChild(m);
      list.appendChild(row);
    });
  }

  async function loadAdminUsers() {
    const res = await apiFetch('/api/admin/users', {}, state.appToken);
    if (!res.ok) return;
    const list = $('adminUsersList');
    list.textContent = '';
    (res.data.users || []).forEach((u) => {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const head = document.createElement('div');
      head.className = 'admin-row-head';
      const title = document.createElement('div');
      title.className = 'admin-row-title';
      title.textContent = `${u.name} · ${u.email}`;
      const badge = document.createElement('span');
      badge.className = `status-badge mb-0 ${u.status === 'ACTIVE' ? 'running' : 'paused'}`;
      badge.textContent = `${u.role} · ${u.plan}`;
      head.appendChild(title);
      head.appendChild(badge);

      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn-ghost';
      toggleBtn.textContent = u.status === 'ACTIVE' ? 'Suspender' : 'Reativar';
      toggleBtn.onclick = async () => {
        await withActionLock(`admin-status-${u.id}`, toggleBtn, 'A atualizar...', async () => {
          const nextStatus = u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
          const r = await apiFetch(
            `/api/admin/users/${encodeURIComponent(u.id)}/status`,
            { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) },
            state.appToken,
            { timeoutMs: 10000, dedupKey: `admin-status-${u.id}` },
          );
          if (!r.ok) {
            showToast(r.data.error || 'Erro ao alterar estado.', 'error');
            return;
          }
          showToast('Estado do utilizador atualizado.', 'success');
          loadAdminUsers();
          loadAdminAudit();
        });
      };
      actions.appendChild(toggleBtn);

      ['FREE', 'PRO', 'VIP'].forEach((plan) => {
        if (u.plan === plan) return;
        const pBtn = document.createElement('button');
        pBtn.type = 'button';
        pBtn.className = 'btn-ghost';
        pBtn.textContent = `Plano ${plan}`;
        pBtn.onclick = async () => {
          await withActionLock(`admin-plan-${u.id}-${plan}`, pBtn, 'A aplicar...', async () => {
            const r = await apiFetch(
              `/api/admin/users/${encodeURIComponent(u.id)}/plan`,
              { method: 'PATCH', body: JSON.stringify({ plan }) },
              state.appToken,
              { timeoutMs: 10000, dedupKey: `admin-plan-${u.id}` },
            );
            if (!r.ok) {
              showToast(r.data.error || 'Erro ao alterar plano.', 'error');
              return;
            }
            showToast(`Plano alterado para ${plan}.`, 'success');
            loadAdminUsers();
            loadAdminAudit();
          });
        };
        actions.appendChild(pBtn);
      });

      row.appendChild(head);
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  async function loadAdminDocs() {
    const res = await apiFetch('/api/teaching-center/documents', {}, state.appToken);
    if (!res.ok) return;
    const list = $('adminDocsList');
    list.textContent = '';
    const docs = res.data.documents || [];
    if (docs.length === 0) {
      const m = document.createElement('div');
      m.className = 'admin-row-meta';
      m.textContent = 'Nenhum material registado no Centro de Ensino.';
      list.appendChild(m);
      return;
    }
    docs.forEach((doc) => {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const title = document.createElement('div');
      title.className = 'admin-row-title';
      title.textContent = `${doc.title} · [${doc.status}]`;
      const meta = document.createElement('div');
      meta.className = 'admin-row-meta';
      meta.textContent = `Tipo: ${doc.docType} · Estratégia: ${doc.strategyId || 'GERAL'}${doc.errorMessage ? ` · Erro: ${doc.errorMessage}` : ''}`;

      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';

      const analyzeBtn = document.createElement('button');
      analyzeBtn.type = 'button';
      analyzeBtn.className = 'btn-ghost';
      analyzeBtn.textContent = 'Analisar com DeepSeek';
      analyzeBtn.onclick = async () => {
        await withActionLock(`doc-analyze-${doc.id}`, analyzeBtn, 'A analisar...', async () => {
          const r = await apiFetch(
            `/api/teaching-center/documents/${encodeURIComponent(doc.id)}/analyze`,
            { method: 'POST' },
            state.appToken,
            { timeoutMs: 30000, dedupKey: `doc-analyze-${doc.id}` },
          );
          if (!r.ok) {
            showToast(r.data.error || 'Erro ao analisar material.', 'error');
          } else {
            showToast('Conhecimento extraído pelo DeepSeek.', 'success');
          }
          loadAdminDocs();
          loadAdminAudit();
        });
      };

      const validateBtn = document.createElement('button');
      validateBtn.type = 'button';
      validateBtn.className = 'btn-ghost';
      validateBtn.textContent = 'Marcar VALIDADO';
      validateBtn.onclick = async () => {
        await withActionLock(`doc-validate-${doc.id}`, validateBtn, 'A validar...', async () => {
          const r = await apiFetch(
            `/api/teaching-center/documents/${encodeURIComponent(doc.id)}/status`,
            { method: 'PATCH', body: JSON.stringify({ status: 'VALIDADO' }) },
            state.appToken,
            { timeoutMs: 10000, dedupKey: `doc-validate-${doc.id}` },
          );
          if (!r.ok) {
            showToast(r.data.error || 'Erro ao validar.', 'error');
            return;
          }
          loadAdminDocs();
          loadAdminAudit();
        });
      };

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-logout';
      delBtn.textContent = 'Apagar';
      delBtn.onclick = async () => {
        await withActionLock(`doc-delete-${doc.id}`, delBtn, 'A apagar...', async () => {
          const r = await apiFetch(
            `/api/teaching-center/documents/${encodeURIComponent(doc.id)}`,
            { method: 'DELETE' },
            state.appToken,
            { timeoutMs: 10000, dedupKey: `doc-delete-${doc.id}` },
          );
          if (!r.ok) {
            showToast(r.data.error || 'Erro ao apagar.', 'error');
            return;
          }
          loadAdminDocs();
          loadAdminOverview();
          loadAdminAudit();
        });
      };

      actions.appendChild(analyzeBtn);
      actions.appendChild(validateBtn);
      actions.appendChild(delBtn);

      row.appendChild(title);
      row.appendChild(meta);
      if (doc.extractedKnowledge) {
        const pre = document.createElement('div');
        pre.className = 'admin-pre';
        pre.textContent = doc.extractedKnowledge;
        row.appendChild(pre);
      }
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  if ($('docFileInput')) {
    $('docFileInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (file.size > 250 * 1024) {
        showToast('Ficheiro demasiado grande (máximo 250 KB de texto).', 'error');
        return;
      }
      try {
        const text = await file.text();
        $('docContentInput').value = text.slice(0, 120000);
        if (!$('docTitleInput').value.trim()) {
          $('docTitleInput').value = file.name.replace(/\.[^.]+$/, '');
        }
        showToast(`Conteúdo de "${file.name}" carregado.`, 'info');
      } catch {
        showToast('Não foi possível ler o ficheiro selecionado.', 'error');
      }
    });
  }

  $('teachingDocForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('docTitleInput').value.trim();
    const docType = $('docTypeInput').value;
    const strategyId = $('docStrategyInput').value;
    const rawContent = $('docContentInput').value.trim();
    const fileInput = $('docFileInput');
    const selectedFile = fileInput && fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
    if (!title) {
      showToast('Informe o título do material.', 'error');
      return;
    }
    const submitBtn = $('teachingDocForm').querySelector('button[type="submit"]');
    await withActionLock('teaching-doc-submit', submitBtn, 'A registar...', async () => {
      const res = await apiFetch(
        '/api/teaching-center/documents',
        {
          method: 'POST',
          body: JSON.stringify({
            title,
            fileName: selectedFile ? selectedFile.name : undefined,
            mimeType: selectedFile ? selectedFile.type : undefined,
            fileSizeBytes: selectedFile ? selectedFile.size : undefined,
            docType,
            strategyId,
            rawContent,
          }),
        },
        state.appToken,
        { timeoutMs: 15000, dedupKey: 'teaching-doc-submit' },
      );
      if (!res.ok) {
        showToast(res.data.error || 'Erro ao registar material.', 'error');
        return;
      }
      $('docTitleInput').value = '';
      $('docContentInput').value = '';
      if (fileInput) fileInput.value = '';
      showToast('Material registado com estado AGUARDANDO_ESTUDO.', 'success');
      loadAdminDocs();
      loadAdminOverview();
      loadAdminAudit();
    });
  });

  async function loadAdminAudit() {
    const res = await apiFetch('/api/admin/audit-logs?limit=50', {}, state.appToken);
    if (!res.ok) return;
    const list = $('adminAuditList');
    list.textContent = '';
    const logs = res.data.logs || [];
    if (logs.length === 0) {
      const m = document.createElement('div');
      m.className = 'admin-row-meta';
      m.textContent = 'Sem registos de auditoria.';
      list.appendChild(m);
      return;
    }
    logs.forEach((l) => {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const t = document.createElement('div');
      t.className = 'admin-row-title';
      t.textContent = `${l.action} · ${l.actorEmail}`;
      const m = document.createElement('div');
      m.className = 'admin-row-meta';
      m.textContent = `${new Date(l.createdAt).toLocaleString('pt-PT')} · ${l.targetType}${l.targetId ? ` (${l.targetId})` : ''}`;
      row.appendChild(t);
      row.appendChild(m);
      list.appendChild(row);
    });
  }

  /* =========================================================
     SESSION BOOTSTRAP ON PAGE LOAD
  ========================================================= */
  async function bootstrap() {
    const appToken = loadToken(APP_TOKEN_KEY);
    if (appToken) {
      const meRes = await apiFetch('/api/app-auth/me', {}, appToken);
      if (meRes.ok && meRes.data.user) {
        state.appToken = appToken;
        state.appUser = meRes.data.user;
      } else {
        saveToken(APP_TOKEN_KEY, '', true);
      }
    }

    const brokerToken = loadToken(BROKER_TOKEN_KEY);
    if (brokerToken && state.appUser) {
      const stRes = await apiFetch('/api/state', {}, brokerToken);
      if (stRes.ok && stRes.data && stRes.data.authenticated) {
        state.brokerToken = brokerToken;
        state.snapshot = stRes.data;
        state.selectedBroker = stRes.data.broker || 'IQ_OPTION';
        connectWs(brokerToken);
        openRobotPage();
        return;
      }
      saveToken(BROKER_TOKEN_KEY, '', true);
    }

    if (state.appUser) {
      openBrokerPage();
      return;
    }

    showSalesPage();
  }

  bootstrap();
})();
