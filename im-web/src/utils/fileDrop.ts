export interface PendingFile {
  id: string;
  file: File;
  isImage: boolean;
  previewUrl?: string;
}

export function hasDraggedFiles(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.types && Array.from(dt.types).includes('Files')) return true;
  return Boolean(dt.files && dt.files.length > 0);
}

export function isImageFileCandidate(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i.test(file.name || '');
}

export function extractDroppedFiles(dt: DataTransfer | null | undefined): {
  files: File[];
  skippedDirectories: number;
} {
  if (!dt) return { files: [], skippedDirectories: 0 };
  const files: File[] = [];
  let skippedDirectories = 0;

  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue;
      const entry =
        typeof (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null })
          .webkitGetAsEntry === 'function'
          ? (item as DataTransferItem & { webkitGetAsEntry: () => { isDirectory?: boolean } | null }).webkitGetAsEntry()
          : null;
      if (entry?.isDirectory) {
        skippedDirectories++;
        continue;
      }
      const f = item.getAsFile();
      if (f) files.push(f);
    }
    if (files.length > 0 || skippedDirectories > 0) {
      return { files, skippedDirectories };
    }
  }

  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      files.push(f);
    }
  }
  return { files, skippedDirectories };
}
