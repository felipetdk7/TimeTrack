import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { computeMenuPosition } from '../data/menuPosition';

const MOBILE_QUERY = '(max-width: 640px)';

export function ActionMenu({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (restoreFocus = true) => {
    // Release the keyboard trap before moving focus back to the trigger.
    activeRef.current = false;
    setOpen(false);
    if (restoreFocus && triggerRef.current?.isConnected) {
      triggerRef.current.focus({ preventScroll: true });
    }
  };
  const activeRef = useRef(false);
  const closeRef = useRef(close);
  closeRef.current = close;

  const toggle = () => {
    if (open) {
      close();
    } else {
      setMobile(window.matchMedia(MOBILE_QUERY).matches);
      activeRef.current = true;
      setOpen(true);
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;

    const media = window.matchMedia(MOBILE_QUERY);
    const focusables = () =>
      Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'));

    const position = () => {
      if (media.matches) {
        panel.style.left = '';
        panel.style.top = '';
        panel.style.visibility = 'visible';
        delete panel.dataset.placement;
        return;
      }
      const rect = panel.getBoundingClientRect();
      const pos = computeMenuPosition(
        trigger.getBoundingClientRect(),
        { width: rect.width, height: rect.height },
        { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight }
      );
      panel.style.left = pos.left + 'px';
      panel.style.top = pos.top + 'px';
      panel.style.visibility = 'visible';
      panel.dataset.placement = pos.placement;
    };
    position();
    (focusables()[0] ?? panel).focus({ preventScroll: true });

    const previousOverflow = document.body.style.overflow;
    const lockScroll = media.matches;
    if (lockScroll) document.body.style.overflow = 'hidden';

    const onMedia = () => {
      setMobile(media.matches);
      // A layout change starts a new effect cycle; keep the menu open.
      activeRef.current = true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      const items = focusables();
      if (!items.length) {
        if (e.key === 'Tab') e.preventDefault();
        return;
      }
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Tab') {
        e.preventDefault();
        const next = e.shiftKey
          ? (index <= 0 ? items.length - 1 : index - 1)
          : (index + 1) % items.length;
        items[next].focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const next =
          e.key === 'Home' ? 0 :
          e.key === 'End' ? items.length - 1 :
          e.key === 'ArrowDown' ? (index + 1) % items.length :
          index <= 0 ? items.length - 1 : index - 1;
        items[next].focus();
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (!activeRef.current) return;
      if (e.target instanceof Node && !panel.contains(e.target)) {
        (focusables()[0] ?? panel).focus({ preventScroll: true });
      }
    };
    const onOutside = (e: PointerEvent) => {
      if (media.matches) return;
      const target = e.target as Node;
      if (!panel.contains(target) && !trigger.contains(target)) closeRef.current(false);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && panel.contains(e.target)) return;
      if (media.matches) return;
      const r = trigger.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
        closeRef.current();
      } else {
        position();
      }
    };

    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', onScroll, true);
    media.addEventListener('change', onMedia);
    const observer = new ResizeObserver(position);
    observer.observe(panel);

    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', onScroll, true);
      media.removeEventListener('change', onMedia);
      observer.disconnect();
      if (lockScroll) document.body.style.overflow = previousOverflow;
    };
  }, [open, mobile]);

  // If the row itself changes, no stale scroll lock remains because the effect cleans up.
  useEffect(() => {
    if (!open) activeRef.current = false;
  }, [open]);

  const actions = (
    <div
      className={mobile ? 'tt-menu-sheet-items' : undefined}
      role={mobile ? 'menu' : undefined}
      aria-label={mobile ? title : undefined}
    >
      {children}
    </div>
  );

  return (
    <div className="tt-menu">
      <button
        ref={triggerRef}
        type="button"
        className="tt-btn tt-btn-ghost tt-btn-sm tt-menu-trigger"
        aria-label={'Más acciones para ' + title}
        aria-haspopup={mobile ? 'dialog' : 'menu'}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={toggle}
      >
        ⋯
      </button>
      {open &&
        createPortal(
          <div className={mobile ? 'tt-menu-layer tt-menu-layer-mobile' : 'tt-menu-layer'}>
            {mobile && (
              <div
                className="tt-menu-backdrop"
                data-testid="action-menu-backdrop"
                aria-hidden="true"
                onClick={() => close()}
              />
            )}
            <div
              ref={panelRef}
              id={id}
              data-testid="action-menu"
              data-mode={mobile ? 'sheet' : 'popover'}
              className={'tt-menu-pop ' + (mobile ? 'tt-menu-sheet' : 'tt-menu-popover')}
              role={mobile ? 'dialog' : 'menu'}
              aria-modal={mobile ? true : undefined}
              aria-labelledby={mobile ? id + '-title' : undefined}
              aria-label={mobile ? undefined : title}
              tabIndex={-1}
              style={mobile ? undefined : { visibility: 'hidden' }}
              onClick={(e) => {
                e.stopPropagation();
                const item = (e.target as HTMLElement).closest<HTMLButtonElement>('button[role="menuitem"]');
                if (item && !item.disabled) {
                  const active = document.activeElement;
                  close(!active || active === document.body || panelRef.current?.contains(active));
                }
              }}
            >
              {mobile && (
                <div className="tt-menu-sheet-head">
                  <span className="tt-menu-sheet-handle" aria-hidden="true" />
                  <h2 id={id + '-title'}>{title}</h2>
                </div>
              )}
              {actions}
              {mobile && (
                <button type="button" className="tt-menu-cancel" onClick={() => close()}>
                  Cancelar
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
