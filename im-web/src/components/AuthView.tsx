import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Mail,
  Moon,
  RefreshCw,
  Server,
  ShieldCheck,
  Smile,
  Sun,
  Ticket,
  User
} from 'lucide-react';
import {
  Banner,
  Divider,
  GlassButton,
  GlassIconButton,
  GlassSegmentedControl,
  GlassSurface,
  Text,
  TextField,
  Tooltip
} from '@ttqtt/liquid-glass-react';
import { useChatStore } from '../stores/chat';
import { isTauriRuntime } from '../utils/runtime';
import { BrandLogo } from './BrandLogo';
import { PearlGlassDock } from './PearlGlassDock';

type AuthMode = 'login' | 'register' | 'reset';

export function AuthView() {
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
  const register = useChatStore((s) => s.register);

  const [mode, setMode] = useState<AuthMode>('login');
  const [navDir, setNavDir] = useState<'none' | 'push' | 'pop' | 'switch'>('none');
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverInput, setServerInput] = useState(serverBaseUrl);
  const [wsInput, setWsInput] = useState(customWsUrl);
  const [savingServer, setSavingServer] = useState(false);
  const [account, setAccount] = useState('');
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

  const switchMode = (next: AuthMode) => {
    if (next === mode) return;
    if (next === 'reset') setNavDir('push');
    else if (mode === 'reset') setNavDir('pop');
    else setNavDir('switch');
    setMode(next);
    setErrorMsg('');
    setInfoMsg('');
    setPassword('');
    setConfirmPassword('');
    setEmailCode('');
    setShowPwd(false);
    setShowConfirmPwd(false);
    refreshCaptcha();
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
        mode === 'reset'
          ? await sendPasswordResetCode(trimmedEmail, captchaId, captchaCode.trim())
          : await sendEmailCode(trimmedEmail, captchaId, captchaCode.trim());
      startCooldown(res.cooldownSeconds || 60);
      if (res.devCodeHint) {
        setInfoMsg(`本地开发模式未配置 SMTP，测试验证码：${res.devCodeHint}`);
      } else {
        setInfoMsg('验证码已发送至你的邮箱，10 分钟内有效');
      }
      refreshCaptcha();
    } catch (e: any) {
      setErrorMsg(e.message || '发送验证码失败');
      refreshCaptcha();
    } finally {
      setSendingCode(false);
    }
  };

  const fillQuick = (user: string) => {
    setMode('login');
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
      if (mode === 'login') {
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
          captchaCode: captchaCode.trim()
        });
      } else if (mode === 'reset') {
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
        switchMode('login');
        setAccount(resetEmail);
        setInfoMsg('密码已重置成功，请使用新密码登录');
      } else {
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
          inviteCode: inviteCode.trim() || undefined
        });
      }
    } catch (err: any) {
      setErrorMsg(err.message || '操作失败');
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  };

  const handleSaveServer = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setSavingServer(true);
    try {
      await updateServerEndpoints(serverInput, wsInput);
      setShowServerConfig(false);
      await refreshCaptcha();
      setInfoMsg('服务器地址已更新并同步认证策略');
    } catch (e: any) {
      setErrorMsg(e?.message || '连接服务器失败，请检查地址是否正确');
    } finally {
      setSavingServer(false);
    }
  };

  const handleResetServer = async () => {
    setServerInput('');
    setWsInput('');
    setSavingServer(true);
    try {
      await updateServerEndpoints('', '');
      setShowServerConfig(false);
      await refreshCaptcha();
      setInfoMsg('已恢复默认服务器配置');
    } finally {
      setSavingServer(false);
    }
  };

  const serverDisplayLabel = serverBaseUrl
    ? serverBaseUrl.replace(/^https?:\/\//i, '')
    : '当前同源站点';

  return (
    <div className="auth-shell">
      <div className="theme-corner">
        <Tooltip content="配置服务器地址">
          <GlassIconButton
            aria-label="配置服务器地址"
            variant="glass"
            refraction={18}
            chroma
            className="floating-crystal-pill"
            onClick={() => {
              setServerInput(serverBaseUrl);
              setWsInput(customWsUrl);
              setShowServerConfig((v) => !v);
            }}
          >
            <Server size={16} />
          </GlassIconButton>
        </Tooltip>
        <Tooltip content={theme === 'light' ? '切换深色模式' : '切换浅色模式'}>
          <GlassIconButton
            aria-label={theme === 'light' ? '切换深色模式' : '切换浅色模式'}
            variant="glass"
            refraction={18}
            chroma
            className="floating-crystal-pill"
            onClick={toggleTheme}
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </GlassIconButton>
        </Tooltip>
      </div>

      <GlassSurface size="large" radius={30} refraction={22} className="auth-card">
        <header className="auth-header">
          <div className="brand-logo-wrap">
            <BrandLogo size={56} />
          </div>
          <h1 className="brand-name">
            脉信<span className="brand-en">PulseIM</span>
          </h1>
          <Text variant="footnote" tone="secondary" style={{ margin: 0 }}>
            {mode === 'login'
              ? '欢迎回来，安全登录工作台'
              : mode === 'register'
                ? '使用邮箱创建你的账号'
                : '通过绑定邮箱重置登录密码'}
          </Text>
          {isTauriRuntime() || serverBaseUrl ? (
            <button
              type="button"
              className="server-endpoint-pill"
              title="点击切换后端服务器地址"
              onClick={() => {
                setServerInput(serverBaseUrl);
                setWsInput(customWsUrl);
                setShowServerConfig((v) => !v);
              }}
            >
              <Globe size={12} />
              <span>{serverDisplayLabel}</span>
            </button>
          ) : null}
        </header>

        {showServerConfig ? (
          <div className="server-config-panel">
            <Text variant="caption1" emphasized style={{ margin: 0 }}>
              服务器连接配置（支持自托管 / 云端域名）
            </Text>
            <TextField
              label="后端服务地址"
              labelHidden
              placeholder="例如 https://chat.example.com 或 http://127.0.0.1:8080"
              value={serverInput}
              onChange={(e) => setServerInput(e.target.value)}
              leading={<Globe size={14} />}
            />
            <TextField
              label="自定义 WebSocket 地址（可选）"
              labelHidden
              placeholder="留空自动推导，如 wss://chat.example.com/ws"
              value={wsInput}
              onChange={(e) => setWsInput(e.target.value)}
              leading={<Server size={14} />}
            />
            <div className="server-config-actions">
              <GlassButton variant="plain" controlSize="small" onClick={() => void handleResetServer()}>
                恢复默认
              </GlassButton>
              <GlassButton
                variant="glassProminent"
                controlSize="small"
                loading={savingServer}
                onClick={() => void handleSaveServer()}
              >
                保存并连接
              </GlassButton>
            </div>
          </div>
        ) : null}

        {authNotice ? <Banner title="会话提示" message={authNotice} tone="warning" /> : null}

        {mode !== 'reset' ? (
          <GlassSegmentedControl
            className="segmented-full"
            aria-label="认证模式切换"
            value={mode}
            onValueChange={(v) => switchMode(v as AuthMode)}
            items={[
              { value: 'login', label: '登录' },
              { value: 'register', label: '邮箱注册' }
            ]}
          />
        ) : (
          <div className="reset-bar">
            <GlassButton
              variant="plain"
              controlSize="small"
              className="ios-back-btn"
              icon={<ChevronLeft size={16} />}
              onClick={() => switchMode('login')}
            >
              登录
            </GlassButton>
            <Text variant="subhead" emphasized style={{ margin: 0, textAlign: 'center' }}>
              找回密码
            </Text>
            <span aria-hidden="true" />
          </div>
        )}

        <form key={mode} className={`auth-form auth-stage-${navDir}`} onSubmit={handleSubmit}>
          {mode === 'login' ? (
            <TextField
              label="邮箱或用户名"
              labelHidden
              placeholder="邮箱或用户名"
              autoComplete="username"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              leading={<User size={15} />}
            />
          ) : (
            <TextField
              label="邮箱地址"
              labelHidden
              type="email"
              placeholder={mode === 'reset' ? '输入账号绑定的邮箱地址' : '邮箱地址'}
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              leading={<Mail size={15} />}
            />
          )}

          {authConfig.requireCaptcha ? (
            <div className="auth-row">
              <div className="flex-1">
                <TextField
                  label="图形验证码"
                  labelHidden
                  placeholder="图形验证码"
                  maxLength={6}
                  autoComplete="off"
                  value={captchaCode}
                  onChange={(e) => setCaptchaCode(e.target.value)}
                  leading={<ShieldCheck size={15} />}
                />
              </div>
              <button
                type="button"
                className="captcha-box"
                title="点击刷新验证码"
                onClick={refreshCaptcha}
              >
                {captchaSvg ? <img src={captchaSvg} alt="图形验证码" /> : <RefreshCw size={15} />}
              </button>
            </div>
          ) : null}

          {mode === 'reset' || (mode === 'register' && authConfig.requireEmailCode) ? (
            <div className="auth-row">
              <div className="flex-1">
                <TextField
                  label="6 位邮箱验证码"
                  labelHidden
                  placeholder="6 位邮箱验证码"
                  maxLength={6}
                  autoComplete="one-time-code"
                  value={emailCode}
                  onChange={(e) => setEmailCode(e.target.value)}
                  leading={<KeyRound size={15} />}
                />
              </div>
              <GlassButton
                variant="glass"
                refraction={16}
                className="floating-crystal-pill"
                disabled={sendingCode || cooldown > 0}
                loading={sendingCode}
                onClick={handleSendEmailCode}
              >
                {cooldown > 0 ? `${cooldown}s` : '获取验证码'}
              </GlassButton>
            </div>
          ) : null}

          <TextField
            label="密码"
            labelHidden
            type={showPwd ? 'text' : 'password'}
            placeholder={
              mode === 'login'
                ? '密码'
                : mode === 'reset'
                  ? '新密码（至少 8 位，含字母与数字）'
                  : '密码（至少 8 位，含字母与数字）'
            }
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            leading={<Lock size={15} />}
            trailing={
              <GlassIconButton
                aria-label={showPwd ? '隐藏密码' : '显示密码'}
                variant="plain"
                controlSize="small"
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
              </GlassIconButton>
            }
          />

          {mode === 'reset' ? (
            <TextField
              label="确认新密码"
              labelHidden
              type={showConfirmPwd ? 'text' : 'password'}
              placeholder="再次确认新密码"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              leading={<Lock size={15} />}
              trailing={
                <GlassIconButton
                  aria-label={showConfirmPwd ? '隐藏密码' : '显示密码'}
                  variant="plain"
                  controlSize="small"
                  onClick={() => setShowConfirmPwd((v) => !v)}
                >
                  {showConfirmPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                </GlassIconButton>
              }
            />
          ) : null}

          {mode === 'register' ? (
            <div className="auth-row">
              <div className="flex-1">
                <TextField
                  label="昵称（可选）"
                  labelHidden
                  placeholder="昵称（可选）"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  leading={<Smile size={15} />}
                />
              </div>
              <div className="flex-1">
                <TextField
                  label="用户名（可选）"
                  labelHidden
                  placeholder="用户名（可选）"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  leading={<User size={15} />}
                />
              </div>
            </div>
          ) : null}

          {mode === 'register' && authConfig.inviteCodeRequired ? (
            <TextField
              label="内测邀请码"
              labelHidden
              placeholder="内测邀请码"
              autoComplete="off"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              leading={<Ticket size={15} />}
            />
          ) : null}

          {mode === 'login' ? (
            <div className="forgot-row">
              <GlassButton variant="plain" controlSize="small" onClick={() => switchMode('reset')}>
                忘记密码？
              </GlassButton>
            </div>
          ) : null}

          {infoMsg ? <Banner title="提示" message={infoMsg} tone="info" /> : null}
          {errorMsg ? <Banner title="校验失败" message={errorMsg} tone="error" /> : null}

          <GlassButton
            type="submit"
            variant="glassProminent"
            refraction={18}
            chroma
            controlSize="large"
            loading={loading}
            trailingIcon={!loading ? <ArrowRight size={15} /> : undefined}
            style={{ width: '100%', marginTop: 4 }}
          >
            {mode === 'login' ? '登录' : mode === 'register' ? '创建账号' : '确认重置密码'}
          </GlassButton>
        </form>

        {!isTauriRuntime() && mode === 'login' && authConfig.allowDemoQuickLogin ? (
          <>
            <Divider />
            <footer className="quick-row">
              <Text variant="caption1" tone="secondary" style={{ margin: 0 }}>
                本地快捷体验
              </Text>
              <PearlGlassDock
                refraction={22}
                lensRefraction={30}
                className="quick-dock-pill"
                syncKey={account}
                aria-label="本地快捷体验账号"
              >
                {(['alice', 'bob', 'charlie'] as const).map((u) => (
                  <button
                    key={u}
                    type="button"
                    data-dock-item
                    data-active={account === u ? 'true' : undefined}
                    data-default-lens={u === 'alice' && !account ? 'true' : undefined}
                    className="pearl-dock-item"
                    onClick={() => fillQuick(u)}
                  >
                    {u[0].toUpperCase() + u.slice(1)}
                  </button>
                ))}
              </PearlGlassDock>
            </footer>
          </>
        ) : null}
      </GlassSurface>
    </div>
  );
}
