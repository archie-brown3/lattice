import type { ReactNode } from 'react'
import type { PaletteKind } from './blocks.ts'

// The block icons, shared by the Blocks palette and the insert menu.
export const BLOCK_ICONS: Record<PaletteKind, ReactNode> = {
  agent: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 2l1.8 4.2L14 8l-4.2 1.8L8 14l-1.8-4.2L2 8l4.2-1.8L8 2z" stroke="var(--accent)" strokeWidth="1.4" strokeLinejoin="round" /></svg>,
  command: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3 5l3 3-3 3M8 11h5" stroke="var(--ok)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  human: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="5.5" r="2.5" stroke="var(--wait)" strokeWidth="1.4" /><path d="M3.5 13.5c.6-2.3 2.3-3.5 4.5-3.5s3.9 1.2 4.5 3.5" stroke="var(--wait)" strokeWidth="1.4" strokeLinecap="round" /></svg>,
  gate: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 2l5.5 6L8 14 2.5 8 8 2z" stroke="var(--claim)" strokeWidth="1.4" strokeLinejoin="round" /></svg>,
  loop: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M12.5 6A4.5 4.5 0 004 5M3.5 10a4.5 4.5 0 008.5 1" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" /><path d="M11 3.5L13 6l-2.5.5M5 12.5L3 10l2.5-.5" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  branch: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M4 3v10M4 8c0-2 2-3 4-3h4M4 8c0 2 2 3 4 3h4" stroke="var(--wait)" strokeWidth="1.4" strokeLinecap="round" /></svg>,
  parallel: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3 4h10M3 8h10M3 12h10" stroke="var(--t2)" strokeWidth="1.4" strokeLinecap="round" /></svg>,
}

export const PLAY = <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 3l8 5-8 5V3z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
