import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  Globe,
  Info,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Minus,
  Monitor,
  Moon,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Smile,
  Sun,
  Ticket,
  User,
  UserRound,
  X
} from 'lucide-react';
import { Tooltip } from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import {
  closeDesktopWindow,
  isTauriRuntime,
  minimizeDesktopWindow,
  readLastLoginProfile,
  setDesktopMainWindowMode,
  startDesktopWindowDragging,
  type LastLoginProfile
} from '../utils/runtime';
import { BrandLogo } from './BrandLogo';
import { UserAvatar } from './UserAvatar';

type AuthViewMode = 'quick' | 'login' | 'register' | 'reset' | 'server';

export function AuthView() {
  const isDesktop = isTauriRuntime();
  const theme = useChatStore((s) => s.theme);
  const serverBaseUrl = useChatStore((s) => s.serverBaseUrl);
  const customWsUrl = useChatStore((s) => s.customWsUrl);
  const authConfig = useChatStore((s) => s.authConfig);
  const authNotice = useChatStore((s) => s.authNotice);
  const toggleTheme = useChatStore((s) => s.toggleTheme);
  const updateServerEndpoints = useChatStore((s) => s.updateServerEndpoints);
  const loadAuthConfig = useChatStore((s) => s.loadAuthConfig);
  const fetchCaptcha = useChatStore((s) => s.fetchCaptcha);
  const sendEmailCode = useChatStore((s) => s.sendEmailCode);
  const sendPasswordResetCode = useChatStore((s) => s.sendPasswordResetCode);
  const resetPasswordByEmail = useChatStore((s) => s.resetPasswordByEmail);
  const login = useChatStore((s) => s.login);
  const quickResumeLastAccount = useChatStore((s) => s.quickResumeLastAccount);
  const register = useChatStore((s) => s.register);

  const [lastProfile] = useState<LastLoginProfile | null>(() => readLastLoginProfile());
  const [view, setView] = useState<AuthViewMode>(() => (readLastLoginProfile() ? 'quick' : 'login'));
  const [returnView, setReturnView] = useState<'quick' | 'login'>(() =>
    readLastLoginProfile() ? 'quick' : 'login'
  );

  const [serverInput, setServerInput] = useState(serverBaseUrl);
  const [wsInput, setWsInput] = useState(customWsUrl);
  const [savingServer, setSavingServer] = useState(false);

  const [account, setAccount] = useState(() => readLastLoginProfile()?.account || '');
  const [rememberSession, setRememberSession] = useState(true);
  const [email, setEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [captchaId, setCaptchaId] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [captchaCode, setCaptchaCode] = useState('');

  const [showPwd, setShowPwd] = useState(false);
  const [showConfirmPwd, setShowConfirmPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  const cooldownTimerRef = useRef<number | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const accountInputRef = useRef<HTMLInputElement | null>(null);
  const lastWinHeightRef = useRef<number>(508);

  const refreshCaptcha = useCallback(async () => {
    if (!useChatStore.getState().authConfig.requireCaptcha) {
      setCaptchaId('');
      setCaptchaSvg('');
      return;
    }
    try {
      const res = await fetchCaptcha();
      setCaptchaId(res.captchaId);
      setCaptchaSvg(res.svgDataUri);
      setCaptchaCode('');
    } catch {
      // ignore transient captcha fetch error
    }
  }, [fetchCaptcha]);

  useEffect(() => {
    let active = true;
    (async () => {
      await loadAuthConfig();
      if (active) await refreshCaptcha();
    })();
    return () => {
      active = false;
      if (cooldownTimerRef.current) window.clearInterval(cooldownTimerRef.current);
    };
  }, [loadAuthConfig, refreshCaptcha]);

  // 桌面端根据当前子页内容动态调整紧凑窗高度（不重新居中，保留用户拖拽后的屏幕位置）
  useEffect(() => {
    if (!isDesktop) return;
    const hasBanner = Boolean(authNotice || errorMsg || infoMsg);
    let targetHeight = 508;
    if (view === 'quick') {
      targetHeight = hasBanner ? 548 : 508;
    } else if (view === 'login') {
      targetHeight = (authConfig.requireCaptcha ? 526 : 476) + (hasBanner ? 48 : 0);
    } else if (view === 'server') {
      targetHeight = 468 + (hasBanner ? 44 : 0);
    } else if (view === 'reset') {
      targetHeight = 616 + (hasBanner ? 44 : 0);
    } else if (view === 'register') {
      targetHeight = (authConfig.inviteCodeRequired ? 672 : 632) + (hasBanner ? 38 : 0);
    }
    if (targetHeight !== lastWinHeightRef.current) {
      lastWinHeightRef.current = targetHeight;
      void setDesktopMainWindowMode('auth', { width: 368, height: targetHeight, recenter: false });
    }
  }, [isDesktop, view, authNotice, errorMsg, infoMsg, authConfig.requireCaptcha, authConfig.inviteCodeRequired]);

  const switchView = (
    next: AuthViewMode,
    opts?: { prefillAccount?: string; focusField?: 'account' | 'password' }
  ) => {
    if (view === 'quick' || view === 'login') {
      setReturnView(view);
    }
    setView(next);
    setErrorMsg('');
    setInfoMsg('');
    if (next === 'server') {
      setServerInput(serverBaseUrl);
      setWsInput(customWsUrl);
      return;
    }
    if (next === 'login' && opts?.prefillAccount !== undefined) {
      setAccount(opts.prefillAccount);
    }
    if (next !== 'quick') {
      setPassword('');
      setConfirmPassword('');
      setEmailCode('');
      setShowPwd(false);
      setShowConfirmPwd(false);
      void refreshCaptcha();
    }
    if (opts?.focusField) {
      requestAnimationFrame(() => {
        if (opts.focusField === 'password') {
          passwordInputRef.current?.focus();
        } else {
          accountInputRef.current?.focus();
        }
      });
    }
  };

  const handleBackFromSubView = () => {
    const dest = lastProfile && returnView === 'quick' ? 'quick' : 'login';
    switchView(dest);
  };

  const handleToggleServerView = () => {
    if (view === 'server') {
      handleBackFromSubView();
    } else {
      switchView('server');
    }
  };

  const startCooldown = (seconds: number) => {
    setCooldown(seconds);
    if (cooldownTimerRef.current) window.clearInterval(cooldownTimerRef.current);
    cooldownTimerRef.current = window.setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          if (cooldownTimerRef.current) {
            window.clearInterval(cooldownTimerRef.current);
            cooldownTimerRef.current = null;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleQuickEnter = async () => {
    if (loading || !lastProfile) return;
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      const resumed = await quickResumeLastAccount();
      if (!resumed) {
        switchView('login', {
          prefillAccount: lastProfile.account,
          focusField: 'password'
        });
        setInfoMsg('请输入密码验证以继续登录');
      }
    } catch {
      switchView('login', {
        prefillAccount: lastProfile.account,
        focusField: 'password'
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSendEmailCode = async () => {
    setErrorMsg('');
    setInfoMsg('');
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('请先输入正确的邮箱地址');
      return;
    }
    if (authConfig.requireCaptcha && !captchaCode.trim()) {
      setErrorMsg('请先输入上方图形验证码再获取邮箱验证码');
      return;
    }
    setSendingCode(true);
    try {
      const res =
        view === 'reset'
          ? await sendPasswordResetCode(trimmedEmail, captchaId, captchaCode.trim())
          : await sendEmailCode(trimmedEmail, captchaId, captchaCode.trim());
      startCooldown(res.cooldownSeconds || 60);
      if (res.devCodeHint) {
        setInfoMsg(`本地开发模式未配置 SMTP，测试验证码：${res.devCodeHint}`);
      } else {
        setInfoMsg('验证码已发送至你的邮箱，10 分钟内有效');
      }
      void refreshCaptcha();
    } catch (e: any) {
      setErrorMsg(e.message || '发送验证码失败');
      void refreshCaptcha();
    } finally {
      setSendingCode(false);
    }
  };

  const fillQuickDemo = (user: string) => {
    setView('login');
    setAccount(user);
    setPassword('123456');
    setErrorMsg('');
    setInfoMsg('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      if (view === 'login') {
        if (!account.trim() || !password.trim()) {
          setErrorMsg('请输入邮箱或用户名和密码');
          return;
        }
        if (authConfig.requireCaptcha && !captchaCode.trim()) {
          setErrorMsg('请输入图形验证码');
          return;
        }
        await login({
          account: account.trim(),
          password,
          captchaId,
          captchaCode: captchaCode.trim(),
          rememberSession
        });
      } else if (view === 'reset') {
        if (!email.trim() || !email.includes('@')) {
          setErrorMsg('请输入绑定的邮箱地址');
          return;
        }
        if (!emailCode.trim()) {
          setErrorMsg('请输入 6 位邮箱重置验证码');
          return;
        }
        if (password.length < 8) {
          setErrorMsg('新密码长度至少 8 位，需包含字母和数字');
          return;
        }
        if (password !== confirmPassword) {
          setErrorMsg('两次输入的新密码不一致');
          return;
        }
        await resetPasswordByEmail({
          email: email.trim(),
          emailCode: emailCode.trim(),
          newPassword: password
        });
        const resetEmail = email.trim();
        switchView('login', { prefillAccount: resetEmail, focusField: 'password' });
        setInfoMsg('密码已重置成功，请使用新密码登录');
      } else if (view === 'register') {
        if (!email.trim() || !email.includes('@')) {
          setErrorMsg('请输入有效的邮箱地址');
          return;
        }
        if (authConfig.requireEmailCode && !emailCode.trim()) {
          setErrorMsg('请输入 6 位邮箱验证码');
          return;
        }
        if (!authConfig.requireEmailCode && authConfig.requireCaptcha && !captchaCode.trim()) {
          setErrorMsg('请输入图形验证码');
          return;
        }
        if (password.length < 8) {
          setErrorMsg('密码长度至少 8 位，需包含字母与数字');
          return;
        }
        if (authConfig.inviteCodeRequired && !inviteCode.trim()) {
          setErrorMsg('当前为内测阶段，请输入内测邀请码');
          return;
        }
        await register({
          email: email.trim(),
          emailCode: emailCode.trim() || undefined,
          username: username.trim() || undefined,
          password,
          nickname: nickname.trim() || undefined,
          captchaId: captchaId || undefined,
          captchaCode: captchaCode.trim() || undefined,
          inviteCode: inviteCode.trim() || undefined,
          rememberSession
        });
      }
    } catch (err: any) {
      setErrorMsg(err.message || '操作失败');
      void refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  const handleSaveServer = async (e?: FormEvent) => {
    e?.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    setSavingServer(true);
    try {
      await updateServerEndpoints(serverInput, wsInput);
      handleBackFromSubView();
      await refreshCaptcha();
      setInfoMsg('服务器地址已更新并同步认证策略');
    } catch (err: any) {
      setErrorMsg(err?.message || '连接服务器失败，请检查地址是否正确');
    } finally {
      setSavingServer(false);
    }
  };

  const handleResetServer = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setServerInput('');
    setWsInput('');
    setSavingServer(true);
    try {
      await updateServerEndpoints('', '');
      handleBackFromSubView();
      await refreshCaptcha();
      setInfoMsg('已恢复默认服务器配置');
    } finally {
      setSavingServer(false);
    }
  };

  const serverTooltipLabel = serverBaseUrl
    ? `服务器设置 · ${serverBaseUrl.replace(/^https?:\/\//i, '')}`
    : '服务器设置 · 当前同源站点';

  const isSubView = view === 'register' || view === 'reset' || view === 'server';
  const showCornerFold = !isSubView && Boolean(lastProfile);

  return (
    <div className={`auth-shell${isDesktop ? ' is-desktop-window' : ''}`}>
      <div className="auth-glass-window">
        {/* 左上纯净液态磨砂斜切折角（无常驻文字标签，仅悬停提示，点击无缝切换快捷登录 / 账号密码登录） */}
        {showCornerFold ? (
          <Tooltip content={view === 'quick' ? '账号密码登录' : '返回快捷登录'}>
            <button
              type="button"
              className="auth-fold-trigger"
              aria-label={view === 'quick' ? '切换为账号密码登录' : '返回上次账号快捷登录'}
              onClick={() =>
                view === 'quick'
                  ? switchView('login', {
                      prefillAccount: lastProfile?.account || '',
                      focusField: 'password'
                    })
                  : switchView('quick')
              }
            >
              <span className="auth-fold-triangle" aria-hidden="true" />
              {view === 'quick' ? <Monitor size={15} /> : <UserRound size={15} />}
            </button>
          </Tooltip>
        ) : null}

        {/* 极简可拖拽内嵌顶栏（主态左上角完全留白；子页显示液态玻璃返回按钮；右上配齐 ⚙ ☾ | — ×） */}
        <header
          className="auth-topbar"
          data-tauri-drag-region={isDesktop ? true : undefined}
          onPointerDown={(e) => {
            if (!isDesktop || e.button !== 0) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('button, input, a')) return;
            void startDesktopWindowDragging();
          }}
        >
          {isSubView ? (
            <button
              type="button"
              className="auth-back-pill"
              onClick={handleBackFromSubView}
            >
              <ChevronLeft size={14} />
              <span>返回</span>
            </button>
          ) : (
            <span aria-hidden="true" />
          )}

          <div className="auth-topbar-controls">
            <Tooltip content={serverTooltipLabel}>
              <button
                type="button"
                className={`auth-tool-btn${view === 'server' ? ' is-active' : ''}`}
                aria-label="服务器设置"
                onClick={handleToggleServerView}
              >
                <Settings size={13.5} />
              </button>
            </Tooltip>

            <Tooltip content={theme === 'light' ? '切换深色模式' : '切换浅色模式'}>
              <button
                type="button"
                className="auth-tool-btn"
                aria-label={theme === 'light' ? '切换深色模式' : '切换浅色模式'}
                onClick={toggleTheme}
              >
                {theme === 'light' ? <Moon size={13.5} /> : <Sun size={14} />}
              </button>
            </Tooltip>

            {isDesktop ? (
              <>
                <span className="auth-ctrl-sep" aria-hidden="true" />
                <Tooltip content="最小化">
                  <button
                    type="button"
                    className="auth-tool-btn"
                    aria-label="最小化窗口"
                    onClick={() => void minimizeDesktopWindow()}
                  >
                    <Minus size={13.5} />
                  </button>
                </Tooltip>
                <Tooltip content="关闭">
                  <button
                    type="button"
                    className="auth-tool-btn is-close"
                    aria-label="关闭窗口"
                    onClick={() => void closeDesktopWindow()}
                  >
                    <X size={13.5} />
                  </button>
                </Tooltip>
              </>
            ) : null}
          </div>
        </header>

        {/* 主内容区 */}
        <div className="auth-window-body">
          {authNotice ? (
            <div className="auth-glass-banner is-warning" role="status">
              <AlertCircle size={14} />
              <span>{authNotice}</span>
            </div>
          ) : null}

          {/* 视图 1：上次登录账号头像一键进入（图三式极简卡片） */}
          {view === 'quick' && lastProfile ? (
            <div key="quick" className="auth-pane-enter auth-quick-pane">
              <div className="auth-avatar-crystal">
                <UserAvatar
                  name={lastProfile.nickname}
                  seed={lastProfile.username}
                  src={lastProfile.avatar}
                  size="xl"
                />
              </div>

              <h1 className="auth-main-title auth-quick-name">{lastProfile.nickname}</h1>

              {infoMsg ? (
                <div className="auth-glass-banner is-info" role="status">
                  <Info size={14} />
                  <span>{infoMsg}</span>
                </div>
              ) : null}
              {errorMsg ? (
                <div className="auth-glass-banner is-error" role="alert">
                  <AlertCircle size={14} />
                  <span>{errorMsg}</span>
                </div>
              ) : null}

              <div className="auth-quick-cta">
                <button
                  type="button"
                  className="auth-platinum-btn"
                  disabled={loading}
                  onClick={() => void handleQuickEnter()}
                >
                  {loading ? <Loader2 size={16} className="auth-spin" /> : null}
                  <span>{loading ? '正在进入…' : '进入脉信'}</span>
                </button>
              </div>

              <footer className="auth-footer-links">
                <button
                  type="button"
                  className="auth-text-link"
                  onClick={() => switchView('login', { prefillAccount: '', focusField: 'account' })}
                >
                  切换账号
                </button>
                <span className="auth-footer-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="auth-text-link"
                  onClick={() => switchView('register')}
                >
                  注册账号
                </button>
              </footer>
            </div>
          ) : null}

          {/* 视图 2：服务器配置独立子页（点右上角 ⚙ 进入） */}
          {view === 'server' ? (
            <form key="server" className="auth-pane-enter auth-sub-pane" onSubmit={(e) => void handleSaveServer(e)}>
              <div className="auth-sub-header">
                <h1 className="auth-main-title">服务器设置</h1>
                <p className="auth-sub-desc">支持自托管与云端服务地址</p>
              </div>

              <div className="auth-form-fields">
                <label className="auth-crystal-field">
                  <span className="auth-field-ic">
                    <Globe size={15} />
                  </span>
                  <input
                    type="text"
                    className="auth-field-input"
                    aria-label="后端服务地址"
                    placeholder="例如 https://chat.example.com 或 http://127.0.0.1:8080"
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                  />
                </label>

                <label className="auth-crystal-field">
                  <span className="auth-field-ic">
                    <Server size={15} />
                  </span>
                  <input
                    type="text"
                    className="auth-field-input"
                    aria-label="自定义 WebSocket 地址（可选）"
                    placeholder="自定义 WebSocket（留空自动推导）"
                    value={wsInput}
                    onChange={(e) => setWsInput(e.target.value)}
                  />
                </label>
              </div>

              {errorMsg ? (
                <div className="auth-glass-banner is-error" role="alert">
                  <AlertCircle size={14} />
                  <span>{errorMsg}</span>
                </div>
              ) : null}

              <div className="auth-server-actions">
                <button
                  type="button"
                  className="auth-crystal-sec-btn"
                  disabled={savingServer}
                  onClick={() => void handleResetServer()}
                >
                  恢复默认
                </button>
                <button
                  type="submit"
                  className="auth-platinum-btn"
                  disabled={savingServer}
                >
                  {savingServer ? <Loader2 size={15} className="auth-spin" /> : null}
                  <span>{savingServer ? '连接中…' : '保存并连接'}</span>
                </button>
              </div>
            </form>
          ) : null}

          {/* 视图 3/4/5：账号密码登录 / 邮箱注册 / 找回密码 */}
          {view === 'login' || view === 'register' || view === 'reset' ? (
            <form key={view} className="auth-pane-enter auth-form-pane" onSubmit={(e) => void handleSubmit(e)}>
              {view === 'login' ? (
                <div className="auth-login-hero">
                  <div className="auth-brand-orb">
                    <BrandLogo size={54} />
                  </div>
                  <h1 className="auth-main-title">脉信</h1>
                </div>
              ) : (
                <div className="auth-sub-header">
                  <h1 className="auth-main-title">{view === 'register' ? '邮箱注册' : '找回密码'}</h1>
                  <p className="auth-sub-desc">
                    {view === 'register' ? '使用邮箱创建你的账号' : '通过绑定邮箱验证并重置密码'}
                  </p>
                </div>
              )}

              <div className="auth-form-fields">
                {view === 'login' ? (
                  <label className="auth-crystal-field">
                    <span className="auth-field-ic">
                      <User size={15} />
                    </span>
                    <input
                      ref={accountInputRef}
                      type="text"
                      className="auth-field-input"
                      aria-label="邮箱或用户名"
                      placeholder="邮箱或用户名"
                      autoComplete="username"
                      value={account}
                      onChange={(e) => setAccount(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="auth-crystal-field">
                    <span className="auth-field-ic">
                      <Mail size={15} />
                    </span>
                    <input
                      type="email"
                      className="auth-field-input"
                      aria-label="邮箱地址"
                      placeholder={view === 'reset' ? '绑定邮箱地址' : '邮箱地址'}
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                )}

                {/* 登录态：密码紧随账号更符合直觉；注册/找回态：先验证码再邮箱验证码再密码 */}
                {view === 'login' ? (
                  <label className="auth-crystal-field">
                    <span className="auth-field-ic">
                      <Lock size={15} />
                    </span>
                    <input
                      ref={passwordInputRef}
                      type={showPwd ? 'text' : 'password'}
                      className="auth-field-input"
                      aria-label="密码"
                      placeholder="密码"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="auth-eye-btn"
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPwd((v) => !v)}
                    >
                      {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </label>
                ) : null}

                {authConfig.requireCaptcha ? (
                  <div className="auth-row">
                    <label className="auth-crystal-field auth-flex-1">
                      <span className="auth-field-ic">
                        <ShieldCheck size={15} />
                      </span>
                      <input
                        type="text"
                        className="auth-field-input"
                        aria-label="图形验证码"
                        placeholder="图形验证码"
                        maxLength={6}
                        autoComplete="off"
                        value={captchaCode}
                        onChange={(e) => setCaptchaCode(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="auth-crystal-captcha"
                      title="点击刷新验证码"
                      aria-label="刷新图形验证码"
                      onClick={() => void refreshCaptcha()}
                    >
                      {captchaSvg ? <img src={captchaSvg} alt="图形验证码" /> : <RefreshCw size={15} />}
                    </button>
                  </div>
                ) : null}

                {view === 'reset' || (view === 'register' && authConfig.requireEmailCode) ? (
                  <div className="auth-row">
                    <label className="auth-crystal-field auth-flex-1">
                      <span className="auth-field-ic">
                        <KeyRound size={15} />
                      </span>
                      <input
                        type="text"
                        className="auth-field-input"
                        aria-label="6 位邮箱验证码"
                        placeholder="6 位邮箱验证码"
                        maxLength={6}
                        autoComplete="one-time-code"
                        value={emailCode}
                        onChange={(e) => setEmailCode(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="auth-crystal-sec-btn auth-code-btn"
                      disabled={sendingCode || cooldown > 0}
                      onClick={() => void handleSendEmailCode()}
                    >
                      {sendingCode ? <Loader2 size={14} className="auth-spin" /> : null}
                      <span>{cooldown > 0 ? `${cooldown}s` : '获取验证码'}</span>
                    </button>
                  </div>
                ) : null}

                {view !== 'login' ? (
                  <label className="auth-crystal-field">
                    <span className="auth-field-ic">
                      <Lock size={15} />
                    </span>
                    <input
                      type={showPwd ? 'text' : 'password'}
                      className="auth-field-input"
                      aria-label={view === 'reset' ? '新密码' : '密码'}
                      placeholder={
                        view === 'reset'
                          ? '新密码（至少 8 位，含字母与数字）'
                          : '密码（至少 8 位，含字母与数字）'
                      }
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="auth-eye-btn"
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPwd((v) => !v)}
                    >
                      {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </label>
                ) : null}

                {view === 'reset' ? (
                  <label className="auth-crystal-field">
                    <span className="auth-field-ic">
                      <Lock size={15} />
                    </span>
                    <input
                      type={showConfirmPwd ? 'text' : 'password'}
                      className="auth-field-input"
                      aria-label="确认新密码"
                      placeholder="再次确认新密码"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="auth-eye-btn"
                      aria-label={showConfirmPwd ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowConfirmPwd((v) => !v)}
                    >
                      {showConfirmPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </label>
                ) : null}

                {view === 'register' ? (
                  <div className="auth-row">
                    <label className="auth-crystal-field auth-flex-1">
                      <span className="auth-field-ic">
                        <Smile size={15} />
                      </span>
                      <input
                        type="text"
                        className="auth-field-input"
                        aria-label="昵称（可选）"
                        placeholder="昵称（可选）"
                        value={nickname}
                        onChange={(e) => setNickname(e.target.value)}
                      />
                    </label>
                    <label className="auth-crystal-field auth-flex-1">
                      <span className="auth-field-ic">
                        <User size={15} />
                      </span>
                      <input
                        type="text"
                        className="auth-field-input"
                        aria-label="用户名（可选）"
                        placeholder="用户名（可选）"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                      />
                    </label>
                  </div>
                ) : null}

                {view === 'register' && authConfig.inviteCodeRequired ? (
                  <label className="auth-crystal-field">
                    <span className="auth-field-ic">
                      <Ticket size={15} />
                    </span>
                    <input
                      type="text"
                      className="auth-field-input"
                      aria-label="内测邀请码"
                      placeholder="内测邀请码"
                      autoComplete="off"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                    />
                  </label>
                ) : null}

                {view === 'login' ? (
                  <div className="auth-meta-row">
                    <label className="auth-remember-check">
                      <input
                        type="checkbox"
                        className="auth-check-native"
                        checked={rememberSession}
                        onChange={(e) => setRememberSession(e.target.checked)}
                      />
                      <span className={`auth-check-box${rememberSession ? ' is-checked' : ''}`} aria-hidden="true">
                        <Check size={11} strokeWidth={2.8} />
                      </span>
                      <span>记住登录状态</span>
                    </label>
                    <button
                      type="button"
                      className="auth-text-link is-compact"
                      onClick={() => switchView('reset')}
                    >
                      忘记密码
                    </button>
                  </div>
                ) : null}

                {infoMsg ? (
                  <div className="auth-glass-banner is-info" role="status">
                    <Info size={14} />
                    <span>{infoMsg}</span>
                  </div>
                ) : null}
                {errorMsg ? (
                  <div className="auth-glass-banner is-error" role="alert">
                    <AlertCircle size={14} />
                    <span>{errorMsg}</span>
                  </div>
                ) : null}

                <button
                  type="submit"
                  className="auth-platinum-btn auth-submit-btn"
                  disabled={loading}
                >
                  {loading ? <Loader2 size={16} className="auth-spin" /> : null}
                  <span>
                    {loading
                      ? view === 'login'
                        ? '登录中…'
                        : view === 'register'
                          ? '正在创建…'
                          : '正在重置…'
                      : view === 'login'
                        ? '登录'
                        : view === 'register'
                          ? '创建账号'
                          : '重置密码'}
                  </span>
                </button>
              </div>

              {view === 'login' ? (
                <footer className="auth-footer-links">
                  <button
                    type="button"
                    className="auth-text-link"
                    onClick={() => switchView('register')}
                  >
                    邮箱注册
                  </button>
                  {lastProfile ? (
                    <>
                      <span className="auth-footer-sep" aria-hidden="true" />
                      <button
                        type="button"
                        className="auth-text-link"
                        onClick={() => switchView('quick')}
                      >
                        快速登录
                      </button>
                    </>
                  ) : null}
                </footer>
              ) : null}

              {!isDesktop && view === 'login' && authConfig.allowDemoQuickLogin ? (
                <div className="auth-demo-row" aria-label="本地快捷体验账号">
                  <span className="auth-demo-label">快捷体验</span>
                  <div className="auth-demo-pills">
                    {(['alice', 'bob', 'charlie'] as const).map((u) => (
                      <button
                        key={u}
                        type="button"
                        className={`auth-demo-pill${account === u ? ' is-active' : ''}`}
                        onClick={() => fillQuickDemo(u)}
                      >
                        {u[0].toUpperCase() + u.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </form>
          ) : null}
        </div>
      </div>
    </div>
  );
}
