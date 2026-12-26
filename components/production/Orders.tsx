'use client';

import { useEffect, useMemo, useState } from 'react';
import { days, fdate, read, useProd, type Item } from './core';
import { Dot, Go, Thumb } from './ui';
import { AddProduct } from './Batches';
import { Short } from './Today';

interface Wait { oi: number; order: number; placed: string; pid: string; name: string; img: string | null; qty: number; have: number; free: number }
export default function Orders() {
  const { d, t, go, act, open, line, phase } = useProd(), [w, setW] = useState<Wait[] | null>(null), [err, setErr] = useState(''), [tab, setTab] = useState('wait'), [q, setQ] = useState('');
  useEffect(() => { read<Wait[]>('waiting').then(setW, e => setErr(e.message)); }, [d]);
  const groups = useMemo(() => { const m = new Map<string, Wait[]>(); w?.forEach(o => m.set(o.pid, [...(m.get(o.pid) ?? []), o])); return [...m.values()].sort((a, b) => b.length - a.length); }, [w]);
  const inp = useMemo(() => { const m = new Map<string, Item[]>(); d.items.forEach(i => i.order && m.set(i.order, [...(m.get(i.order) ?? []), i])); return [...m].filter(([o, xs]) => !q || `${o} ${xs.map(i => line(i.line)?.name).join(' ')}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })); }, [d, q, line]);
  const f = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const show = groups.filter(g => f(g[0].name + ' ' + g.map(o => o.order).join(' ')));
  return <><div className="vhead"><h2>{t('Orders')}</h2><span className="sp" /><input type="search" placeholder={t('Order no. or product')} value={q} onChange={e => setQ(e.target.value)} style={{ maxWidth: 260 }} /></div>
    <div className="chips"><button type="button" className="chip" aria-pressed={tab === 'wait'} onClick={() => setTab('wait')}>{t('No piece yet')} <b>{w?.reduce((s, o) => s + o.qty - o.have, 0) ?? '…'}</b></button><button type="button" className="chip" aria-pressed={tab === 'in'} onClick={() => setTab('in')}>{t('In production')} <b>{inp.length}</b></button></div>{err && <div className="err">{err}</div>}
    {tab === 'wait' ? <><div className="hint">{t('Open orders with no piece in production. Some may already be in the warehouse; the warehouse stock is not connected yet.')}</div>
      {show.map(g => { const free = g[0].free, need = g.reduce((s, o) => s + o.qty - o.have, 0); return <section key={g[0].pid} className="panel"><div className="wimg"><Thumb l={g[0]} /><div><b>{g[0].name}</b><div className="hint">{t('{n} pieces needed', { n: need })} · <span className={free ? 'tag ok' : 'tag mute'}>{t('{n} free in production', { n: free })}</span></div></div><span className="sp" /><button type="button" className="btn sm" onClick={() => open(<AddProduct pid={g[0].pid} qty={Math.max(1, need)} orders={g.flatMap(o => Array(o.qty - o.have).fill(o.oi))} />)}>＋ {t('Make')}</button></div>
        <Short n={4} xs={g.map(o => <div key={o.oi} className="item"><span className="tag info">#{o.order}</span><div className="s">{fdate(o.placed)} · {t('{n} days', { n: days(o.placed, d.today) })}{o.qty > 1 ? ` · ${o.have}/${o.qty}` : ''}</div>{free > 0 && <Go cls="sm" on={() => act('allocate_oldest', { oi: o.oi }, t('#{n} has a piece now', { n: o.order }))}>{t('Give the nearest free piece')}</Go>}</div>)} /></section>; })}{w && !show.length && <div className="empty">{t('Nothing here.')}</div>}</>
    : <div className="list">{inp.map(([o, xs]) => <div key={o} className="item"><span className="tag info">#{o}</span><div className="list" style={{ gap: 2 }}>{xs.map(i => { const l = line(i.line)!; return <button key={i.id} type="button" className="link" style={{ color: 'inherit', fontWeight: 500 }} onClick={() => go('lines', { line: l.id, hit: i.id })}>{l.name} <span className="hint"><Dot p={i.phase} /> {i.phase === 'shipping' ? t('Ready to ship') : phase(i.phase)} · {l.batch} L{l.no}-{i.no}</span>{!i.oi && <span className="tag warn">{t('choose the order line')}</span>}</button>; })}</div><b className="num">{xs.length}</b></div>)}{!inp.length && <div className="empty">{t('Nothing here.')}</div>}</div>}</>;
}
