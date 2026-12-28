import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Ban,
  Camera,
  Check,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Mail,
  MessageCircle,
  Phone,
  RotateCcw,
  Sparkles,
  User,
  UserCheck,
  UserMinus,
  UserPlus,
  Video,
  X
} from 'lucide-react';
import { Banner, GlassSwitch } from '@ttqtt/liquid-glass-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { selectPresenceSummaryText, useChatStore } from '../stores/chat';
import type { UserProfile } from '../types/im';
import { UserAvatar } from './UserAvatar';

const STATUS_PRESETS = [
  { emoji: '💻', text: '专注编码中' },
  { emoji: '🟢', text: '在线办公' },
  { emoji: '📅', text: '正在开会' },
  { emoji: '☕', text: '午休茶歇中' },
  { emoji: '🎧', text: '专注勿扰' },
  { emoji: '🏠', text: '下班啦' }
];

type SelfProfileTab = 'profile' | 'ai' | 'email' | 'password';

interface ProfileModalProps {
  profile: UserProfile | null;
  onClose: () => void;
  onStartCall?: (user: UserProfile, callType: 'AUDIO' | 'VIDEO') => Promise<void>;
  /** 独立小窗等子窗口模式下点击「发消息」时通知宿主聚焦主窗并切换到目标会话 */
  onOpenDirectChat?: (convId: string) => void;
}

