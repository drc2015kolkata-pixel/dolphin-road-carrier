export type PrintOrientation = 'p' | 'l';

const STYLE_ELEMENT_ID = 'drc-dynamic-page-orientation';

/**
 * Updates the active browser @page size & A4 print sheet container CSS
 * so direct window.print() views honor the user's Portrait / Landscape toggle
 * with zero horizontal clipping.
 */
export function applyPrintPageOrientation(orientation: PrintOrientation): void {
  if (typeof document === 'undefined') return;
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ELEMENT_ID;
    document.head.appendChild(el);
  }
  el.textContent =
    orientation === 'l'
      ? `@media print { @page { size: A4 landscape; margin: 8mm; } .drc-a4-sheet { min-height: 194mm !important; width: 100% !important; max-width: none !important; } }`
      : `@media print { @page { size: A4 portrait; margin: 10mm; } .drc-a4-sheet { min-height: 277mm !important; width: 100% !important; max-width: none !important; } }`;
}
