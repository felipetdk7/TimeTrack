export type MenuAnchor = { top: number; bottom: number; left: number; right: number };

export function computeMenuPosition(
  anchor: MenuAnchor,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
  gap = 4
): { left: number; top: number; placement: 'bottom' | 'top' } {
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, Math.max(min, max)));
  const left = clamp(anchor.right - menu.width, margin, viewport.width - margin - menu.width);
  const below = viewport.height - margin - (anchor.bottom + gap);
  const above = anchor.top - gap - margin;
  const flip = below < menu.height && (above >= menu.height || above > below);
  const top = flip ? anchor.top - gap - menu.height : anchor.bottom + gap;
  return {
    left,
    top: clamp(top, margin, viewport.height - margin - menu.height),
    placement: flip ? 'top' : 'bottom',
  };
}
