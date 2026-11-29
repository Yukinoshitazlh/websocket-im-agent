import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Ban,
  Bell,
  BellOff,
  Camera,
  Check,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Mail,
  MessageCircle,
  Moon,
  RotateCcw,
  Sparkles,
  Sun,
  UserCheck,
  UserMinus,
  UserPlus,
  Volume2,
  VolumeX
} from 'lucide-react';
import {
  Banner,
  DisclosureGroup,
  GlassBadge,
  GlassButton,
  GlassDialog,
  GlassIconButton,
  GlassSwitch,
  List,
  ListRow,
  ListSection,
  MaterialView,
  Text,
  TextField
} from '@ttqtt/liquid-glass-react';
import { selectPresenceSummaryText, useChatStore } from '../stores/chat';
import type { UserProfile } from '../types/im';
import { playMessageChime } from '../utils/sound';
import { UserAvatar } from './UserAvatar';

const STATUS_PRESETS = [
  { emoji: '🟢', text: '在线办公' },
  { emoji: '💻', text: '专注编码中' },
  { emoji: '📅', text: '正在开会' },
  { emoji: '☕', text: '午休茶歇中' },
  { emoji: '🎧', text: '专注勿扰' },
  { emoji: '🏠', text: '下班啦' }
];

interface ProfileModalProps {
  profile: UserProfile | null;
  onClose: () => void;
}

