/**
 * 零依赖中英文首字母分组与拼音自然排序工具（基于浏览器原生 Intl.Collator zh-Hans-CN）
 */

const zhCollator = new Intl.Collator('zh-Hans-CN', {
  sensitivity: 'base',
  numeric: true
});

// CLDR zh-Hans-CN 拼音排序下每个声母分组的首边界字
const PINYIN_ANCHORS: ReadonlyArray<readonly [string, string]> = [
  ['A', '吖'],
  ['B', '八'],
  ['C', '嚓'],
  ['D', '咑'],
  ['E', '妸'],
  ['F', '发'],
  ['G', '旮'],
  ['H', '哈'],
  ['J', '丌'],
  ['K', '咔'],
  ['L', '拉'],
  ['M', '妈'],
  ['N', '拿'],
  ['O', '噢'],
  ['P', '趴'],
  ['Q', '七'],
  ['R', '呥'],
  ['S', '撒'],
  ['T', '他'],
  ['W', '屲'],
  ['X', '夕'],
  ['Y', '丫'],
  ['Z', '帀']
];

// 常见多音姓氏优先按姓氏读音归类
const SURNAME_OVERRIDES: Record<string, string> = {
  曾: 'Z',
  仇: 'Q',
  单: 'S',
  解: 'X',
  查: 'Z',
  区: 'O',
  朴: 'P',
  翟: 'Z',
  任: 'R',
  乐: 'Y'
};

// 27 个固定桶索引：0..25 对应 A..Z，26 对应 '#'
const BUCKET_LETTERS: readonly string[] = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#'
];

// 有界 CJK 首字 -> 桶索引缓存（上限 1024 字，常驻内存 < 16 KB，消除重复 ICU Collator 扫描）
const MAX_CJK_INITIAL_CACHE = 1024;
const cjkBucketCache = new Map<number, number>();

function getInitialBucketIndex(raw: string | null | undefined): number {
  if (!raw) return 26;
  const len = raw.length;
  let start = 0;
  while (start < len && raw.charCodeAt(start) <= 0x20) {
    start++;
  }
  if (start >= len) return 26;

  let code = raw.charCodeAt(start);
  // 若遇到高位代理项（emoji / 辅助平面字符）直接归 '#'，避免 Array.from 整串分配
  if (code >= 0xd800 && code <= 0xdfff) return 26;

  // 全角英文字母转半角
  if (code >= 0xff21 && code <= 0xff3a) {
    code -= 0xfee0;
  } else if (code >= 0xff41 && code <= 0xff5a) {
    code -= 0xfee0;
  }

  // ASCII A-Z / a-z
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97;

  // CJK 统一表意文字
  if (code >= 0x4e00 && code <= 0x9fff) {
    const cached = cjkBucketCache.get(code);
    if (cached !== undefined) return cached;

    const first = raw[start];
    const override = SURNAME_OVERRIDES[first];
    let bucketIdx = 26;
    if (override) {
      bucketIdx = override.charCodeAt(0) - 65;
    } else {
      // 二分查找 23 个拼音声母锚点（最多 5 次 Collator 比较，替代 O(23) 线性扫描）
      let lo = 0;
      let hi = PINYIN_ANCHORS.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (zhCollator.compare(first, PINYIN_ANCHORS[mid][1]) >= 0) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (ans >= 0) {
        bucketIdx = PINYIN_ANCHORS[ans][0].charCodeAt(0) - 65;
      }
    }

    if (cjkBucketCache.size >= MAX_CJK_INITIAL_CACHE) {
      const oldest = cjkBucketCache.keys().next().value;
      if (oldest !== undefined) cjkBucketCache.delete(oldest);
    }
    cjkBucketCache.set(code, bucketIdx);
    return bucketIdx;
  }

  // 若首字符是其它 Unicode 空白（如全角空格 \u3000），回退到 trim 再判一次
  const trimmed = raw.trim();
  if (trimmed && trimmed.charCodeAt(0) !== code) {
    return getInitialBucketIndex(trimmed);
  }
  return 26;
}

/**
 * 提取昵称的首字母分组键（A-Z，非中英文字符统一归为 '#'）
 */
export function getInitialLetter(raw: string | null | undefined): string {
  return BUCKET_LETTERS[getInitialBucketIndex(raw)];
}

export interface AlphaGroup<T> {
  letter: string;
  items: T[];
}

interface SortEntry<T> {
  item: T;
  name: string;
}

const compareSortEntries = <T,>(a: SortEntry<T>, b: SortEntry<T>): number =>
  a.name === b.name ? 0 : zhCollator.compare(a.name, b.name);

/**
 * 按首字母 A-Z（# 置底）分组，并在组内按中文拼音 + 英文自然序排列。
 * 采用 27 槽定长桶（零 Map 哈希与桶键排序）+ Schwartzian 预提取键（每项仅调用 1 次 getName）。
 */
export function groupByInitial<T>(
  items: T[],
  getName: (item: T) => string
): AlphaGroup<T>[] {
  if (items.length === 0) return [];

  const buckets: Array<SortEntry<T>[] | undefined> = new Array(27);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const name = getName(item) || '';
    const idx = getInitialBucketIndex(name);
    let list = buckets[idx];
    if (!list) {
      list = [];
      buckets[idx] = list;
    }
    list.push({ item, name });
  }

  const result: AlphaGroup<T>[] = [];
  for (let idx = 0; idx < 27; idx++) {
    const entries = buckets[idx];
    if (!entries) continue;
    const len = entries.length;
    if (len > 1) {
      entries.sort(compareSortEntries);
    }
    const sortedItems = new Array<T>(len);
    for (let j = 0; j < len; j++) {
      sortedItems[j] = entries[j].item;
    }
    result.push({
      letter: BUCKET_LETTERS[idx],
      items: sortedItems
    });
  }
  return result;
}
