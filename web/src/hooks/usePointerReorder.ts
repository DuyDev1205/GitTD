import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export interface UsePointerReorderOptions<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  axis: 'x' | 'y';
  disabled?: boolean;
  onDragStart?: () => void;
  onReorder: (orderedKeys: string[]) => void;
}

export interface UsePointerReorderResult {
  draggingIndex: number | null;
  dropIndex: number | null;
  isDragging: boolean;
  registerItem: (index: number) => (el: HTMLElement | null) => void;
  handlePointerDown: (index: number, e: ReactPointerEvent<HTMLElement>) => void;
  consumeSuppressedClick: () => boolean;
}

const DRAG_THRESHOLD_PX = 5;
const INTERACTIVE_SELECTOR = 'button, input, textarea, select, a, [data-no-drag="true"]';

export function usePointerReorder<T>({
  items,
  getKey,
  axis,
  disabled = false,
  onDragStart,
  onReorder,
}: UsePointerReorderOptions<T>): UsePointerReorderResult {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;
  const onDragStartRef = useRef(onDragStart);
  onDragStartRef.current = onDragStart;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const itemElsRef = useRef<Map<number, HTMLElement>>(new Map());
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const dragStateRef = useRef<{
    startIndex: number;
    startX: number;
    startY: number;
    active: boolean;
    dropIndex: number | null;
    prevCursor: string;
    prevUserSelect: string;
  } | null>(null);

  const restoreBodyStyles = useCallback((prevCursor: string, prevUserSelect: string) => {
    document.body.style.cursor = prevCursor;
    document.body.style.userSelect = prevUserSelect;
  }, []);

  const teardownDrag = useCallback(() => {
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    const state = dragStateRef.current;
    if (state?.active) {
      restoreBodyStyles(state.prevCursor, state.prevUserSelect);
    }
    dragStateRef.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
  }, [restoreBodyStyles]);

  useEffect(() => {
    return () => {
      teardownDrag();
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };
  }, [teardownDrag]);

  const registerItem = useCallback(
    (index: number) => (el: HTMLElement | null) => {
      if (el) {
        itemElsRef.current.set(index, el);
      } else {
        itemElsRef.current.delete(index);
      }
    },
    [],
  );

  const computeDropIndex = useCallback(
    (clientX: number, clientY: number): number => {
      const len = itemsRef.current.length;
      const coord = axis === 'x' ? clientX : clientY;
      for (let i = 0; i < len; i += 1) {
        const el = itemElsRef.current.get(i);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const mid = axis === 'x' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
        if (coord < mid) {
          return i;
        }
      }
      return len;
    },
    [axis],
  );

  const handlePointerDown = useCallback(
    (index: number, e: ReactPointerEvent<HTMLElement>) => {
      if (disabled || e.button !== 0 || itemsRef.current.length <= 1) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_SELECTOR)) {
        return;
      }

      teardownDrag();

      dragStateRef.current = {
        startIndex: index,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        dropIndex: null,
        prevCursor: document.body.style.cursor,
        prevUserSelect: document.body.style.userSelect,
      };

      const onPointerMove = (ev: PointerEvent) => {
        const state = dragStateRef.current;
        if (!state) return;

        if (!state.active) {
          const dist = Math.hypot(ev.clientX - state.startX, ev.clientY - state.startY);
          if (dist < DRAG_THRESHOLD_PX) {
            return;
          }
          state.active = true;
          state.prevCursor = document.body.style.cursor;
          state.prevUserSelect = document.body.style.userSelect;
          document.body.style.cursor = 'grabbing';
          document.body.style.userSelect = 'none';
          setDraggingIndex(state.startIndex);
          onDragStartRef.current?.();
        }

        const nextDrop = computeDropIndex(ev.clientX, ev.clientY);
        if (state.dropIndex !== nextDrop) {
          state.dropIndex = nextDrop;
          setDropIndex(nextDrop);
        }
      };

      const onPointerUp = () => {
        const state = dragStateRef.current;
        const wasActive = state?.active ?? false;
        const startIndex = state?.startIndex ?? -1;
        const finalDrop = state?.dropIndex ?? null;

        teardownDrag();

        if (!wasActive) {
          return;
        }

        suppressClickRef.current = true;
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
        }
        suppressTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false;
          suppressTimerRef.current = null;
        }, 100);

        if (
          finalDrop !== null &&
          finalDrop !== startIndex &&
          finalDrop !== startIndex + 1
        ) {
          const keys = itemsRef.current.map((item) => getKeyRef.current(item));
          const [moved] = keys.splice(startIndex, 1);
          if (moved !== undefined) {
            const targetIndex = finalDrop > startIndex ? finalDrop - 1 : finalDrop;
            keys.splice(targetIndex, 0, moved);
            onReorderRef.current(keys);
          }
        }
      };

      const onPointerCancel = () => {
        teardownDrag();
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          teardownDrag();
        }
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown);

      cleanupListenersRef.current = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown);
      };
    },
    [computeDropIndex, disabled, teardownDrag],
  );

  const consumeSuppressedClick = useCallback(() => {
    if (!suppressClickRef.current) {
      return false;
    }
    suppressClickRef.current = false;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    return true;
  }, []);

  return {
    draggingIndex,
    dropIndex,
    isDragging: draggingIndex !== null,
    registerItem,
    handlePointerDown,
    consumeSuppressedClick,
  };
}
