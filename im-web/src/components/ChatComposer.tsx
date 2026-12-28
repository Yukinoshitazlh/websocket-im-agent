import type {
  ChangeEvent,
  ClipboardEvent,
  KeyboardEvent,
  RefObject
} from 'react';
import {
  Check,
  ChevronDown,
  FileText,
  Folder,
  Image as ImageIcon,
  Phone,
  Smile,
  Sparkles,
  Video,
  X
} from 'lucide-react';
import {
  GlassMenu,
  GlassSurface,
  Kbd,
  Text,
  Tooltip,
  type GlassMenuItem
} from '@ttqtt/liquid-glass-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { UploadProgressState } from '../stores/chat';
import { extractImageThumbFromMessage } from '../stores/chatMessageDomain';
import type { ChatMessage, Conversation } from '../types/im';
import type { PendingFile } from '../utils/fileDrop';
import { formatFileSize } from '../utils/format';
import { resolveAssetUrl } from '../utils/runtime';
import { PearlGlassDock } from './PearlGlassDock';
import type { OutgoingCallRequest } from './RtcCallModal';
import { UserAvatar } from './UserAvatar';
import { VoiceRecorderButton } from './VoiceRecorderButton';

export interface MentionOption {
  id: string;
  label: string;
  insertText: string;
  sub: string;
  isAi?: boolean;
  isAll?: boolean;
  online?: boolean;
}

const PICKER_EMOJIS = [
  '😀', '😂', '🤣', '😅', '😊', '😍', '🥰', '😎',
  '🤔', '😮', '😭', '😡', '🥳', '🤯', '😴', '🫡',
  '👍', '👎', '👌', '👏', '🙏', '🤝', '💪', '🎉',
  '🔥', '✨', '❤️', '💯', '🚀', '📌', '✅', '❌',
  '⚡', '💡', '📅', '📝', '💻', '🐛', '☕', '🧋'
];

export interface ChatComposerProps {
  dockLayerRef: RefObject<HTMLElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  imageInputRef: RefObject<HTMLInputElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  activeConversation: Conversation;
  draft: string;
  isE2eeActive: boolean;
  demoMode: boolean;
  hasComposerExtras: boolean;
  replyTarget: ChatMessage | null;
  pendingFiles: PendingFile[];
  uploadProgress: UploadProgressState | null;
  mentionOpen: boolean;
  mentionOptions: MentionOption[];
  mentionActiveIdx: number;
  emojiOpen: boolean;
  aiMenuOpen: boolean;
  aiQuickMenuItems: GlassMenuItem[];
  canSendComposer: boolean;
  sendModeOpen: boolean;
  sendKeyMode: 'enter' | 'ctrlEnter';
  onFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onSelectMentionOption: (opt: MentionOption) => void;
  onQuickAction: (text: string, autoSend?: boolean, duplicate?: boolean) => void;
  onClearReplyTarget: () => void;
  onRemovePendingFile: (id: string) => void;
  onEmojiOpenChange: (open: boolean) => void;
  onInsertEmoji: (emo: string) => void;
  onSendAudioMessage: (
    blob: Blob,
    durationSec: number,
    transcript?: string,
    targetConvId?: string
  ) => Promise<void>;
  onAudioError: (msg: string) => void;
  onAiMenuOpenChange: (open: boolean) => void;
  onStartRtcCall: (req: OutgoingCallRequest) => void;
  onComposerChange: (e: ChangeEvent<HTMLTextAreaElement>) => void;
  onComposerKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSend: (duplicate?: boolean) => void;
  onSendModeOpenChange: (open: boolean) => void;
  onUpdateSendKeyMode: (mode: 'enter' | 'ctrlEnter') => void;
}

