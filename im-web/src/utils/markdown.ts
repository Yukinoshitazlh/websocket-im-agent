import { Marked } from 'marked';
import hljs from 'highlight.js/lib/core';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import sql from 'highlight.js/lib/languages/sql';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import yaml from 'highlight.js/lib/languages/yaml';

hljs.registerLanguage('java', java);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('json', json);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('yml', yaml);

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

function escapeHtml(raw: string): string {
  return raw.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] || ch);
}

const MAX_MD_CACHE_ENTRIES = 256;
const MAX_MD_CACHE_BYTES = 512 * 1024;
const MAX_SINGLE_MD_LEN = 16_384;
const MAX_URL_CACHE_ENTRIES = 256;
const mdRenderCache = new Map<string, { html: string; bytes: number }>();
const sanitizeUrlCache = new Map<string, string | null>();
let mdCacheTotalBytes = 0;

export function clearMarkdownCache(): void {
  mdRenderCache.clear();
  sanitizeUrlCache.clear();
  mdCacheTotalBytes = 0;
}

function startsWithAsciiIgnoreCase(str: string, prefixLower: string): boolean {
  const n = prefixLower.length;
  if (str.length < n) return false;
  for (let i = 0; i < n; i++) {
    let c = str.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== prefixLower.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * 严格 URL 协议白名单校验（防御 javascript: / vbscript: / data:text/html 等 XSS 注入）
 * 零分配快路径 + 有界 256 项 LRU 缓存：单遍 charCode 扫描，仅对合法 http/https/mailto 协议构造 WHATWG URL，
 * 避免对危险协议/相对路径/高频重复链接频繁触发 `new URL()` 堆分配与异常栈开销。
 */
export function sanitizeUrl(rawHref?: string | null): string | null {
  if (!rawHref) return null;
  if (rawHref.length <= 2048) {
    const cached = sanitizeUrlCache.get(rawHref);
    if (cached !== undefined) {
      return cached;
    }
  }

  const len = rawHref.length;
  let hasStrippable = false;
  for (let i = 0; i < len; i++) {
    const c = rawHref.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || (c >= 0x0080 && /\s/.test(rawHref[i]))) {
      hasStrippable = true;
      break;
    }
  }
  const cleaned = hasStrippable ? rawHref.replace(/[\u0000-\u001F\u007F\s]+/g, '') : rawHref;
  let result: string | null = null;

  if (cleaned) {
    const c0 = cleaned.charCodeAt(0);
    // 站内相对路径（以单 '/' 开头，禁止协议相对链接 '//evil.com' 及 WHATWG 等价反斜杠绕过 '/\evil.com'）
    if (c0 === 47) {
      const c1 = cleaned.length > 1 ? cleaned.charCodeAt(1) : -1;
      result = c1 === 47 || c1 === 92 ? null : cleaned;
    } else if (
      startsWithAsciiIgnoreCase(cleaned, 'https:') ||
      startsWithAsciiIgnoreCase(cleaned, 'http:') ||
      startsWithAsciiIgnoreCase(cleaned, 'mailto:')
    ) {
      try {
        // 绝对 URL 不传入虚拟 base，彻底杜绝相对路径或 // 被解析为 https:
        const parsed = new URL(cleaned);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
          result = parsed.href;
        }
      } catch {
        result = null;
      }
    }
  }

  if (rawHref.length <= 2048) {
    if (sanitizeUrlCache.size >= MAX_URL_CACHE_ENTRIES) {
      const oldest = sanitizeUrlCache.keys().next().value;
      if (oldest !== undefined) sanitizeUrlCache.delete(oldest);
    }
    sanitizeUrlCache.set(rawHref, result);
  }
  return result;
}

function isSafeInlineMarkdownImage(url: string): boolean {
  if (url.startsWith('/uploads/')) return true;
  if (typeof window !== 'undefined') {
    try {
      const parsed = new URL(url, window.location.origin);
      return parsed.origin === window.location.origin && parsed.pathname.startsWith('/uploads/');
    } catch {
      return false;
    }
  }
  return false;
}

const marked = new Marked({
  breaks: true,
  gfm: true,
  renderer: {
    html({ text }) {
      // 防 XSS：转义原始 HTML 标签
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const safeHref = sanitizeUrl(href);
      const label = this.parser.parseInline(tokens);
      if (!safeHref) {
        return `<span>${label}</span>`;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
    image({ href, title, text }) {
      const safeHref = sanitizeUrl(href);
      if (!safeHref) {
        return escapeHtml(text || '');
      }
      // 防 AI 间接 Prompt 注入通过外部 ![](https://attacker/leak?...) 自动发请求外带隐私：
      // 仅允许本站 /uploads/ 图片内联加载，外部图片降级为可点击链接
      if (!isSafeInlineMarkdownImage(safeHref)) {
        const label = escapeHtml(text || safeHref);
        return `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">[外部图片: ${label}]</a>`;
      }
      const altAttr = escapeHtml(text || '');
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(safeHref)}" alt="${altAttr}"${titleAttr} loading="lazy" />`;
    },
    code({ text, lang }) {
      const safeLang = (lang || '').trim().toLowerCase();
      let highlighted: string;
      if (safeLang && hljs.getLanguage(safeLang)) {
        highlighted = hljs.highlight(text, { language: safeLang }).value;
      } else {
        highlighted = escapeHtml(text);
      }
      const label = safeLang || 'code';
      return `<div class="code-block"><div class="code-head"><span>${escapeHtml(label)}</span><button type="button" class="code-copy-btn" data-copy-code="1">复制</button></div><pre><code class="hljs">${highlighted}</code></pre></div>`;
    }
  }
});

export function renderMarkdownSafe(text: string): string {
  if (!text) return '';
  if (text.length <= MAX_SINGLE_MD_LEN) {
    const hit = mdRenderCache.get(text);
    if (hit !== undefined) {
      // 刷新 LRU 热度位
      mdRenderCache.delete(text);
      mdRenderCache.set(text, hit);
      return hit.html;
    }
  }

  const html = marked.parse(text) as string;

  if (text.length <= MAX_SINGLE_MD_LEN) {
    const entryBytes = (text.length + html.length) * 2;
    if (entryBytes <= MAX_MD_CACHE_BYTES) {
      while (
        mdRenderCache.size >= MAX_MD_CACHE_ENTRIES ||
        mdCacheTotalBytes + entryBytes > MAX_MD_CACHE_BYTES
      ) {
        const oldest = mdRenderCache.entries().next().value;
        if (!oldest) break;
        mdRenderCache.delete(oldest[0]);
        mdCacheTotalBytes -= oldest[1].bytes;
      }
      mdRenderCache.set(text, { html, bytes: entryBytes });
      mdCacheTotalBytes += entryBytes;
    }
  }
  return html;
}
