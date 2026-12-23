import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react';
import {
  elementAt,
  GlassSurface,
  useGlassPolicy,
  usePull
} from '@ttqtt/liquid-glass-react';

export interface PearlGlassDockProps {
  children: ReactNode;
  className?: string;
  trackClassName?: string;
  /** Orientation of the sliding refractive track. Defaults to horizontal ('x'). */
  axis?: 'x' | 'y';
  /** Outer floating capsule optical displacement strength (0..64). */
  refraction?: number;
  /** Inner sliding magnifying crystal lens optical displacement strength (0..64). */
  lensRefraction?: number;
  /** Enable RGB prismatic dispersion on the outer capsule shell. */
  chroma?: boolean;
  /** Allow pressing & dragging the crystal lens across items (slide-to-pick). */
  draggable?: boolean;
  /** Follow pointer hover when idle (in addition to active & drag states). */
  hoverFollow?: boolean;
  /** Pass any reactive state (e.g. open/active key) so the gliding lens re-syncs immediately. */
  syncKey?: string | number | boolean | null;
  /** Optional custom handler when a drag gesture releases on an item; defaults to activating that item. */
  onCommitDrag?: (item: HTMLElement) => void;
  'aria-label'?: string;
}

function getLensOrigin(lens: HTMLElement | null) {
  if (!lens) return null;
  const r = lens.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
  const sy = parseFloat(lens.style.getPropertyValue('--lg-shift-y')) || 0;
  return { x: r.left + r.width / 2 - sx, y: r.top + r.height / 2 - sy };
}

function getTrackSpan(track: HTMLElement | null, lens: HTMLElement | null, axis: 'x' | 'y') {
  const origin = getLensOrigin(lens);
  if (!track || !lens || !origin) return null;
  const rect = track.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const clampPair = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [0, 0]);
  if (axis === 'y') {
    const half = lens.offsetHeight / 2;
    return { y: clampPair(rect.top + half - origin.y, rect.bottom - half - origin.y) };
  }
  const half = lens.offsetWidth / 2;
  return { x: clampPair(rect.left + half - origin.x, rect.right - half - origin.x) };
}

function syncLensLight(lens: HTMLElement | null, clientX: number, clientY: number) {
  if (!lens) return;
  const r = lens.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const lx = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
  const ly = Math.max(0, Math.min(100, ((clientY - r.top) / r.height) * 100));
  const angle = 90 + (Math.atan2(clientY - (r.top + r.height / 2), clientX - (r.left + r.width / 2)) * 180) / Math.PI;
  lens.style.setProperty('--lg-light-x', `${lx.toFixed(1)}%`);
  lens.style.setProperty('--lg-light-y', `${ly.toFixed(1)}%`);
  lens.style.setProperty('--lg-light-angle', `${angle.toFixed(1)}deg`);
}

/**
 * 通透液态玻璃悬浮胶囊 + 可拖拽滑动光学折射透镜（对标 iOS 26 / FlClash prism_ui）。
 * - 外壳：GlassSurface(material="clear", size="large", radius="pill", chroma) —— 极低模糊 + 真实 SVG 位移边缘折射
 * - 透镜：GlassSurface(material="clear", size="small", radius="pill", chroma) —— 悬浮透明水滴折射放大镜
 * - 交互：悬停跟手滑移 + 点击水滴弹性拉伸 + 按住任意项拖拽划选（拖拽时透镜浮于图标与文字上方产生真实弯曲与色散放大，松手精准触发目标项）
 */
