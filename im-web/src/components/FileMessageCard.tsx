import {
  Archive,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Music,
  Presentation
} from 'lucide-react';
import { formatFileSize } from '../utils/format';
import { isTauriRuntime, openExternalResource, resolveAssetUrl } from '../utils/runtime';

interface FileMessageCardProps {
  fileName: string;
  fileSize?: number;
  url?: string;
  storageType?: string;
  instantHit?: boolean;
  demoMode?: boolean;
  isMine?: boolean;
}

type FileCategory = 'ppt' | 'pdf' | 'doc' | 'xls' | 'zip' | 'video' | 'audio' | 'code' | 'other';

interface FileVisualSpec {
  category: FileCategory;
  badge: string;
  label: string;
}

function classifyFile(fileName: string): FileVisualSpec {
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx + 1).trim().toLowerCase() : '';
  const badge = ext ? ext.slice(0, 4).toUpperCase() : 'FILE';

  if (ext === 'ppt' || ext === 'pptx' || ext === 'key') {
    return { category: 'ppt', badge, label: '演示文稿' };
  }
  if (ext === 'pdf') {
    return { category: 'pdf', badge: 'PDF', label: 'PDF 文档' };
  }
  if (ext === 'doc' || ext === 'docx' || ext === 'rtf' || ext === 'pages') {
    return { category: 'doc', badge, label: 'Word 文档' };
  }
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv' || ext === 'numbers') {
    return { category: 'xls', badge, label: '电子表格' };
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext)) {
    return { category: 'zip', badge, label: '压缩包' };
  }
  if (['mp4', 'mov', 'mkv', 'avi', 'webm', 'flv'].includes(ext)) {
    return { category: 'video', badge, label: '视频文件' };
  }
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) {
    return { category: 'audio', badge, label: '音频文件' };
  }
  if (
    [
      'js', 'jsx', 'ts', 'tsx', 'java', 'py', 'go', 'rs', 'c', 'cpp', 'h',
      'json', 'xml', 'yml', 'yaml', 'md', 'html', 'css', 'sql', 'sh'
    ].includes(ext)
  ) {
    return { category: 'code', badge, label: '代码 / 文本' };
  }
  return { category: 'other', badge, label: ext ? `${badge} 文件` : '文件' };
}

function renderCategoryIcon(category: FileCategory) {
  switch (category) {
    case 'ppt':
      return <Presentation size={19} strokeWidth={2} />;
    case 'xls':
      return <FileSpreadsheet size={19} strokeWidth={2} />;
    case 'zip':
      return <Archive size={19} strokeWidth={2} />;
    case 'video':
      return <Film size={19} strokeWidth={2} />;
    case 'audio':
      return <Music size={19} strokeWidth={2} />;
    case 'code':
      return <FileCode2 size={19} strokeWidth={2} />;
    default:
      return <FileText size={19} strokeWidth={2} />;
  }
}

export function FileMessageCard({
  fileName,
  fileSize,
  url,
  storageType,
  instantHit,
  demoMode,
  isMine = false
}: FileMessageCardProps) {
  const spec = classifyFile(fileName);
  const resolvedUrl = resolveAssetUrl(url) || '#';

  return (
    <a
      className={`file-doc-card${isMine ? ' is-mine' : ''}`}
      data-file-cat={spec.category}
      href={resolvedUrl}
      download={fileName}
      target="_blank"
      rel="noopener noreferrer"
      title={`点击下载 ${fileName}`}
      onClick={(e) => {
        e.stopPropagation();
        if (isTauriRuntime() && url) {
          e.preventDefault();
          void openExternalResource(url);
        }
      }}
    >
      <div className={`file-doc-badge is-${spec.category}`} aria-hidden="true">
        {renderCategoryIcon(spec.category)}
        <span className="file-doc-ext">{spec.badge}</span>
      </div>

      <div className="file-doc-body">
        <div className="file-doc-name">{fileName}</div>
        <div className="file-doc-meta">
          <span>{spec.label}</span>
          <span className="file-doc-dot">·</span>
          <span className="tabular">{formatFileSize(fileSize)}</span>
          {demoMode && storageType ? <span>{storageType}</span> : null}
          {demoMode && instantHit ? <strong className="file-doc-instant">秒传</strong> : null}
        </div>
      </div>

      <span className="file-doc-download" aria-hidden="true">
        <Download size={15} strokeWidth={2.2} />
      </span>
    </a>
  );
}
