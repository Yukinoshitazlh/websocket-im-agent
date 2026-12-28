export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  description?: string;
  duration?: number;
  action?: ToastAction;
}

export interface NormalizedToast {
  title: string;
  description?: string;
  tone: ToastTone;
}

export interface ParsedReleaseNoteItem {
  title: string;
  detail?: string;
}

function stripTechnicalNoise(text: string): string {
  return text
    .replace(/`[^`]+`/g, '')
    .replace(/\b(?:GET|POST|PUT|DELETE|PATCH)\s+\/\S+/gi, '')
    .replace(/\s*\((?:请确认网络连接或发布仓库配置|请在服务端\s*\.env\s*[^)]*|跨网环境需配置[^)]*)\)/g, '')
    .replace(/\s*（(?:请确认网络连接或发布仓库配置|请在服务端\s*\.env\s*[^）]*|跨网环境需配置[^）]*)）/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function looksTechnicalEnglish(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const asciiCount = (t.match(/[A-Za-z]/g) || []).length;
  const cjkCount = (t.match(/[\u4e00-\u9fff]/g) || []).length;
  return asciiCount >= 12 && asciiCount > cjkCount * 2;
}

/**
 * 全局成品软件文案净化器：
 * 将底层英文异常、网络栈、WebRTC/Tauri 技术术语自动映射为简洁优雅的中文主标题 + 简短说明。
 */
export function humanizeToast(
  rawText: string,
  tone: ToastTone = 'info',
  explicitDescription?: string
): NormalizedToast {
  const text = String(rawText || '').trim();
  const explicitDesc = explicitDescription?.trim() || undefined;
  const lower = text.toLowerCase();

  // 1. 桌面端热更新相关底层报错
  if (
    lower.includes('valid release json') ||
    lower.includes('latest.json') ||
    lower.includes('updater') ||
    (text.includes('检查更新失败') && (looksTechnicalEnglish(text) || lower.includes('status') || lower.includes('network')))
  ) {
    return {
      title: '暂时无法获取更新信息',
      description: explicitDesc || '请检查当前网络或稍后再试',
      tone: 'error'
    };
  }
  if (text.includes('下载更新') && tone === 'error') {
    return {
      title: '更新下载中断',
      description: explicitDesc || '网络波动导致下载未完成，请重试',
      tone: 'error'
    };
  }

  // 2. 音视频通话超时 / 权限 / 设备异常
  if (text.includes('媒体通道连接超时') || text.includes('媒体连接超时')) {
    return {
      title: '通话未能接通',
      description: explicitDesc || '当前网络环境受限，请检查网络后重拨',
      tone: 'warning'
    };
  }
  if (lower.includes('notallowederror') || lower.includes('permissiondenied')) {
    return {
      title: '未开启麦克风或摄像头权限',
      description: explicitDesc || '请在系统隐私设置中允许脉信访问设备',
      tone: 'warning'
    };
  }
  if (lower.includes('notfounderror') || lower.includes('devicesnotfound')) {
    return {
      title: '未检测到可用音视频设备',
      description: explicitDesc || '请确认麦克风或摄像头已连接',
      tone: 'warning'
    };
  }

  // 3. 通用网络与 HTTP 错误
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('econnrefused') ||
    lower.includes('err_connection') ||
    lower.includes('connection was reset') ||
    lower.includes('unexpected eof')
  ) {
    return {
      title: '网络连接异常',
      description: explicitDesc || '请检查当前网络状态后重试',
      tone: 'error'
    };
  }
  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('aborterror')) {
    return {
      title: '请求响应超时',
      description: explicitDesc || '网络较慢，请稍后再试',
      tone: 'warning'
    };
  }
  if (/\b(500|502|503|504)\b/.test(lower) || lower.includes('internal server error')) {
    return {
      title: '服务暂时繁忙',
      description: explicitDesc || '请稍后再试',
      tone: 'error'
    };
  }

  // 如果调用方已经显式传了 description，直接清理后返回
  if (explicitDesc) {
    return {
      title: stripTechnicalNoise(text) || text,
      description: stripTechnicalNoise(explicitDesc) || explicitDesc,
      tone
    };
  }

  // 4. 智能拆分 "主标题：补充说明"（让所有同类提醒呈现统一的双层成品层次）
  const cleaned = stripTechnicalNoise(text);
  const sepIdx = cleaned.search(/[：:]/);
  if (sepIdx > 1 && sepIdx <= 14) {
    const head = cleaned.slice(0, sepIdx).trim();
    const tail = cleaned.slice(sepIdx + 1).trim();
    if (tail) {
      if (tone !== 'success' && looksTechnicalEnglish(tail)) {
        return {
          title: head,
          description: '请检查网络或稍后再试',
          tone
        };
      }
      return {
        title: head,
        description: tail,
        tone
      };
    }
  }

  // 5. 兜底：如果整段文本都是英文报错，转换成友好中文（成功提示保留原始路径/文件名，不做错误替换）
  if (tone !== 'success' && looksTechnicalEnglish(cleaned)) {
    return {
      title: tone === 'error' ? '操作未能完成' : '系统提示',
      description: '请稍后重试',
      tone
    };
  }

  return {
    title: cleaned || text,
    tone
  };
}

/**
 * 将 GitHub Release Markdown 正文解析为面向用户的简洁更新亮点，
 * 自动剥离 ## 标题、** 粗体语法、反引号和内部技术名词，不再硬截断半句话。
 */
export function parseReleaseNotes(rawBody?: string): ParsedReleaseNoteItem[] {
  if (!rawBody || !rawBody.trim()) {
    return [
      { title: '体验与稳定性优化', detail: '修复已知问题并提升整体使用流畅度' }
    ];
  }

  const items: ParsedReleaseNoteItem[] = [];
  const lines = rawBody
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    // 跳过 Markdown 一二三级标题（如 ## 脉信 PulseIM v4.1.6 桌面客户端）
    if (/^#{1,6}\s/.test(line)) continue;

    // 剥离列表前缀（- / * / 1.）
    let body = line.replace(/^(?:[-*•]|\d+\.)\s+/, '').trim();
    if (!body) continue;

    // 提取开头的 **加粗标题**：正文
    const boldMatch = body.match(/^\*\*(.+?)\*\*\s*[：:，,-]?\s*(.*)$/);
    let title = '';
    let detail = '';

    if (boldMatch) {
      title = boldMatch[1].trim();
      detail = boldMatch[2].trim();
    } else {
      body = body.replace(/\*\*(.+?)\*\*/g, '$1');
      const idx = body.search(/[：:]/);
      if (idx > 1 && idx <= 18) {
        title = body.slice(0, idx).trim();
        detail = body.slice(idx + 1).trim();
      } else {
        title = body;
      }
    }

    const clean = (s: string) =>
      s
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '')
        .replace(/\b(?:GET|POST|PUT|DELETE)\s+\/\S+/gi, '')
        .replace(/（(?:兼容|支持)\s*Cloudflare[^）]*）/g, '')
        .replace(/（Tauri\s*2）/gi, '')
        .replace(/ENC1:/g, '密文')
        .replace(/WebView2\s*/gi, '系统')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[，,：:、\s]+|[，,、\s]+$/g, '')
        .trim();

    title = clean(title);
    detail = clean(detail);

    if (!title) continue;
    items.push(detail ? { title, detail } : { title });
  }

  if (items.length === 0) {
    return [
      { title: '体验与稳定性优化', detail: '包含多项交互细节改进与问题修复' }
    ];
  }

  return items.slice(0, 6);
}