export function PearlGlassDock({
  children,
  className = '',
  trackClassName = '',
  axis = 'x',
  draggable = true,
  hoverFollow = true,
  syncKey,
  onCommitDrag,
  'aria-label': ariaLabel
}: PearlGlassDockProps) {
  const policy = useGlassPolicy();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const lensBodyRef = useRef<HTMLSpanElement | null>(null);
  const lightRafRef = useRef<number>(0);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);

  const hoveredItemRef = useRef<HTMLElement | null>(null);
  const prevTargetRef = useRef<HTMLElement | null>(null);
  const prevSlotRef = useRef<{ x: number; y: number } | null>(null);
  const initializedRef = useRef(false);

  const draggedRef = useRef(false);
  const lastDragItemRef = useRef<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const programmaticClickRef = useRef(false);
  const onCommitDragRef = useRef(onCommitDrag);
  onCommitDragRef.current = onCommitDrag;

  const scheduleLightSync = useCallback((clientX: number, clientY: number) => {
    pendingPointerRef.current = { x: clientX, y: clientY };
    if (lightRafRef.current) return;
    lightRafRef.current = requestAnimationFrame(() => {
      lightRafRef.current = 0;
      const pt = pendingPointerRef.current;
      if (pt) {
        syncLensLight(lensRef.current, pt.x, pt.y);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (lightRafRef.current) cancelAnimationFrame(lightRafRef.current);
    };
  }, []);

  const placeLens = useCallback(
    (instant = false, allowDropletStretch = false) => {
      const track = trackRef.current;
      const lens = lensRef.current;
      if (!track || !lens) return;

      const hovered = hoveredItemRef.current;
      const target =
        (hovered && track.contains(hovered) ? hovered : null) ||
        track.querySelector<HTMLElement>('[data-dock-item][data-active="true"]') ||
        track.querySelector<HTMLElement>('[data-dock-item][data-default-lens="true"]');

      track.querySelectorAll<HTMLElement>('[data-dock-item]').forEach((el) => {
        if (el === target) el.setAttribute('data-lens-target', 'true');
        else el.removeAttribute('data-lens-target');
      });

      const wasShown = lens.style.getPropertyValue('--lg-lens-shown') === '1';
      const shouldSnap = instant || !initializedRef.current || !wasShown;
      if (shouldSnap) lens.style.transition = 'none';

      if (target) {
        const tr = track.getBoundingClientRect();
        const er = target.getBoundingClientRect();
        const w = target.offsetWidth || er.width;
        const h = target.offsetHeight || er.height;
        if (w > 0 && h > 0) {
          const nx = er.left + er.width / 2 - tr.left - w / 2;
          const ny = er.top + er.height / 2 - tr.top - h / 2;

          if (!shouldSnap && lens.getAttribute('data-pulling') === 'true' && prevSlotRef.current) {
            const sx = parseFloat(lens.style.getPropertyValue('--lg-shift-x')) || 0;
            const sy = parseFloat(lens.style.getPropertyValue('--lg-shift-y')) || 0;
            lens.style.setProperty('--lg-shift-x', `${(sx - (nx - prevSlotRef.current.x)).toFixed(2)}px`);
            lens.style.setProperty('--lg-shift-y', `${(sy - (ny - prevSlotRef.current.y)).toFixed(2)}px`);
          }

          prevSlotRef.current = { x: nx, y: ny };
          lens.style.width = `${w}px`;
          lens.style.height = `${h}px`;
          lens.style.setProperty('--lg-slot-x', `${nx.toFixed(1)}px`);
          lens.style.setProperty('--lg-slot-y', `${ny.toFixed(1)}px`);
          lens.style.setProperty('--lg-lens-shown', '1');
          initializedRef.current = true;
        }
      } else {
        lens.style.setProperty('--lg-lens-shown', '0');
      }

      if (shouldSnap) {
        void lens.offsetWidth;
        lens.style.transition = '';
      }

      // 切换目标时触发水滴沿运动轴的微小有机弹性拉伸
      if (
        allowDropletStretch &&
        !shouldSnap &&
        !policy.reduceMotion &&
        target &&
        prevTargetRef.current &&
        prevTargetRef.current !== target &&
        lens.getAttribute('data-pulling') !== 'true'
      ) {
        const body = lensBodyRef.current;
        if (body) {
          const cls = axis === 'y' ? 'is-gliding-y' : 'is-gliding-x';
          body.classList.remove('is-gliding-x', 'is-gliding-y');
          void body.offsetWidth;
          body.classList.add(cls);
        }
      }
      prevTargetRef.current = target;
    },
    [axis, policy.reduceMotion]
  );

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    placeLens(!initializedRef.current, true);
    const ro = new ResizeObserver(() => placeLens(false, false));
    ro.observe(track);
    if (typeof document !== 'undefined' && 'fonts' in document) {
      document.fonts.ready.then(() => placeLens(false, false), () => {});
    }
    return () => ro.disconnect();
  }, [placeLens, syncKey]);

  // 复用组件库原生 usePull：按住胶囊内任意项滑动，透明水滴折射透镜 1:1 跟手拉伸放大并划选目标项
  usePull(
    trackRef,
    {
      axis,
      limit: 16,
      stretch: 0.96,
      threshold: 5,
      targets: () => (lensRef.current ? [lensRef.current] : []),
      origin: () => getLensOrigin(lensRef.current),
      range: () => getTrackSpan(trackRef.current, lensRef.current, axis),
      disabled: (ev) => {
        const el = ev.target as HTMLElement | null;
        return Boolean(el?.closest(':disabled,[aria-disabled="true"]'));
      },
      grab: (ev) => {
        const el = ev.target as HTMLElement | null;
        return Boolean(el?.closest('[data-dock-item]'));
      },
      onPress: (ev) => {
        draggedRef.current = false;
        const item = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-dock-item]');
        if (item && trackRef.current?.contains(item)) {
          lastDragItemRef.current = item;
          const lensShown = lensRef.current?.style.getPropertyValue('--lg-lens-shown') === '1';
          if (hoveredItemRef.current !== item || !lensShown) {
            hoveredItemRef.current = item;
            placeLens(!lensShown, false);
          }
          scheduleLightSync(ev.clientX, ev.clientY);
        }
      },
      onMove: (ev) => {
        draggedRef.current = true;
        scheduleLightSync(ev.clientX, ev.clientY);
        const hit = elementAt(ev, '[data-dock-item]') as HTMLElement | null;
        if (hit && trackRef.current?.contains(hit)) {
          lastDragItemRef.current = hit;
          if (hoveredItemRef.current !== hit) {
            hoveredItemRef.current = hit;
            placeLens(false, false);
          }
        }
      },
      onRelease: ({ event, cancelled }) => {
        const wasDragged = draggedRef.current;
        draggedRef.current = false;

        if (wasDragged) {
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);

          if (!cancelled) {
            const hit = elementAt(event, '[data-dock-item]') as HTMLElement | null;
            const finalItem =
              (hit && trackRef.current?.contains(hit) ? hit : null) || lastDragItemRef.current;
            if (finalItem && trackRef.current?.contains(finalItem)) {
              if (onCommitDragRef.current) {
                onCommitDragRef.current(finalItem);
              } else {
                programmaticClickRef.current = true;
                try {
                  finalItem.click();
                } finally {
                  programmaticClickRef.current = false;
                }
              }
            }
          }
        }

        // 若松手时指针已离开滑轨，复位悬停目标让透镜回弹至当前激活/默认项
        const track = trackRef.current;
        if (track) {
          const rect = track.getBoundingClientRect();
          const inside =
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom;
          if (!inside || !hoverFollow) {
            hoveredItemRef.current = null;
          }
        }
        placeLens(false, false);
      }
    },
    draggable && !policy.reduceMotion
  );

  const handlePointerOver = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!hoverFollow || lensRef.current?.getAttribute('data-pulling') === 'true') return;
    const item = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-dock-item]');
    if (!item || !trackRef.current?.contains(item)) return;
    if (hoveredItemRef.current !== item) {
      hoveredItemRef.current = item;
      placeLens(false, true);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    scheduleLightSync(e.clientX, e.clientY);
  };

  const handlePointerLeave = () => {
    if (lensRef.current?.getAttribute('data-pulling') === 'true') return;
    if (hoveredItemRef.current) {
      hoveredItemRef.current = null;
      placeLens(false, false);
    }
  };

  const handleClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (programmaticClickRef.current) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <GlassSurface
      size="large"
      material="clear"
      radius="pill"
      renderer="css"
      refraction={0}
      chroma={false}
      className={`floating-crystal-pill crystal-glass-shell pearl-dock-surface ${className}`.trim()}
    >
      <div
        ref={trackRef}
        data-axis={axis}
        className={`pearl-dock-track ${trackClassName}`.trim()}
        role={ariaLabel ? 'toolbar' : undefined}
        aria-label={ariaLabel}
        onPointerOver={handlePointerOver}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onClickCapture={handleClickCapture}
      >
        <GlassSurface
          ref={lensRef}
          material="clear"
          size="small"
          radius="pill"
          renderer="css"
          refraction={0}
          chroma={false}
          aria-hidden="true"
          className="lg-selection-lens pearl-dock-lens liquid-crystal-lens"
        >
          <span
            ref={lensBodyRef}
            className="liquid-lens-caustic"
            onAnimationEnd={(e) => {
              e.currentTarget.classList.remove('is-gliding-x', 'is-gliding-y');
            }}
          />
        </GlassSurface>
        {children}
      </div>
    </GlassSurface>
  );
}
