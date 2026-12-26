'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './production.css';
import { AR } from './ar';
import { ProdCtx, makeBoxes, read, type BoardData, type Ctx } from './core';
import { Modal } from './ui';
import Today from './Today';
import Board from './Board';
import Lines from './Lines';
import Orders from './Orders';
import Batches from './Batches';
import Lists from './Lists';
import { OutsideView, Team } from './Outside';

const TABS = [['today', 'Today'], ['board', 'Board'], ['lines', 'Lines'], ['orders', 'Orders'], ['batches', 'Batches'], ['lists', 'Lists'], ['outside', 'Outside'], ['team', 'Team']];
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
interface Toast { id: number; msg: string; bad?: boolean; undo?: () => void }

export default function ProductionApp() {
  const sp = useSearchParams(), v = sp.get('v') ?? 'today', code = sp.get('code');
  const [d, setD] = useState<BoardData | null>(null), [err, setErr] = useState(''), [who, setWho] = useState<number | null>(null), [lang, setLang] = useState<'en' | 'ar'>('en'), [modal, open] = useState<React.ReactNode | null>(null), [toasts, setToasts] = useState<Toast[]>([]), [busy, setBusy] = useState(false), tid = useRef(0);
  const load = useCallback(async () => { setBusy(true); try { setD(await read<BoardData>('board')); setErr(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } }, []);
  useEffect(() => { queueMicrotask(() => { setWho(Number(store.get('prod-who')) || null); setLang(store.get('prod-lang') === 'ar' ? 'ar' : 'en'); void load(); }); }, [load]);
  // Fresh numbers when the phone comes back to the page, and every minute while it is open.
  useEffect(() => { const f = () => { if (!document.hidden && !document.querySelector('.pr .modal')) void load(); }; document.addEventListener('visibilitychange', f); const i = setInterval(f, 60_000); return () => { document.removeEventListener('visibilitychange', f); clearInterval(i); }; }, [load]);
  const t = useCallback((s: string, x?: Record<string, string | number>) => { let r = lang === 'ar' ? AR[s] ?? s : s; if (x) for (const k in x) r = r.replaceAll(`{${k}}`, String(x[k])); return r; }, [lang]);
  const go = useCallback((view: string, a: Record<string, string | number> = {}) => { const u = new URLSearchParams({ v: view }); for (const k in a) u.set(k, String(a[k])); window.history.pushState(null, '', `?${u}`); window.scrollTo(0, 0); }, []);
  useEffect(() => { document.querySelector('.pr .tabs [aria-current]')?.scrollIntoView({ inline: 'center', block: 'nearest' }); }, [v, lang]);
  const toast = useCallback((x: Omit<Toast, 'id'>) => { const id = ++tid.current; setToasts(p => [...p.slice(-2), { ...x, id }]); setTimeout(() => setToasts(p => p.filter(y => y.id !== id)), x.bad || x.undo ? 9000 : 4000); }, []);
  const me = d?.people.find(p => p.id === who) ?? null;
  const act = useCallback<Ctx['act']>(async function run(action, p, done, undo?) {
    try {
      const r = await fetch('/api/workshop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ who, action, p }) }), j = await r.json().catch(() => ({ error: 'No connection. Check the board before you try again.' }));
      if (!r.ok) throw new Error(j.error);
      toast({ msg: done + ' ✓', undo: undo && (() => { setToasts([]); void run('undo', { ...undo, items: j.items }, t('Undone'), undefined); }) }); await load(); return j;
    } catch (e) { toast({ msg: t((e as Error).message === 'Failed to fetch' ? 'No connection. Check the board before you try again.' : (e as Error).message), bad: true }); await load(); return null; }
  }, [who, load, toast, t]);
  // A scanned label opens its piece.
  const found = d && code ? d.items.find(i => i.qr === code.toUpperCase()) : undefined;
  const ctx = useMemo<Ctx | null>(() => { if (!d) return null; const lm = new Map(d.lines.map(l => [l.id, l])), pm = new Map(d.phases.map(p => [p.code, p.name])), em = new Map(d.people.map(p => [p.id, p]));
    return { d, lang, t, me, act, go, open, boxes: makeBoxes(d), line: id => lm.get(id), phase: c => t(pm.get(c) ?? c), pname: id => { const p = em.get(id); return p ? (lang === 'ar' && p.ar) || p.name : ''; } }; }, [d, lang, t, me, act, go]);
  const n = (k: string) => Number(sp.get(k)) || undefined, pick = who == null || !me, bosses = d?.people.filter(p => p.owner || p.section === 'Supervisors' || p.section === 'Quality Control') ?? [];
  const choose = (id: number) => { setWho(id); store.set('prod-who', String(id)); open(null); };
  const names = <div className="list">{bosses.map(p => <button key={p.id} type="button" className="item" aria-current={p.id === who} onClick={() => choose(p.id)}><span className="thumb">{p.name[0]}</span><div className="t">{lang === 'ar' && p.ar ? p.ar : p.name}</div><span className="hint">{t(p.title ?? '')}</span></button>)}</div>;
  const view = v === 'board' ? <Board key={sp.get('ph') ?? ''} ph={sp.get('ph') ?? undefined} /> : v === 'lines' ? <Lines id={n('line')} hit={n('hit')} /> : v === 'orders' ? <Orders /> : v === 'batches' ? <Batches id={sp.get('b') ?? undefined} /> : v === 'lists' ? <Lists l={sp.get('l') ?? undefined} s={sp.get('s') ?? undefined} /> : v === 'outside' ? <OutsideView /> : v === 'team' ? <Team /> : <Today />;
  return <div className="pr" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
    <div className="top"><div className="tin"><div className="tabs" role="navigation" aria-label={t('Sections')}>{TABS.map(([k, x]) => <button key={k} type="button" aria-current={(code ? 'lines' : v) === k ? 'page' : undefined} onClick={() => go(k)}>{t(x)}</button>)}</div>
      <button type="button" className="ibtn" onClick={() => void load()} aria-label={t('Refresh')}>{busy ? '…' : '↻'}</button><button type="button" className="ibtn" onClick={() => { const x = lang === 'ar' ? 'en' : 'ar'; setLang(x); store.set('prod-lang', x); }} aria-label="Language">{lang === 'ar' ? 'EN' : 'ع'}</button>{me && ctx && <button type="button" className="ibtn" onClick={() => open(<Modal title={t('Who is using this phone?')}>{names}</Modal>)}>{ctx.pname(me.id)}</button>}</div></div>
    {ctx ? <ProdCtx.Provider value={ctx}><main>{err && <div className="err">{t(err)}</div>}
      {pick ? <section className="panel" style={{ maxWidth: 420, margin: '20px auto', width: '100%' }}><h2>{t('Who is using this phone?')}</h2><div className="hint">{t('Every change is saved with this name.')}</div>{names}</section>
      : code ? (found ? <Lines id={found.line} hit={found.id} /> : <div className="empty">{t('This label is not in production. It may be shipped already.')}</div>) : view}</main>{modal}</ProdCtx.Provider>
    : <main>{err ? <div className="empty"><b>{err}</b><br /><button type="button" className="btn" style={{ marginTop: 10 }} onClick={() => void load()}>{t('Try again')}</button></div> : <div className="empty">{t('Loading…')}</div>}</main>}
    <div className="toasts" aria-live="polite">{toasts.map(x => <div key={x.id} className={`toast${x.bad ? ' err' : ''}`}>{x.msg}{x.undo && <button type="button" onClick={x.undo}>{t('Undo')}</button>}</div>)}</div>
  </div>;
}