export function ProfileModal({ profile, onClose, onStartCall, onOpenDirectChat }: ProfileModalProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const wsState = useChatStore((s) => s.wsState);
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

  const [activeTab, setActiveTab] = useState<SelfProfileTab>('profile');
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
  const lastInitProfileIdRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (emailTimerRef.current) window.clearInterval(emailTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!profile) {
      lastInitProfileIdRef.current = null;
      return;
    }
    const targetId = String(profile.id);
    if (lastInitProfileIdRef.current === targetId) {
      return;
    }
    lastInitProfileIdRef.current = targetId;

    setActiveTab('profile');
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

    if (currentUser && targetId === String(currentUser.id)) {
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
      setShowEmailPwd(false);
      setEmailDevHint('');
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
      const nextConvId = useChatStore.getState().activeConvId;
      if (onOpenDirectChat && nextConvId) {
        onOpenDirectChat(nextConvId);
      }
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
      confirmLabel: '删除好友',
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
      const targetConvId = useChatStore.getState().activeConvId;
      if (onOpenDirectChat && targetConvId) {
        onOpenDirectChat(targetConvId);
      } else {
        setNavTab('chats');
      }
      onClose();
    } catch (err: any) {
      pushToast(err.message || '打开私聊失败', 'error');
    }
  };

  const handleCallUser = async (callType: 'AUDIO' | 'VIDEO') => {
    if (!profile || !onStartCall) return;
    setRelationBusy(true);
    try {
      onClose();
      await onStartCall(profile, callType);
    } catch (err: any) {
      pushToast(err.message || '发起通话失败', 'error');
    } finally {
      setRelationBusy(false);
    }
  };

  const displayName = profile ? (isSelf ? formNickname || profile.nickname : profile.nickname) : '';
  const tabTitles: Record<SelfProfileTab, string> = {
    profile: '个人资料与状态',
    ai: '个人 AI 模型',
    email: profile?.email ? '更换绑定邮箱' : '绑定邮箱',
    password: '修改密码'
  };

  return (
    <Dialog
      open={Boolean(profile)}
      onOpenChange={(next) => {
        if (!next) {
          if (useChatStore.getState().lightboxUrl) {
            setLightboxUrl(null);
            return;
          }
          onClose();
        }
      }}
    >
      <DialogContent
        hideClose
        onOpenAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => {
          if (useChatStore.getState().lightboxUrl) {
            e.preventDefault();
            setLightboxUrl(null);
          }
        }}
        className={isSelf ? 'sc-self-profile-dialog' : 'sc-other-profile-dialog'}
      >
        <DialogTitle className="sr-only">{isSelf ? '个人资料与状态' : '用户资料名片'}</DialogTitle>
        <DialogDescription className="sr-only">
          {profile ? `@${profile.username}` : '用户资料'}
        </DialogDescription>

        {!profile ? null : isSelf ? (
          <div className="sc-sp-layout">
            {/* 左侧导航栏（对齐定稿 design_c_sec6_profile_modal.png） */}
            <aside className="sc-sp-sidebar">
              <div
                className="sc-sp-avatar-wrap"
                title={uploadingAvatar ? '上传中...' : '点击更换头像'}
                onClick={triggerAvatarPick}
              >
                <UserAvatar
                  name={displayName}
                  seed={profile.username}
                  src={formAvatar}
                  size="xl"
                  online={null}
                  clickable
                />
                <span className="sc-sp-cam-badge" aria-hidden="true">
                  <Camera size={12} />
                </span>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => void handleAvatarSelected(e)}
                />
              </div>

              <div className="sc-sp-side-name">{displayName}</div>
              <button
                type="button"
                className="sc-sp-side-handle"
                title="点击复制账号"
                onClick={() => void copyUsername()}
              >
                @{profile.username}
              </button>

              {formAvatar ? (
                <button
                  type="button"
                  className="sc-copy-handle-btn"
                  style={{ marginTop: -10, marginBottom: 10, fontSize: 11 }}
                  onClick={() => setFormAvatar('')}
                >
                  <RotateCcw size={11} />
                  <span>恢复默认头像</span>
                </button>
              ) : null}

              <nav className="sc-sp-nav" aria-label="个人设置分栏">
                <button
                  type="button"
                  className={`sc-sp-nav-btn${activeTab === 'profile' ? ' is-active' : ''}`}
                  onClick={() => setActiveTab('profile')}
                >
                  <User size={15} />
                  <span>个人资料与状态</span>
                </button>
                <button
                  type="button"
                  className={`sc-sp-nav-btn${activeTab === 'ai' ? ' is-active' : ''}`}
                  onClick={() => setActiveTab('ai')}
                >
                  <Sparkles size={15} />
                  <span>个人 AI 模型</span>
                </button>
                <button
                  type="button"
                  className={`sc-sp-nav-btn${activeTab === 'email' ? ' is-active' : ''}`}
                  onClick={() => setActiveTab('email')}
                >
                  <Mail size={15} />
                  <span>绑定邮箱</span>
                </button>
                <button
                  type="button"
                  className={`sc-sp-nav-btn${activeTab === 'password' ? ' is-active' : ''}`}
                  onClick={() => setActiveTab('password')}
                >
                  <KeyRound size={15} />
                  <span>修改密码</span>
                </button>
              </nav>

              <button
                type="button"
                className="sc-sp-presence-chip"
                title="点击配置在线隐身权限"
                onClick={() => {
                  onClose();
                  setShowPresenceModal(true);
                }}
              >
                <span
                  className={`sc-sp-presence-dot${presenceSettings.mode !== 'ALL' ? ' is-stealth' : ''}`}
                />
                <span className="truncate">在线隐身：{presenceSummaryText}</span>
              </button>
            </aside>

            {/* 右侧内容区 */}
            <div className="sc-sp-main">
              <header className="sc-sp-head">
                <h3>{tabTitles[activeTab]}</h3>
                <button
                  type="button"
                  className="sc-modal-close-orb"
                  aria-label="关闭"
                  onClick={onClose}
                >
                  <X size={15} />
                </button>
              </header>

              {activeTab === 'profile' ? (
                <>
                  <div className="sc-sp-body">
                    <div>
                      <div className="sc-sp-field-label">
                        <span>当前状态（快捷切换）</span>
                        {formStatusText || formStatusEmoji ? (
                          <button
                            type="button"
                            className="sc-copy-handle-btn"
                            onClick={() => {
                              setFormStatusEmoji('');
                              setFormStatusText('');
                            }}
                          >
                            清除状态
                          </button>
                        ) : null}
                      </div>
                      <div className="sc-sp-presets">
                        {STATUS_PRESETS.map((item) => {
                          const selected = formStatusText === item.text;
                          return (
                            <button
                              key={item.text}
                              type="button"
                              className={`sc-sp-preset-pill${selected ? ' is-on' : ''}`}
                              onClick={() => {
                                setFormStatusEmoji(item.emoji);
                                setFormStatusText(item.text);
                              }}
                            >
                              <span>{item.emoji}</span>
                              <span>{item.text}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="sc-sp-grid-2">
                      <div>
                        <label className="sc-sp-field-label" htmlFor="sc-prof-nick">
                          昵称
                        </label>
                        <input
                          id="sc-prof-nick"
                          className="sc-sp-input"
                          maxLength={32}
                          placeholder="展示在聊天中的昵称"
                          value={formNickname}
                          onChange={(e) => setFormNickname(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="sc-sp-field-label" htmlFor="sc-prof-status">
                          自定义状态文案
                        </label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            aria-label="状态图标"
                            className="sc-sp-input"
                            style={{ width: 52, textAlign: 'center', padding: '9px 4px' }}
                            maxLength={4}
                            placeholder="✨"
                            value={formStatusEmoji}
                            onChange={(e) => setFormStatusEmoji(e.target.value)}
                          />
                          <input
                            id="sc-prof-status"
                            className="sc-sp-input"
                            maxLength={24}
                            placeholder="如：专注编码中"
                            value={formStatusText}
                            onChange={(e) => setFormStatusText(e.target.value)}
                          />
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-prof-sig">
                        个性签名
                      </label>
                      <input
                        id="sc-prof-sig"
                        className="sc-sp-input"
                        maxLength={100}
                        placeholder="写一句展示在个人名片上的签名..."
                        value={formSignature}
                        onChange={(e) => setFormSignature(e.target.value)}
                      />
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-prof-bio">
                        个人简介
                      </label>
                      <textarea
                        id="sc-prof-bio"
                        className="sc-sp-textarea"
                        rows={3}
                        maxLength={220}
                        placeholder="例如：全栈工程师 · 关注即时通信与 AI Agent 协同工作流"
                        value={formBio}
                        onChange={(e) => setFormBio(e.target.value)}
                      />
                    </div>

                    {authConfig.showDemoMode ? (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '10px 12px',
                          borderRadius: 12,
                          background: 'var(--sc-dcard-bg)',
                          border: '1px solid var(--sc-dcard-border)'
                        }}
                      >
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <FlaskConical size={15} />
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 600 }}>面试演练模式</div>
                            <div style={{ fontSize: 11.5, color: 'var(--color-text-muted)' }}>
                              双网关 / 断网 / 幂等 / AI 观测
                            </div>
                          </div>
                        </div>
                        <GlassSwitch
                          aria-label="面试演练模式"
                          checked={demoMode}
                          onCheckedChange={() => toggleDemoMode()}
                        />
                      </div>
                    ) : null}
                  </div>

                  <footer className="sc-sp-footer">
                    <button type="button" className="sc-sp-btn-ghost" onClick={onClose}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="sc-sp-btn-primary"
                      disabled={uploadingAvatar || savingProfile}
                      onClick={() => void handleSaveProfile()}
                    >
                      <Check size={14} />
                      <span>{savingProfile ? '保存中...' : '保存个人资料'}</span>
                    </button>
                  </footer>
                </>
              ) : activeTab === 'ai' ? (
                <>
                  <div className="sc-sp-body">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '10px 12px',
                        borderRadius: 12,
                        background: 'var(--sc-dcard-bg)',
                        border: '1px solid var(--sc-dcard-border)'
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>启用自带 API Key（BYOK）</div>
                        <div style={{ fontSize: 11.5, color: 'var(--color-text-muted)' }}>
                          开启后将优先使用你的个人模型配置，不受公共配额限制
                        </div>
                      </div>
                      <GlassSwitch
                        aria-label="启用自带 API Key"
                        checked={llmEnabled}
                        onCheckedChange={setLlmEnabled}
                      />
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-llm-url">
                        OpenAI 兼容 Base URL
                      </label>
                      <input
                        id="sc-llm-url"
                        className="sc-sp-input"
                        placeholder="如 https://api.deepseek.com/v1"
                        value={llmBaseUrl}
                        onChange={(e) => setLlmBaseUrl(e.target.value)}
                      />
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-llm-model">
                        模型名称
                      </label>
                      <input
                        id="sc-llm-model"
                        className="sc-sp-input"
                        placeholder="如 deepseek-chat / gpt-4o-mini"
                        value={llmModel}
                        onChange={(e) => setLlmModel(e.target.value)}
                      />
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-llm-key">
                        API Key（AES-256-GCM 加密存储）
                      </label>
                      <div className="sc-sp-pwd-wrap">
                        <input
                          id="sc-llm-key"
                          className="sc-sp-input"
                          type={showLlmKey ? 'text' : 'password'}
                          autoComplete="off"
                          placeholder={
                            llmHasKey
                              ? `已加密保存（${llmKeyMask}），留空则沿用原 Key`
                              : '输入你的 API Key'
                          }
                          value={llmApiKey}
                          onChange={(e) => setLlmApiKey(e.target.value)}
                        />
                        <button
                          type="button"
                          className="sc-sp-eye-btn"
                          aria-label={showLlmKey ? '隐藏 Key' : '显示 Key'}
                          onClick={() => setShowLlmKey((v) => !v)}
                        >
                          {showLlmKey ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <footer className="sc-sp-footer">
                    {llmHasKey ? (
                      <button
                        type="button"
                        className="sc-sp-btn-danger"
                        disabled={savingLlm}
                        onClick={() => void handleSaveLlmConfig(true)}
                      >
                        清除 Key
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="sc-sp-btn-primary"
                      disabled={savingLlm}
                      onClick={() => void handleSaveLlmConfig(false)}
                    >
                      <Check size={14} />
                      <span>{savingLlm ? '保存中...' : '保存 AI 配置'}</span>
                    </button>
                  </footer>
                </>
              ) : activeTab === 'email' ? (
                <>
                  <div className="sc-sp-body">
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 12,
                        background: 'var(--sc-dcard-bg)',
                        border: '1px solid var(--sc-dcard-border)',
                        fontSize: 12.5,
                        color: 'var(--color-text-secondary)'
                      }}
                    >
                      当前绑定邮箱：<strong>{profile.email || '未绑定'}</strong>
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-email-new">
                        新邮箱地址
                      </label>
                      <input
                        id="sc-email-new"
                        className="sc-sp-input"
                        type="email"
                        autoComplete="email"
                        placeholder={profile.email ? '输入要更换的新邮箱地址' : '输入要绑定的邮箱地址'}
                        value={formEmail}
                        onChange={(e) => setFormEmail(e.target.value)}
                      />
                    </div>

                    {authConfig.requireEmailCode ? (
                      <div>
                        <label className="sc-sp-field-label" htmlFor="sc-email-code">
                          邮箱验证码
                        </label>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <input
                            id="sc-email-code"
                            className="sc-sp-input"
                            maxLength={6}
                            autoComplete="one-time-code"
                            placeholder="输入 6 位邮箱验证码"
                            value={emailVerifyCode}
                            onChange={(e) => setEmailVerifyCode(e.target.value)}
                          />
                          <button
                            type="button"
                            className="sc-sp-btn-ghost"
                            style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                            disabled={sendingEmailCode || emailCooldown > 0}
                            onClick={() => void handleSendBindEmailCode()}
                          >
                            {emailCooldown > 0 ? `${emailCooldown}s` : sendingEmailCode ? '发送中...' : '获取验证码'}
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {emailDevHint ? <Banner title="开发验证码" message={emailDevHint} tone="info" /> : null}

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-email-pwd">
                        当前登录密码
                      </label>
                      <div className="sc-sp-pwd-wrap">
                        <input
                          id="sc-email-pwd"
                          className="sc-sp-input"
                          type={showEmailPwd ? 'text' : 'password'}
                          autoComplete="current-password"
                          placeholder="输入当前登录密码验证身份"
                          value={emailCurrentPwd}
                          onChange={(e) => setEmailCurrentPwd(e.target.value)}
                        />
                        <button
                          type="button"
                          className="sc-sp-eye-btn"
                          aria-label={showEmailPwd ? '隐藏密码' : '显示密码'}
                          onClick={() => setShowEmailPwd((v) => !v)}
                        >
                          {showEmailPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <footer className="sc-sp-footer">
                    <button type="button" className="sc-sp-btn-ghost" onClick={onClose}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="sc-sp-btn-primary"
                      disabled={savingEmail}
                      onClick={() => void handleUpdateEmail()}
                    >
                      <Check size={14} />
                      <span>{savingEmail ? '提交中...' : profile.email ? '确认更换邮箱' : '确认绑定邮箱'}</span>
                    </button>
                  </footer>
                </>
              ) : (
                <>
                  <div className="sc-sp-body">
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 12,
                        background: 'var(--sc-dcard-bg)',
                        border: '1px solid var(--sc-dcard-border)',
                        fontSize: 12.5,
                        color: 'var(--color-text-secondary)'
                      }}
                    >
                      修改登录密码后，其他设备的历史会话将自动下线失效。
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-pwd-old">
                        当前原密码
                      </label>
                      <div className="sc-sp-pwd-wrap">
                        <input
                          id="sc-pwd-old"
                          className="sc-sp-input"
                          type={showOldPwd ? 'text' : 'password'}
                          autoComplete="current-password"
                          placeholder="输入当前原密码"
                          value={oldPassword}
                          onChange={(e) => setOldPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          className="sc-sp-eye-btn"
                          aria-label={showOldPwd ? '隐藏密码' : '显示密码'}
                          onClick={() => setShowOldPwd((v) => !v)}
                        >
                          {showOldPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-pwd-new">
                        新密码
                      </label>
                      <div className="sc-sp-pwd-wrap">
                        <input
                          id="sc-pwd-new"
                          className="sc-sp-input"
                          type={showNewPwd ? 'text' : 'password'}
                          autoComplete="new-password"
                          placeholder="输入新密码（至少 8 位，含字母与数字）"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          className="sc-sp-eye-btn"
                          aria-label={showNewPwd ? '隐藏密码' : '显示密码'}
                          onClick={() => setShowNewPwd((v) => !v)}
                        >
                          {showNewPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="sc-sp-field-label" htmlFor="sc-pwd-confirm">
                        确认新密码
                      </label>
                      <div className="sc-sp-pwd-wrap">
                        <input
                          id="sc-pwd-confirm"
                          className="sc-sp-input"
                          type={showConfirmPwd ? 'text' : 'password'}
                          autoComplete="new-password"
                          placeholder="再次确认新密码"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          className="sc-sp-eye-btn"
                          aria-label={showConfirmPwd ? '隐藏密码' : '显示密码'}
                          onClick={() => setShowConfirmPwd((v) => !v)}
                        >
                          {showConfirmPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <footer className="sc-sp-footer">
                    <button type="button" className="sc-sp-btn-ghost" onClick={onClose}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="sc-sp-btn-primary"
                      disabled={savingPassword}
                      onClick={() => void handleChangePassword()}
                    >
                      <Check size={14} />
                      <span>{savingPassword ? '修改中...' : '确认修改密码'}</span>
                    </button>
                  </footer>
                </>
              )}
            </div>
          </div>
        ) : (
          /* 他人资料名片：极简居中冰川液态玻璃名片（对齐定稿 design_c_v4_contacts.png） */
          <div className="sc-other-profile-inner">
            <div className="sc-ps-ambient" aria-hidden="true" />
            <button
              type="button"
              className="sc-modal-close-orb"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={15} />
            </button>

            <div className="sc-ps-hero">
              <div className="sc-ps-avatar-ring" onClick={triggerAvatarPick}>
                <UserAvatar
                  name={profile.nickname}
                  seed={profile.username}
                  src={profile.avatar}
                  online={Boolean(profile.online)}
                  isAi={profile.userType === 2}
                  size="xl"
                  clickable={Boolean(profile.avatar)}
                />
              </div>

              <div className="sc-ps-name-line">
                <h2>{profile.nickname}</h2>
                <span className={`presence-pill${profile.online || profile.userType === 2 ? ' online' : ''}`}>
                  <span className="dot" />
                  <span>{profile.userType === 2 ? 'AI 在线' : profile.online ? '在线' : '离线'}</span>
                </span>
              </div>

              <div className="sc-ps-handle-row">
                <button
                  type="button"
                  className="sc-copy-handle-btn"
                  title="点击复制账号"
                  onClick={() => void copyUsername()}
                >
                  <span>@{profile.username}</span>
                  <Copy size={11} />
                </button>
                {profile.statusText ? (
                  <>
                    <span style={{ opacity: 0.45 }}>·</span>
                    <span className="sc-ps-status-pill">
                      {profile.statusEmoji ? `${profile.statusEmoji} ` : ''}
                      {profile.statusText}
                    </span>
                  </>
                ) : null}
              </div>

              {profile.signature ? (
                <p className="sc-ps-signature">“{profile.signature}”</p>
              ) : null}
              {profile.bio && profile.bio !== profile.signature ? (
                <p className="sc-other-bio-sub">{profile.bio}</p>
              ) : null}
            </div>

            <div className="sc-ps-divider" />

            {profile.userType === 2 ? (
              <button
                type="button"
                className="sc-ps-cta-main"
                onClick={() => void startDirectChat()}
              >
                <MessageCircle size={17} />
                <span>发消息</span>
              </button>
            ) : profile.relationStatus === 'FRIEND' ? (
              <>
                <button
                  type="button"
                  className="sc-ps-cta-main"
                  disabled={relationBusy}
                  onClick={() => void startDirectChat()}
                >
                  <MessageCircle size={17} />
                  <span>发消息</span>
                </button>

                {onStartCall ? (
                  <div className="sc-ps-actions-sub">
                    <button
                      type="button"
                      className="sc-ps-cta-sub"
                      disabled={relationBusy}
                      onClick={() => void handleCallUser('AUDIO')}
                    >
                      <Phone size={15} />
                      <span>语音通话</span>
                    </button>
                    <button
                      type="button"
                      className="sc-ps-cta-sub"
                      disabled={relationBusy}
                      onClick={() => void handleCallUser('VIDEO')}
                    >
                      <Video size={15} />
                      <span>视频通话</span>
                    </button>
                  </div>
                ) : null}

                <div className="sc-ps-footer-danger">
                  <button
                    type="button"
                    className="sc-ps-link"
                    disabled={relationBusy}
                    onClick={() => void handleBlockUser()}
                  >
                    <Ban size={13} />
                    <span>拉黑用户</span>
                  </button>
                  <span className="sc-ps-foot-sep" />
                  <button
                    type="button"
                    className="sc-ps-link is-danger"
                    disabled={relationBusy}
                    onClick={() => void handleDeleteFriend()}
                  >
                    <UserMinus size={13} />
                    <span>删除好友</span>
                  </button>
                </div>
              </>
            ) : !profile.relationStatus || profile.relationStatus === 'NONE' ? (
              <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
                <input
                  className="sc-sp-input"
                  maxLength={80}
                  placeholder="好友申请附言（可选）：你好，我是..."
                  value={friendRemark}
                  onChange={(e) => setFriendRemark(e.target.value)}
                />
                <button
                  type="button"
                  className="sc-ps-cta-main"
                  style={{ marginBottom: 4 }}
                  disabled={relationBusy}
                  onClick={() => void handleSendFriendReq()}
                >
                  <UserPlus size={16} />
                  <span>{relationBusy ? '发送中...' : '添加好友'}</span>
                </button>
                <button
                  type="button"
                  className="sc-ps-link"
                  disabled={relationBusy}
                  onClick={() => void handleBlockUser()}
                >
                  <Ban size={13} />
                  <span>拉黑用户</span>
                </button>
              </div>
            ) : profile.relationStatus === 'PENDING_IN' ? (
              <>
                <button
                  type="button"
                  className="sc-ps-cta-main"
                  disabled={relationBusy}
                  onClick={() => void handleAcceptFriendReq()}
                >
                  <Check size={16} />
                  <span>{relationBusy ? '处理中...' : '同意好友申请'}</span>
                </button>
                <button
                  type="button"
                  className="sc-ps-link"
                  disabled={relationBusy}
                  onClick={() => void handleBlockUser()}
                >
                  <Ban size={13} />
                  <span>拉黑用户</span>
                </button>
              </>
            ) : profile.relationStatus === 'PENDING_OUT' ? (
              <div
                style={{
                  width: '100%',
                  textAlign: 'center',
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'var(--sc-dcard-bg)',
                  border: '1px solid var(--sc-dcard-border)',
                  fontSize: 13,
                  color: 'var(--color-text-muted)'
                }}
              >
                已发送好友申请，等待对方通过
              </div>
            ) : profile.relationStatus === 'BLOCKED' ? (
              <button
                type="button"
                className="sc-ps-cta-main"
                disabled={relationBusy}
                onClick={() => void handleUnblockUser()}
              >
                <UserCheck size={16} />
                <span>{relationBusy ? '处理中...' : '解除拉黑'}</span>
              </button>
            ) : profile.relationStatus === 'BLOCKED_BY' ? (
              <Banner title="已受限" message="对方已开启拒收，暂无法添加好友或私聊" tone="warning" />
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
