'use client';

import { createContext, useContext } from 'react';

export type St = 'waiting' | 'ongoing' | 'check' | 'hold' | 'done';
export interface Phase { code: string; name: string; check: boolean; optional: boolean }
export interface Person { id: number; no: string; name: string; ar: string | null; title: string | null; section: string | null; owner: boolean; phases: string[] }
export interface Line { id: number; batch: string; no: number; pid: string; name: string; ar: string | null; img: string | null; custom: boolean; spec: string | null; qty: number; priority: 'normal' | 'high' | 'extreme'; due: string | null; notes: string | null; shipped: number; last: string | null; route: string[] }
export interface Item { id: number; line: number; no: number; qr: string; phase: string; st: St; order: string | null; oi: number | null; locked: boolean; since: string | null; who: number[] | null; parts: number }
export interface Issue { id: number; line: number | null; kind: string; body: string; at: string; by: number | null; to: number | null }
export interface OutLine { id: number; line: number; phase: string; qty: number; back: number; bad: number }
export interface Outside { id: string; shop: string; as: string; material: string; status: string; sent: string | null; due: string | null; notes: string | null; lines: OutLine[] }
export interface Shipment { id: string; driver: string | null; shipped_on: string | null; status: string; to_location: string; qty: number }
export interface Move { id: number; line: number; item: number | null; phase: string; what: string; qty: number; at: string; by: string | null }
export interface Batch { id: string; status: 'draft' | 'released'; start: string | null; finish: string | null; notes: string | null }
export interface BoardData {
  today: string; phases: Phase[]; causes: { id: number; name: string }[]; people: Person[]; batches: Batch[]; lines: Line[]; items: Item[];
  issues: Issue[]; unchecked: { item: number; phase: string; at: string }[]; outside: Outside[]; shops: { id: number; name: string }[]; shipments: Shipment[]; moves: Move[];
}
/** Pieces of one line that sit in the same phase and status. */
export interface Box { key: string; line: Line; phase: string; st: St; items: Item[]; queue: boolean }

export interface Ctx {
  d: BoardData; lang: 'en' | 'ar'; t: (s: string, v?: Record<string, string | number>) => string;
  me: Person | null; line: (id: number) => Line | undefined; phase: (code: string) => string; boxes: Box[];
  act: (action: string, p: Record<string, unknown>, done: string, undo?: { phase: string; what: string }) => Promise<Record<string, unknown> | null>;
  go: (v: string, arg?: Record<string, string | number>) => void; open: (m: React.ReactNode | null) => void; pname: (id: number) => string;
}
export const ProdCtx = createContext<Ctx | null>(null);
export const useProd = () => { const c = useContext(ProdCtx); if (!c) throw new Error('ProdCtx missing'); return c; };

export const PHASE_COLOR: Record<string, string> = { queue: '#9a8b7c', cutting: '#c65f3a', cnc: '#b8862b', assembly: '#6f8f3a', sanding: '#a07d52', veneering: '#2a8c8c', painting: '#3f74b0', upholstery: '#8d5a97', shooting: '#b0527a', packing: '#7a6553', shipping: '#2f7d4f' };
export const ST_ORDER: St[] = ['ongoing', 'check', 'waiting', 'hold', 'done'];

export function makeBoxes(d: BoardData): Box[] {
  const lines = new Map(d.lines.map(l => [l.id, l])), m = new Map<string, Box>();
  for (const i of d.items) {
    const line = lines.get(i.line); if (!line) continue;
    const key = `${i.line}|${i.phase}|${i.st}`; let b = m.get(key);
    if (!b) m.set(key, b = { key, line, phase: i.phase, st: i.st, items: [], queue: i.st === 'waiting' && i.phase === line.route[0] });
    b.items.push(i);
  }
  for (const b of m.values()) b.items.sort((a, z) => Number(!a.order) - Number(!z.order) || a.no - z.no);      // orders first
  return [...m.values()];
}
export const days = (from: string | null, today: string) => from ? Math.max(0, Math.round((Date.parse(today) - Date.parse(from.slice(0, 10))) / 864e5)) : 0;
/** Days left until the due day; negative = late; null = no day. */
export const dueIn = (l: { due: string | null }, today: string) => l.due ? Math.round((Date.parse(l.due) - Date.parse(today)) / 864e5) : null;
/** 26-Dec-26, kept left-to-right inside Arabic text. */
export const fdate = (s: string | null) => s ? '\u2066' + new Date(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }).replace(/ /g, '-') + '\u2069' : '–';
export const thumb = (u: string | null, w = 120) => !u ? null : /cdn\.shopify\.com/.test(u) ? `${u}${u.includes('?') ? '&' : '?'}width=${w}` : u;
export const rank = (l: Line, today: string) => (l.priority === 'extreme' ? 0 : l.priority === 'high' ? 1 : 2) * 1000 + Math.min(900, 500 + (dueIn(l, today) ?? 300));
export const itemsArg = (xs: Item[]) => xs.map(i => ({ id: i.id, phase: i.phase, st: i.st }));

export async function read<T>(what: string, p?: unknown): Promise<T> {
  const r = await fetch(`/api/workshop?what=${what}${p ? `&p=${encodeURIComponent(JSON.stringify(p))}` : ''}`, { cache: 'no-store' });
  const j = await r.json().catch(() => ({ error: 'No connection.' }));
  if (r.status === 401) { window.location.href = '/login'; }
  if (!r.ok) throw new Error(j?.error || 'Something went wrong.');
  return j as T;
}