export function ChatComposer({
  dockLayerRef,
  fileInputRef,
  imageInputRef,
  textareaRef,
  activeConversation,
  draft,
  isE2eeActive,
  demoMode,
  hasComposerExtras,
  replyTarget,
  pendingFiles,
  uploadProgress,
  mentionOpen,
  mentionOptions,
  mentionActiveIdx,
  emojiOpen,
  aiMenuOpen,
  aiQuickMenuItems,
  canSendComposer,
  sendModeOpen,
  sendKeyMode,
  onFileChange,
  onSelectMentionOption,
  onQuickAction,
  onClearReplyTarget,
  onRemovePendingFile,
  onEmojiOpenChange,
  onInsertEmoji,
  onSendAudioMessage,
  onAudioError,
  onAiMenuOpenChange,
  onStartRtcCall,
  onComposerChange,
  onComposerKeyDown,
  onPaste,
  onSend,
  onSendModeOpenChange,
  onUpdateSendKeyMode
}: ChatComposerProps) {
  const replyThumb = extractImageThumbFromMessage(replyTarget);

  return (
    <footer ref={dockLayerRef} className="floating-dock-layer composer-area">
      <input ref={fileInputRef} type="file" multiple hidden onChange={onFileChange} />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={onFileChange}
      />

      {/* @某人 联想浮层 */}
      {mentionOpen && mentionOptions.length > 0 ? (
        <GlassSurface size="large" radius={20} refraction={22} className="mention-popover">
          <Text variant="caption2" tone="tertiary" style={{ margin: '2px 8px 6px' }}>
            选择要提醒的人（↑↓ 切换，Enter 确认）
          </Text>
          {mentionOptions.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              className={`mention-item${idx === mentionActiveIdx ? ' active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectMentionOption(opt);
              }}
            >
              <UserAvatar
                name={opt.label}
                isAi={Boolean(opt.isAi)}
                isGroup={Boolean(opt.isAll)}
                online={opt.online && !opt.isAi && !opt.isAll}
                size="sm"
              />
              <div className="user-meta">
                <strong>{opt.label}</strong>
                <small>{opt.sub}</small>
              </div>
            </button>
          ))}
        </GlassSurface>
      ) : null}

      {/* 面试演练模式快捷操作条 */}
      {demoMode ? (
        <div className="toolbar-demo" style={{ justifyContent: 'flex-end' }}>
          <PearlGlassDock
            refraction={24}
            lensRefraction={32}
            className="demo-dock-pill"
            aria-label="面试演练快捷操作"
          >
            <button
              type="button"
              data-dock-item
              className="pearl-dock-item pearl-dock-compact"
              onClick={() =>
                onQuickAction('@AI 用 Markdown 和 Java 代码详细讲解分布式 ID 与幂等设计', true)
              }
            >
              AI 长流式打断
            </button>
            <button
              type="button"
              data-dock-item
              className="pearl-dock-item pearl-dock-compact"
              onClick={() => onQuickAction('【幂等演练】同一 clientMsgId 双发去重测试', true, true)}
            >
              幂等重发测试
            </button>
          </PearlGlassDock>
        </div>
      ) : null}

      {/* 方案 C（冰川液态）大尺寸卡片式输入框 */}
      <div
        className="sc-composer-card"
        onClick={(e) => {
          const target = e.target as HTMLElement | null;
          if (!target?.closest('button, a, input, textarea, [role="menu"], [role="dialog"]')) {
            textareaRef.current?.focus();
          }
        }}
      >
        {/* 附加区：引用条 / 贴图托盘 / 大文件上传进度 */}
        {hasComposerExtras ? (
          <div className="sc-composer-extras">
            {replyTarget ? (
              <div className="morph-quote-strip">
                <div className="reply-preview">
                  <strong>回复 {replyTarget.senderNickname}：</strong>
                  {replyThumb ? (
                    <img
                      src={resolveAssetUrl(replyThumb)}
                      alt="引用图片"
                      className="reply-preview-thumb"
                    />
                  ) : (
                    <span>{replyTarget.msgType === 'IMAGE' ? '[图片]' : replyTarget.content}</span>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="iconSm"
                  className="size-6 shrink-0"
                  aria-label="取消引用"
                  onClick={onClearReplyTarget}
                >
                  <X size={13} />
                </Button>
              </div>
            ) : null}

            {pendingFiles.length > 0 ? (
              <div className="morph-staged-strip">
                {pendingFiles.map((item) => (
                  <div key={item.id} className="staged-card">
                    {item.isImage && item.previewUrl ? (
                      <img src={item.previewUrl} alt={item.file.name} className="staged-thumb" />
                    ) : (
                      <div className="staged-file-ic">
                        <FileText size={16} />
                      </div>
                    )}
                    <div className="staged-info">
                      <div className="staged-name">{item.file.name}</div>
                      <small className="tabular">{formatFileSize(item.file.size)}</small>
                    </div>
                    <span className="staged-rm">
                      <Button
                        variant="ghost"
                        size="iconSm"
                        className="size-5"
                        aria-label="移除附件"
                        onClick={() => onRemovePendingFile(item.id)}
                      >
                        <X size={12} />
                      </Button>
                    </span>
                  </div>
                ))}
                <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
                  <span>按</span>
                  <Kbd keys="Enter" />
                  <span>发送</span>
                </span>
              </div>
            ) : null}

            {uploadProgress ? (
              <div className="morph-upload-strip">
                <div className="upload-progress-meta">
                  <span>正在上传：{uploadProgress.fileName}</span>
                  <strong className="tabular">{uploadProgress.percent}%</strong>
                </div>
                <div className="upload-progress-track">
                  <div
                    className="upload-progress-fill"
                    style={{
                      width: `${Math.max(4, Math.min(100, uploadProgress.percent))}%`
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 顶部功能按钮栏：左 = 表情 / 文件 / 图片 / 语音 | AI 助手；右 = 语音通话 / 视频通话 */}
        <div className="sc-composer-toolbar">
          <div className="sc-toolbar-left">
            <Popover open={emojiOpen} onOpenChange={onEmojiOpenChange}>
              <Tooltip content="常用表情">
                <PopoverTrigger asChild>
                  <button type="button" className="sc-tool-btn" aria-label="选择表情">
                    <Smile size={18} />
                  </button>
                </PopoverTrigger>
              </Tooltip>
              <PopoverContent side="top" align="start" sideOffset={10} className="w-auto p-2.5">
                <div className="mb-1.5 text-[12px] font-semibold text-muted-foreground">常用表情</div>
                <div className="emoji-grid">
                  {PICKER_EMOJIS.map((emo) => (
                    <button
                      key={emo}
                      type="button"
                      className="emoji-cell"
                      onClick={() => onInsertEmoji(emo)}
                    >
                      {emo}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>

            <Tooltip content="发送文件（支持文档、音频、视频、压缩包，最大 100MB）">
              <button
                type="button"
                className="sc-tool-btn"
                aria-label="发送文件"
                onClick={() => fileInputRef.current?.click()}
              >
                <Folder size={17} />
              </button>
            </Tooltip>

            <Tooltip content="发送图片（支持多图选择、Ctrl+V 粘贴与拖拽）">
              <button
                type="button"
                className="sc-tool-btn"
                aria-label="发送图片"
                onClick={() => imageInputRef.current?.click()}
              >
                <ImageIcon size={17} />
              </button>
            </Tooltip>

            <VoiceRecorderButton
              variant="toolbar"
              disabled={!activeConversation}
              conversationId={activeConversation?.id}
              onSendAudio={(blob, durationSec, transcript, targetConvId) =>
                onSendAudioMessage(blob, durationSec, transcript, targetConvId ?? activeConversation?.id)
              }
              onError={onAudioError}
            />

            <span className="sc-toolbar-vsep" />

            <GlassMenu
              open={aiMenuOpen}
              onOpenChange={onAiMenuOpenChange}
              aria-label="AI 助手快捷功能"
              align="start"
              placement="above"
              refraction={22}
              items={aiQuickMenuItems}
              trigger={
                <button
                  type="button"
                  className="sc-tool-ai-chip"
                  aria-label="AI 助手"
                  aria-expanded={aiMenuOpen}
                >
                  <Sparkles size={14} />
                  <span>AI 助手</span>
                </button>
              }
            />
          </div>

          {activeConversation.type === 1 && activeConversation.peerUserId ? (
            <div className="sc-toolbar-right">
              <Tooltip content="发起 1v1 语音通话">
                <button
                  type="button"
                  className="sc-tool-btn"
                  aria-label="发起语音通话"
                  onClick={() =>
                    onStartRtcCall({
                      conversationId: activeConversation.id,
                      peerUserId: activeConversation.peerUserId!,
                      peerNickname: activeConversation.title,
                      peerAvatar: activeConversation.peerAvatar || undefined,
                      callType: 'AUDIO'
                    })
                  }
                >
                  <Phone size={17} />
                </button>
              </Tooltip>
              <Tooltip content="发起 1v1 视频通话 / 共享屏幕">
                <button
                  type="button"
                  className="sc-tool-btn"
                  aria-label="发起视频通话"
                  onClick={() =>
                    onStartRtcCall({
                      conversationId: activeConversation.id,
                      peerUserId: activeConversation.peerUserId!,
                      peerNickname: activeConversation.title,
                      peerAvatar: activeConversation.peerAvatar || undefined,
                      callType: 'VIDEO'
                    })
                  }
                >
                  <Video size={18} />
                </button>
              </Tooltip>
            </div>
          ) : null}
        </div>

        {/* 中部多行文本输入区 */}
        <div className="sc-composer-body">
          <textarea
            ref={textareaRef}
            rows={2}
            aria-label="消息输入框"
            className="sc-composer-textarea"
            placeholder={isE2eeActive ? '端到端私密加密已开启，输入消息...' : '输入消息...'}
            value={draft}
            onChange={onComposerChange}
            onKeyDown={onComposerKeyDown}
            onPaste={onPaste}
          />
        </div>

        {/* 底部右对齐双段发送胶囊（无左下角小字） */}
        <div className="sc-composer-footer">
          <div className={`sc-send-split${canSendComposer ? '' : ' is-disabled'}`}>
            <button
              type="button"
              className="sc-send-main"
              disabled={!canSendComposer}
              onClick={() => onSend(false)}
            >
              发送
            </button>
            <span className="sc-send-split-line" />
            <Popover open={sendModeOpen} onOpenChange={onSendModeOpenChange}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="sc-send-caret"
                  aria-label="切换发送快捷键"
                  title="发送快捷键设置"
                >
                  <ChevronDown size={13} />
                </button>
              </PopoverTrigger>
              <PopoverContent side="top" align="end" sideOffset={10} className="sc-send-mode-popover">
                <button
                  type="button"
                  className={`sc-send-mode-opt${sendKeyMode === 'enter' ? ' is-selected' : ''}`}
                  onClick={() => onUpdateSendKeyMode('enter')}
                >
                  <span>按 Enter 键发送</span>
                  {sendKeyMode === 'enter' ? <Check size={14} /> : null}
                </button>
                <button
                  type="button"
                  className={`sc-send-mode-opt${sendKeyMode === 'ctrlEnter' ? ' is-selected' : ''}`}
                  onClick={() => onUpdateSendKeyMode('ctrlEnter')}
                >
                  <span>按 Ctrl+Enter 键发送</span>
                  {sendKeyMode === 'ctrlEnter' ? <Check size={14} /> : null}
                </button>
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </div>
    </footer>
  );
}