export function ProfileModal({ profile, onClose }: ProfileModalProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const wsState = useChatStore((s) => s.wsState);
  const soundEnabled = useChatStore((s) => s.soundEnabled);
  const desktopNotifyEnabled = useChatStore((s) => s.desktopNotifyEnabled);
  const theme = useChatStore((s) => s.theme);
  const demoMode = useChatStore((s) => s.demoMode);
  const authConfig = useChatStore((s) => s.authConfig);
  const presenceSettings = useChatStore((s) => s.presenceSettings);
  const presenceSummaryText = useChatStore(selectPresenceSummaryText);

  const loadMyLlmConfig = useChatStore((s) => s.loadMyLlmConfig);
  const saveMyLlmConfig = useChatStore((s) => s.saveMyLlmConfig);
  const uploadAvatarFile = useChatStore((s) => s.uploadAvatarFile);
  const updateMyProfile = useChatStore((s) => s.updateMyProfile);
  const sendBindEmailCode = useChatStore((s) => s.sendBindEmailCode);
  const updateMyEmail = useChatStore((s) => s.updateMyEmail);
  const changeMyPassword = useChatStore((s) => s.changeMyPassword);
  const toggleSound = useChatStore((s) => s.toggleSound);
  const toggleDesktopNotify = useChatStore((s) => s.toggleDesktopNotify);
  const toggleTheme = useChatStore((s) => s.toggleTheme);
  const toggleDemoMode = useChatStore((s) => s.toggleDemoMode);
  const sendFriendRequest = useChatStore((s) => s.sendFriendRequest);
  const acceptFriendRequest = useChatStore((s) => s.acceptFriendRequest);
  const deleteFriend = useChatStore((s) => s.deleteFriend);
  const blockUser = useChatStore((s) => s.blockUser);
  const unblockUser = useChatStore((s) => s.unblockUser);
  const startDirect = useChatStore((s) => s.startDirect);
  const setNavTab = useChatStore((s) => s.setNavTab);
  const setShowPresenceModal = useChatStore((s) => s.setShowPresenceModal);
  const setLightboxUrl = useChatStore((s) => s.setLightboxUrl);
  const pushToast = useChatStore((s) => s.pushToast);
  const requestConfirm = useChatStore((s) => s.requestConfirm);

  const isSelf = Boolean(profile && currentUser && String(profile.id) === String(currentUser.id));

  const [formNickname, setFormNickname] = useState('');
  const [formAvatar, setFormAvatar] = useState('');
  const [formSignature, setFormSignature] = useState('');
  const [formBio, setFormBio] = useState('');
  const [formStatusEmoji, setFormStatusEmoji] = useState('');
  const [formStatusText, setFormStatusText] = useState('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);

  const [formEmail, setFormEmail] = useState('');
  const [emailVerifyCode, setEmailVerifyCode] = useState('');
  const [emailCurrentPwd, setEmailCurrentPwd] = useState('');
  const [showEmailPwd, setShowEmailPwd] = useState(false);
  const [sendingEmailCode, setSendingEmailCode] = useState(false);
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [emailDevHint, setEmailDevHint] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOldPwd, setShowOldPwd] = useState(false);
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [showConfirmPwd, setShowConfirmPwd] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  const [llmEnabled, setLlmEnabled] = useState(false);
  const [llmBaseUrl, setLlmBaseUrl] = useState('https://api.deepseek.com/v1');
  const [llmModel, setLlmModel] = useState('deepseek-chat');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [llmKeyMask, setLlmKeyMask] = useState('');
  const [llmHasKey, setLlmHasKey] = useState(false);
  const [showLlmKey, setShowLlmKey] = useState(false);
  const [savingLlm, setSavingLlm] = useState(false);

  const [friendRemark, setFriendRemark] = useState('');
  const [relationBusy, setRelationBusy] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const emailTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (emailTimerRef.current) window.clearInterval(emailTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!profile) return;
    setFormNickname(profile.nickname || '');
    setFormAvatar(profile.avatar || '');
    setFormSignature(profile.signature || '');
    setFormBio(profile.bio || '');
    setFormStatusEmoji(profile.statusEmoji || '');
    setFormStatusText(profile.statusText || '');
    setFormEmail('');
    setEmailVerifyCode('');
    setEmailCurrentPwd('');
    setShowEmailPwd(false);
    setEmailDevHint('');
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowOldPwd(false);
    setShowNewPwd(false);
    setShowConfirmPwd(false);
    setLlmApiKey('');
    setShowLlmKey(false);
    setFriendRemark('');

    if (currentUser && String(profile.id) === String(currentUser.id)) {
      void (async () => {
        const cfg = await loadMyLlmConfig();
        if (cfg) {
          setLlmEnabled(cfg.enabled);
          setLlmBaseUrl(cfg.baseUrl || 'https://api.deepseek.com/v1');
          setLlmModel(cfg.model || 'deepseek-chat');
          setLlmKeyMask(cfg.apiKeyMask || '');
          setLlmHasKey(cfg.hasApiKey);
        }
      })();
    }
  }, [profile, currentUser, loadMyLlmConfig]);

  const triggerAvatarPick = () => {
    if (!profile) return;
    if (!isSelf) {
      if (profile.avatar) setLightboxUrl(profile.avatar);
      return;
    }
    avatarInputRef.current?.click();
  };

  const handleAvatarSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      pushToast('请选择图片格式文件作为头像', 'error');
      return;
    }
    setUploadingAvatar(true);
    try {
      const url = await uploadAvatarFile(file);
      setFormAvatar(url);
      pushToast('头像已上传，点击「保存个人资料」即可生效', 'success');
    } catch (err: any) {
      pushToast(err.message || '头像上传失败', 'error');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!formNickname.trim()) {
      pushToast('昵称不能为空', 'error');
      return;
    }
    setSavingProfile(true);
    try {
      await updateMyProfile({
        nickname: formNickname.trim(),
        avatar: formAvatar.trim(),
        signature: formSignature.trim(),
        bio: formBio.trim(),
        statusEmoji: formStatusEmoji.trim(),
        statusText: formStatusText.trim()
      });
      onClose();
    } catch (err: any) {
      pushToast(err.message || '保存失败', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const startEmailCooldown = (seconds: number) => {
    setEmailCooldown(seconds);
    if (emailTimerRef.current) window.clearInterval(emailTimerRef.current);
    emailTimerRef.current = window.setInterval(() => {
      setEmailCooldown((prev) => {
        if (prev <= 1) {
          if (emailTimerRef.current) {
            window.clearInterval(emailTimerRef.current);
            emailTimerRef.current = null;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleSendBindEmailCode = async () => {
    const email = formEmail.trim();
    if (!email || !email.includes('@')) {
      pushToast('请先输入正确的邮箱地址', 'error');
      return;
    }
    setSendingEmailCode(true);
    setEmailDevHint('');
    try {
      const res = await sendBindEmailCode(email);
      startEmailCooldown(res.cooldownSeconds || 60);
      if (res.devCodeHint) {
        setEmailDevHint(`本地开发模式未配置 SMTP，测试验证码：${res.devCodeHint}`);
      } else {
        pushToast('验证码已发送至新邮箱，10 分钟内有效', 'success');
      }
    } catch (err: any) {
      pushToast(err.message || '发送验证码失败', 'error');
    } finally {
      setSendingEmailCode(false);
    }
  };

  const handleUpdateEmail = async () => {
    const email = formEmail.trim();
    if (!email || !email.includes('@')) {
      pushToast('请输入正确的邮箱地址', 'error');
      return;
    }
    if (authConfig.requireEmailCode && !emailVerifyCode.trim()) {
      pushToast('请输入 6 位邮箱验证码', 'error');
      return;
    }
    if (!emailCurrentPwd) {
      pushToast('请输入当前登录密码以验证身份', 'error');
      return;
    }
    setSavingEmail(true);
    try {
      await updateMyEmail({
        email,
        emailCode: emailVerifyCode.trim() || undefined,
        currentPassword: emailCurrentPwd
      });
      setFormEmail('');
      setEmailVerifyCode('');
      setEmailCurrentPwd('');
      setEmailDevHint('');
      setShowEmailPwd(false);
    } catch (err: any) {
      pushToast(err.message || '更新邮箱失败', 'error');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleSaveLlmConfig = async (clearKey = false) => {
    setSavingLlm(true);
    try {
      const saved = await saveMyLlmConfig(
        clearKey
          ? { clearApiKey: true }
          : {
              enabled: llmEnabled,
              baseUrl: llmBaseUrl.trim(),
              model: llmModel.trim(),
              apiKey: llmApiKey.trim() || undefined
            }
      );
      if (saved) {
        setLlmEnabled(saved.enabled);
        setLlmBaseUrl(saved.baseUrl);
        setLlmModel(saved.model);
        setLlmKeyMask(saved.apiKeyMask);
        setLlmHasKey(saved.hasApiKey);
        setLlmApiKey('');
        setShowLlmKey(false);
      }
    } catch (err: any) {
      pushToast(err.message || '保存自定义 AI 配置失败', 'error');
    } finally {
      setSavingLlm(false);
    }
  };

  const handleChangePassword = async () => {
    if (!oldPassword || !newPassword) {
      pushToast('请填写原密码与新密码', 'error');
      return;
    }
    if (newPassword.length < 8) {
      pushToast('新密码长度至少 8 位，且需包含字母与数字', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      pushToast('两次输入的新密码不一致', 'error');
      return;
    }
    setSavingPassword(true);
    try {
      await changeMyPassword(oldPassword, newPassword);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowOldPwd(false);
      setShowNewPwd(false);
      setShowConfirmPwd(false);
    } catch (err: any) {
      pushToast(err.message || '修改密码失败', 'error');
    } finally {
      setSavingPassword(false);
    }
  };

  const copyUsername = async () => {
    if (!profile) return;
    try {
      await navigator.clipboard.writeText(profile.username);
      pushToast(`已复制账号 @${profile.username}`);
    } catch {
      pushToast('复制失败', 'error');
    }
  };

  const handleSendFriendReq = async () => {
    if (!profile) return;
    setRelationBusy(true);
    try {
      await sendFriendRequest(profile.id, friendRemark.trim());
      setFriendRemark('');
    } catch (err: any) {
      pushToast(err.message || '发送好友申请失败', 'error');
    } finally {
      setRelationBusy(false);
    }
  };

  const handleAcceptFriendReq = async () => {
    if (!profile?.pendingRequestId) return;
    setRelationBusy(true);
    try {
      await acceptFriendRequest(profile.pendingRequestId);
      onClose();
    } catch (err: any) {
      pushToast(err.message || '同意好友申请失败', 'error');
    } finally {
      setRelationBusy(false);
    }
  };

  const handleDeleteFriend = async () => {
    if (!profile) return;
    const ok = await requestConfirm({
      title: `解除与「${profile.nickname}」的好友关系？`,
      message: '解除后将不再互为好友。',
      confirmLabel: '解除好友',
      destructive: true
    });
    if (!ok) return;
    setRelationBusy(true);
    try {
      await deleteFriend(profile.id);
    } catch (err: any) {
      pushToast(err.message || '删除好友失败', 'error');
    } finally {
      setRelationBusy(false);
    }
  };

  const handleBlockUser = async () => {
    if (!profile) return;
    const ok = await requestConfirm({
      title: `拉黑「${profile.nickname}」？`,
      message: '拉黑后将拒收对方私聊与好友申请。',
      confirmLabel: '确认拉黑',
      destructive: true
    });
    if (!ok) return;
    setRelationBusy(true);
    try {
      await blockUser(profile.id);
    } catch (err: any) {
      pushToast(err.message || '拉黑失败', 'error');
    } finally {
      setRelationBusy(false);
    }
  };

  const handleUnblockUser = async () => {
    if (!profile) return;
    setRelationBusy(true);
    try {
      await unblockUser(profile.id);
    } catch (err: any) {
      pushToast(err.message || '解除拉黑失败', 'error');
    } finally {
      setRelationBusy(false);
    }
  };

  const startDirectChat = async () => {
    if (!profile) return;
    try {
      await startDirect(profile.id);
      setNavTab('chats');
      onClose();
    } catch (err: any) {
      pushToast(err.message || '打开私聊失败', 'error');
    }
  };

  const displayName = profile ? (isSelf ? formNickname || profile.nickname : profile.nickname) : '';
  const displayStatusText = profile ? (isSelf ? formStatusText : profile.statusText) : '';
  const displayStatusEmoji = profile ? (isSelf ? formStatusEmoji : profile.statusEmoji) : '';

  return (
    <GlassDialog
      open={Boolean(profile)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={isSelf ? '个人资料与偏好' : '用户资料名片'}
      description={profile ? `@${profile.username}` : ''}
    >
      {profile ? (
        <div className="dialog-stack">
          {/* 顶部流光磨砂头图 */}
          <MaterialView thickness="ultraThin" radius={20} className="profile-banner">
            <div className="avatar-editor" onClick={triggerAvatarPick}>
              <UserAvatar
                name={displayName}
                seed={profile.username}
                src={isSelf ? formAvatar : profile.avatar}
                size="xl"
                online={isSelf ? wsState === 'connected' : Boolean(profile.online)}
                isAi={profile.userType === 2}
                clickable
              />
              {isSelf ? (
                <div className="avatar-mask">
                  <Camera size={18} />
                  <span>{uploadingAvatar ? '上传中' : '换头像'}</span>
                </div>
              ) : null}
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => void handleAvatarSelected(e)}
              />
            </div>

            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Text variant="title3" emphasized style={{ margin: 0 }}>
                  {displayName}
                </Text>
                {displayStatusText ? (
                  <GlassBadge tone="accent">
                    {displayStatusEmoji} {displayStatusText}
                  </GlassBadge>
                ) : null}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <GlassButton
                  variant="glass"
                  refraction={16}
                  className="floating-crystal-pill"
                  controlSize="small"
                  icon={<Copy size={12} />}
                  onClick={() => void copyUsername()}
                >
                  复制账号
                </GlassButton>
                {isSelf && formAvatar ? (
                  <GlassButton
                    variant="glass"
                    refraction={16}
                    className="floating-crystal-pill"
                    controlSize="small"
                    icon={<RotateCcw size={12} />}
                    onClick={() => setFormAvatar('')}
                  >
                    恢复默认头像
                  </GlassButton>
                ) : null}
              </div>
            </div>
          </MaterialView>

          {isSelf ? (
            <>
              {/* 我的状态快选 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text variant="footnote" emphasized tone="secondary" style={{ margin: 0 }}>
                    我的状态（好友和群成员可见）
                  </Text>
                  {formStatusText || formStatusEmoji ? (
                    <GlassButton
                      variant="plain"
                      controlSize="small"
                      onClick={() => {
                        setFormStatusEmoji('');
                        setFormStatusText('');
                      }}
                    >
                      清除状态
                    </GlassButton>
                  ) : null}
                </div>

                <div className="status-grid">
                  {STATUS_PRESETS.map((item) => (
                    <GlassButton
                      key={item.text}
                      variant={formStatusText === item.text ? 'tinted' : 'glass'}
                      refraction={16}
                      className="floating-crystal-pill"
                      controlSize="small"
                      onClick={() => {
                        setFormStatusEmoji(item.emoji);
                        setFormStatusText(item.text);
                      }}
                    >
                      {item.emoji} {item.text}
                    </GlassButton>
                  ))}
                </div>

                <div className="auth-row">
                  <div style={{ width: 64 }}>
                    <TextField
                      label="状态图标"
                      labelHidden
                      maxLength={4}
                      placeholder="✨"
                      value={formStatusEmoji}
                      onChange={(e) => setFormStatusEmoji(e.target.value)}
                    />
                  </div>
                  <div className="flex-1">
                    <TextField
                      label="状态文字"
                      labelHidden
                      maxLength={24}
                      placeholder="自定义今日状态，如：专注编码中..."
                      value={formStatusText}
                      onChange={(e) => setFormStatusText(e.target.value)}
                    />
                  </div>
                </div>

                <List variant="insetGrouped" className="glass-options-list">
                  <ListSection>
                    <ListRow
                      label="在线状态与隐身权限"
                      value={presenceSummaryText}
                      leading={presenceSettings.mode !== 'ALL' ? <EyeOff size={15} /> : <Eye size={15} />}
                      disclosure
                      onSelect={() => {
                        onClose();
                        setShowPresenceModal(true);
                      }}
                    />
                  </ListSection>
                </List>
              </div>

              {/* 基本资料 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <TextField
                  label="昵称"
                  maxLength={32}
                  placeholder="展示在聊天中的昵称"
                  value={formNickname}
                  onChange={(e) => setFormNickname(e.target.value)}
                />
                <TextField
                  label="个性签名"
                  maxLength={100}
                  placeholder="写一句展示在个人名片上的签名..."
                  value={formSignature}
                  onChange={(e) => setFormSignature(e.target.value)}
                />
                <TextField
                  multiline
                  rows={2}
                  label="个人简介 / 岗位与技术栈"
                  maxLength={220}
                  placeholder="例如：Java 后端开发 | Netty / Redis / 分布式 IM 与 AI Agent"
                  value={formBio}
                  onChange={(e) => setFormBio(e.target.value)}
                />
              </div>

              {/* 体验偏好开关 */}
              <List variant="insetGrouped" className="glass-options-list">
                <ListSection header="体验偏好">
                  <ListRow
                    label="新消息清脆提示音"
                    leading={soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
                    accessory={
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <GlassButton variant="plain" controlSize="small" onClick={playMessageChime}>
                          试听
                        </GlassButton>
                        <GlassSwitch
                          aria-label="新消息提示音"
                          checked={soundEnabled}
                          onCheckedChange={() => toggleSound()}
                        />
                      </span>
                    }
                  />
                  <ListRow
                    label="浏览器桌面通知"
                    leading={desktopNotifyEnabled ? <Bell size={15} /> : <BellOff size={15} />}
                    accessory={
                      <GlassSwitch
                        aria-label="浏览器桌面通知"
                        checked={desktopNotifyEnabled}
                        onCheckedChange={() => void toggleDesktopNotify()}
                      />
                    }
                  />
                  <ListRow
                    label="深色暗夜液态玻璃"
                    leading={theme === 'dark' ? <Moon size={15} /> : <Sun size={15} />}
                    accessory={
                      <GlassSwitch
                        aria-label="深色外观"
                        checked={theme === 'dark'}
                        onCheckedChange={() => toggleTheme()}
                      />
                    }
                  />
                  {authConfig.showDemoMode ? (
                    <ListRow
                      label="面试演练模式"
                      secondaryLabel="双网关 / 断网 / 幂等 / AI 观测"
                      leading={<FlaskConical size={15} />}
                      accessory={
                        <GlassSwitch
                          aria-label="面试演练模式"
                          checked={demoMode}
                          onCheckedChange={() => toggleDemoMode()}
                        />
                      }
                    />
                  ) : null}
                </ListSection>
              </List>

              {/* 折叠区：绑定/更换邮箱 */}
              <DisclosureGroup
                label={
                  <span className="disclosure-title-wrap">
                    <span className="disclosure-ic-tile">
                      <Mail size={15} />
                    </span>
                    <span className="disclosure-text-col">
                      <span className="disclosure-main-title">
                        {profile.email ? '更换绑定邮箱' : '添加绑定邮箱'}
                      </span>
                      <span className="disclosure-sub-title">{profile.email || '未绑定'}</span>
                    </span>
                  </span>
                }
              >
                <div className="dialog-stack" style={{ paddingTop: 8 }}>
                  <TextField
                    label="邮箱地址"
                    labelHidden
                    type="email"
                    autoComplete="email"
                    placeholder={profile.email ? '输入要更换的新邮箱地址' : '输入要绑定的邮箱地址'}
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                  />
                  {authConfig.requireEmailCode ? (
                    <div className="auth-row">
                      <div className="flex-1">
                        <TextField
                          label="6 位邮箱验证码"
                          labelHidden
                          maxLength={6}
                          autoComplete="one-time-code"
                          placeholder="输入 6 位邮箱验证码"
                          value={emailVerifyCode}
                          onChange={(e) => setEmailVerifyCode(e.target.value)}
                        />
                      </div>
                      <GlassButton
                        variant="gray"
                        disabled={sendingEmailCode || emailCooldown > 0}
                        loading={sendingEmailCode}
                        onClick={() => void handleSendBindEmailCode()}
                      >
                        {emailCooldown > 0 ? `${emailCooldown}s` : '获取验证码'}
                      </GlassButton>
                    </div>
                  ) : null}
                  {emailDevHint ? <Banner title="开发验证码" message={emailDevHint} tone="info" /> : null}
                  <TextField
                    label="当前登录密码"
                    labelHidden
                    type={showEmailPwd ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="输入当前登录密码验证身份"
                    value={emailCurrentPwd}
                    onChange={(e) => setEmailCurrentPwd(e.target.value)}
                    trailing={
                      <GlassIconButton
                        aria-label={showEmailPwd ? '隐藏密码' : '显示密码'}
                        variant="plain"
                        controlSize="small"
                        onClick={() => setShowEmailPwd((v) => !v)}
                      >
                        {showEmailPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                      </GlassIconButton>
                    }
                  />
                  <GlassButton
                    variant="tinted"
                    controlSize="small"
                    loading={savingEmail}
                    onClick={() => void handleUpdateEmail()}
                  >
                    {profile.email ? '确认更换邮箱' : '确认绑定邮箱'}
                  </GlassButton>
                </div>
              </DisclosureGroup>

              {/* 折叠区：自定义 AI 大模型 BYOK */}
              <DisclosureGroup
                label={
                  <span className="disclosure-title-wrap">
                    <span className="disclosure-ic-tile">
                      <Sparkles size={15} />
                    </span>
                    <span className="disclosure-text-col">
                      <span className="disclosure-main-title">自定义 AI 大模型（BYOK）</span>
                      <span className="disclosure-sub-title">
                        {llmEnabled ? llmModel || '已启用' : '公共额度'}
                      </span>
                    </span>
                  </span>
                }
              >
                <div className="dialog-stack" style={{ paddingTop: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text variant="caption1" tone="secondary" style={{ margin: 0 }}>
                      启用自带 API Key（不受全站公共配额限制）
                    </Text>
                    <GlassSwitch
                      aria-label="启用自带 API Key"
                      checked={llmEnabled}
                      onCheckedChange={setLlmEnabled}
                    />
                  </div>
                  <TextField
                    label="Base URL"
                    labelHidden
                    placeholder="OpenAI 兼容 Base URL，如 https://api.deepseek.com/v1"
                    value={llmBaseUrl}
                    onChange={(e) => setLlmBaseUrl(e.target.value)}
                  />
                  <TextField
                    label="模型名称"
                    labelHidden
                    placeholder="模型名称，如 deepseek-chat / gpt-4o-mini"
                    value={llmModel}
                    onChange={(e) => setLlmModel(e.target.value)}
                  />
                  <TextField
                    label="API Key"
                    labelHidden
                    type={showLlmKey ? 'text' : 'password'}
                    autoComplete="off"
                    placeholder={
                      llmHasKey
                        ? `已加密保存（${llmKeyMask}），留空则沿用原 Key`
                        : '输入你的 API Key（AES-256-GCM 加密存储）'
                    }
                    value={llmApiKey}
                    onChange={(e) => setLlmApiKey(e.target.value)}
                    trailing={
                      <GlassIconButton
                        aria-label={showLlmKey ? '隐藏 Key' : '显示 Key'}
                        variant="plain"
                        controlSize="small"
                        onClick={() => setShowLlmKey((v) => !v)}
                      >
                        {showLlmKey ? <EyeOff size={15} /> : <Eye size={15} />}
                      </GlassIconButton>
                    }
                  />
                  <div className="dialog-actions">
                    {llmHasKey ? (
                      <GlassButton
                        variant="destructive"
                        controlSize="small"
                        disabled={savingLlm}
                        onClick={() => void handleSaveLlmConfig(true)}
                      >
                        清除 Key
                      </GlassButton>
                    ) : null}
                    <GlassButton
                      variant="glassProminent"
                      controlSize="small"
                      loading={savingLlm}
                      onClick={() => void handleSaveLlmConfig(false)}
                    >
                      保存 AI 配置
                    </GlassButton>
                  </div>
                </div>
              </DisclosureGroup>

              {/* 折叠区：修改登录密码 */}
              <DisclosureGroup
                label={
                  <span className="disclosure-title-wrap">
                    <span className="disclosure-ic-tile">
                      <KeyRound size={15} />
                    </span>
                    <span className="disclosure-text-col">
                      <span className="disclosure-main-title">修改登录密码</span>
                      <span className="disclosure-sub-title">修改后其他设备旧会话自动失效</span>
                    </span>
                  </span>
                }
              >
                <div className="dialog-stack" style={{ paddingTop: 8 }}>
                  <TextField
                    label="原密码"
                    labelHidden
                    type={showOldPwd ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="输入当前原密码"
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    trailing={
                      <GlassIconButton
                        aria-label={showOldPwd ? '隐藏密码' : '显示密码'}
                        variant="plain"
                        controlSize="small"
                        onClick={() => setShowOldPwd((v) => !v)}
                      >
                        {showOldPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                      </GlassIconButton>
                    }
                  />
                  <TextField
                    label="新密码"
                    labelHidden
                    type={showNewPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="输入新密码（至少 8 位，含字母与数字）"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    trailing={
                      <GlassIconButton
                        aria-label={showNewPwd ? '隐藏密码' : '显示密码'}
                        variant="plain"
                        controlSize="small"
                        onClick={() => setShowNewPwd((v) => !v)}
                      >
                        {showNewPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                      </GlassIconButton>
                    }
                  />
                  <TextField
                    label="确认新密码"
                    labelHidden
                    type={showConfirmPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="再次确认新密码"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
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
                  <GlassButton
                    variant="tinted"
                    controlSize="small"
                    loading={savingPassword}
                    onClick={() => void handleChangePassword()}
                  >
                    确认修改密码
                  </GlassButton>
                </div>
              </DisclosureGroup>

              <div className="dialog-actions">
                <GlassButton variant="glass" refraction={16} className="floating-crystal-pill" onClick={onClose}>
                  取消
                </GlassButton>
                <GlassButton
                  variant="glassProminent"
                  refraction={18}
                  chroma
                  icon={<Check size={15} />}
                  disabled={uploadingAvatar}
                  loading={savingProfile}
                  onClick={() => void handleSaveProfile()}
                >
                  保存个人资料
                </GlassButton>
              </div>
            </>
          ) : (
            <>
              <List variant="insetGrouped" className="glass-options-list">
                <ListSection>
                  <ListRow
                    label="在线状态"
                    value={profile.userType === 2 ? 'AI 全天候在线' : profile.online ? '当前在线' : '离线'}
                  />
                  <ListRow
                    label="个性签名"
                    secondaryLabel={profile.signature || '这个人很低调，还没写个性签名'}
                  />
                  <ListRow label="个人简介" secondaryLabel={profile.bio || '暂无简介'} />
                </ListSection>
              </List>

              {profile.userType !== 2 ? (
                !profile.relationStatus || profile.relationStatus === 'NONE' ? (
                  <div className="dialog-stack">
                    <TextField
                      label="好友申请附言"
                      labelHidden
                      maxLength={80}
                      placeholder="附言（可选）：你好，我是..."
                      value={friendRemark}
                      onChange={(e) => setFriendRemark(e.target.value)}
                    />
                    <div className="dialog-actions spread">
                      <GlassButton
                        variant="destructive"
                        controlSize="small"
                        icon={<Ban size={13} />}
                        disabled={relationBusy}
                        onClick={() => void handleBlockUser()}
                      >
                        拉黑
                      </GlassButton>
                      <GlassButton
                        variant="glassProminent"
                        icon={<UserPlus size={15} />}
                        loading={relationBusy}
                        onClick={() => void handleSendFriendReq()}
                      >
                        添加好友
                      </GlassButton>
                    </div>
                  </div>
                ) : profile.relationStatus === 'FRIEND' ? (
                  <div className="dialog-actions spread">
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <GlassButton
                        variant="destructive"
                        controlSize="small"
                        icon={<UserMinus size={13} />}
                        disabled={relationBusy}
                        onClick={() => void handleDeleteFriend()}
                      >
                        删好友
                      </GlassButton>
                      <GlassButton
                        variant="destructive"
                        controlSize="small"
                        icon={<Ban size={13} />}
                        disabled={relationBusy}
                        onClick={() => void handleBlockUser()}
                      >
                        拉黑
                      </GlassButton>
                    </div>
                    <GlassButton
                      variant="glassProminent"
                      icon={<MessageCircle size={15} />}
                      onClick={() => void startDirectChat()}
                    >
                      发消息
                    </GlassButton>
                  </div>
                ) : profile.relationStatus === 'PENDING_IN' ? (
                  <div className="dialog-actions spread">
                    <GlassButton
                      variant="destructive"
                      controlSize="small"
                      icon={<Ban size={13} />}
                      disabled={relationBusy}
                      onClick={() => void handleBlockUser()}
                    >
                      拉黑
                    </GlassButton>
                    <GlassButton
                      variant="glassProminent"
                      icon={<Check size={15} />}
                      loading={relationBusy}
                      onClick={() => void handleAcceptFriendReq()}
                    >
                      同意好友申请
                    </GlassButton>
                  </div>
                ) : profile.relationStatus === 'PENDING_OUT' ? (
                  <div className="dialog-actions">
                    <GlassButton variant="gray" disabled>
                      已发送好友申请，等待对方通过
                    </GlassButton>
                  </div>
                ) : profile.relationStatus === 'BLOCKED' ? (
                  <div className="dialog-actions">
                    <GlassButton
                      variant="glassProminent"
                      icon={<UserCheck size={15} />}
                      loading={relationBusy}
                      onClick={() => void handleUnblockUser()}
                    >
                      解除拉黑
                    </GlassButton>
                  </div>
                ) : profile.relationStatus === 'BLOCKED_BY' ? (
                  <Banner title="已受限" message="对方已开启拒收，暂无法添加好友或私聊" tone="warning" />
                ) : null
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </GlassDialog>
  );
}
