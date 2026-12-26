'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { days, fdate, read, useProd, type Item, type Line } from './core';
import { BoxSheet, Dot, Go, IssueSheet, LineTags, Modal, Thumb, colorOf, stName } from './ui';

interface Full { items: { id: number; no: number; qr: string; phase: string; st: string; order: string | null; locked: boolean; ship: string | null; parts: { no: number | null; name: string; phase: string; st: string }[] | null }[]; log: { at: string; no: number | null; phase: string | null; what: string; qty: number; by: string | null; note: string | null; who: string | null }[] }

export default function Lines({ id, hit }: { id?: number; hit?: number }) {
  const { d, t, go, line, phase } = useProd(), [q, setQ] = useState(''), l = id ? line(id) : undefined;
  const list = useMemo(() => { const w = q.toLowerCase().split(/\s+/).filter(Boolean), ord = new Map<number, string>(); d.items.forEach(i => i.order && ord.set(i.line, (ord.get(i.line) ?? '') + ' ' + i.order));
    return d.lines.filter(x => w.length ? w.every(s => `${x.name} ${x.ar ?? ''} ${x.batch} ${x.pid} ${x.spec ?? ''} ${ord.get(x.id) ?? ''}`.toLowerCase().includes(s)) : d.items.some(i => i.line === x.id)).sort((a, b) => b.batch.localeCompare(a.batch) || a.no - b.no); }, [d, q]);
  const where = (x: Line) => { const m = new Map<string, number>(); d.items.filter(i => i.line === x.id).forEach(i => m.set(i.phase, (m.get(i.phase) ?? 0) + 1)); return [...m].map(([p, n]) => `${p === 'shipping' ? t('Ready to ship') : phase(p)} ${n}`).join(' · ') || t('Shipped'); };
  return <div className={`split${l ? ' det' : ''}`}><div className="lcol list"><input type="search" placeholder={t('Search product, batch or order no.')} value={q} onChange={e => setQ(e.target.value)} />{list.slice(0, 80).map(x => <button key={x.id} type="button" className="item" aria-current={x.id === id} onClick={() => go('lines', { line: x.id })}><Thumb l={x} /><div><div className="t">{x.name}</div><div className="s">{x.batch} · L{x.no} · {where(x)}</div></div><b className="num">{x.qty}</b></button>)}{!list.length && <div className="empty">{t('Nothing here.')}</div>}</div>
    <div className="dcol">{l ? <Detail key={l.id} l={l} hit={hit} /> : <div className="empty">{t('Choose a line to see its pieces, orders and history.')}</div>}</div></div>;
}

function Detail({ l, hit }: { l: Line; hit?: number }) {
  const { d, t, phase, open, go, act, boxes } = useProd(), [f, setF] = useState<Full | null>(null), [err, setErr] = useState('');
  const get = useCallback(() => { read<Full>('line', { line: l.id }).then(setF, e => setErr(e.message)); }, [l.id]);
  useEffect(() => { get(); }, [get, d]);
  const live = d.items.filter(i => i.line === l.id), un = d.unchecked.filter(u => live.some(i => i.id === u.item)), draft = d.batches.find(b => b.id === l.batch)?.status === 'draft';
  const sheet = (i: Item) => open(<BoxSheet box={{ key: 'one', line: l, phase: i.phase, st: i.st, items: [i], queue: false }} />);
  const issues = d.issues.filter(i => i.line === l.id);
  return <div className="list" style={{ gap: 14 }}>
    <button className="link noprint" type="button" style={{ justifySelf: 'start' }} onClick={() => go('lines')}>← {t('All lines')}</button>
    <section className="panel"><div className="wimg"><Thumb l={l} lg /><div><h2>{l.name}</h2>{l.ar && l.ar !== l.name && <div dir="rtl">{l.ar}</div>}<div className="hint num">{l.batch} · L{l.no} · {l.pid}{l.spec ? ` · ${l.spec}` : ''}</div><LineTags l={l} />{draft && <span className="tag warn">{t('Draft: release the batch to start work')}</span>}</div></div>
      <div className="row"><b>{t('{n} pieces', { n: l.qty })}</b><span className="hint">{t('{n} shipped', { n: l.shipped })}{l.due ? ` · ${t('Due')} ${fdate(l.due)}` : ''}</span></div>{l.notes && <div className="hint" dir="auto">{l.notes}</div>}
      <div className="route">{l.route.map(p => { const n = live.filter(i => i.phase === p).length; return <div key={p} style={colorOf(p)}><b>{n || '·'}</b><small>{p === 'shipping' ? t('Ready to ship') : phase(p)}</small></div>; })}<div style={colorOf('shipping')}><b>{l.shipped || '·'}</b><small>{t('Shipped')}</small></div></div>
      <div className="row"><button className="btn sm" type="button" onClick={() => open(<EditLine l={l} />)}>{t('Edit')}</button><button className="btn sm" type="button" onClick={() => open(<Route l={l} />)}>{t('Phases')}</button><button className="btn sm" type="button" onClick={() => open(<Labels lines={[l]} />)}>{t('QR labels')}</button><button className="btn sm" type="button" onClick={() => open(<IssueSheet line={l} />)}>{t('Problem or note')}</button></div></section>
    {issues.map(i => <div key={i.id} className="item"><span className={`tag ${i.kind === 'blocker' ? 'bad' : 'acc'}`}>{t({ blocker: 'Blocker', action: 'Action', note: 'Note' }[i.kind] ?? 'Request')}</span><div className="t" dir="auto">{i.body}</div><Go cls="sm" on={() => act('issue_done', { ids: [i.id] }, t('Solved'))}>{t('Solved')}</Go></div>)}
    {boxes.filter(b => b.line.id === l.id && !draft).length > 0 && <section className="panel"><h3>{t('Where the pieces are')}</h3><div className="list">{boxes.filter(b => b.line.id === l.id && !draft).map(b => <button key={b.key} type="button" className="item" onClick={() => open(<BoxSheet box={b} />)}><Dot p={b.phase} /><div className="t">{b.phase === 'shipping' ? t('Ready to ship') : phase(b.phase)} <span className="hint">{b.phase === 'shipping' ? '' : t(b.queue ? 'Not started' : stName(b.st))}</span></div><b className="num">{b.items.length}</b></button>)}</div></section>}
    <section className="panel"><h3>{t('Pieces')}<span className="c">{f?.items.length ?? ''}</span></h3>{err && <div className="err">{err}</div>}
      <div className="tbl"><table><thead><tr><th>{t('Piece')}</th><th>{t('Order')}</th><th>{t('Phase')}</th><th /></tr></thead><tbody>{f?.items.map(i => { const it = live.find(x => x.id === i.id), u = un.filter(x => x.item === i.id); return <tr key={i.id} style={i.id === hit ? { background: 'var(--accent-soft)' } : undefined}><td className="num"><b>L{l.no}-{i.no}</b></td>
        <td>{i.order ? <span className="tag info">#{i.order}</span> : <span className="tag mute">{t('stock')}</span>} {i.locked && '🔒'}{it && <button type="button" className="link" onClick={() => open(<Order l={l} i={it} />)}>&nbsp;{t('Change')}</button>}</td>
        <td><Dot p={i.phase} /> {i.ship ? `${t('Shipped')} · ${i.ship}` : i.st === 'scrapped' ? t('Scrap') : i.phase === 'shipping' ? t('Ready to ship') : `${phase(i.phase)} · ${t(stName(i.st))}`}{i.parts && <div className="hint">{i.parts.map((p, k) => <div key={k}>/{p.no ?? k + 1} {p.name}: {phase(p.phase)}</div>)}</div>}{u.map(x => <div key={x.phase}><button type="button" className="tag warn" onClick={() => open(<Late i={it!} phase={x.phase} />)}>{phase(x.phase)}: {t('not checked')}</button></div>)}</td>
        <td className="n">{it && !draft && it.phase !== 'shipping' && <button type="button" className="btn sm" onClick={() => sheet(it)}>{t({ waiting: 'Start', ongoing: 'Finish', check: 'Check', hold: 'Hold' }[it.st as string] ?? 'Open')}</button>}</td></tr>; })}</tbody></table></div></section>
    <section className="panel"><h3>{t('History')}</h3><Log f={f} l={l} /></section>
  </div>;
}
function Log({ f, l }: { f: Full | null; l: Line }) {
  const { t, phase } = useProd(), [n, setN] = useState(10); if (!f) return <div className="hint">…</div>;
  return <><div className="list">{f.log.slice(0, n).map((g, i) => <div key={i} className="item">{g.phase ? <Dot p={g.phase} /> : <span className="tag info">#</span>}<div><div className="t">{g.no ? `L${l.no}-${g.no} · ` : ''}{g.phase ? `${phase(g.phase)} · ${t(g.what)}` : g.note}{Math.abs(g.qty) > 1 ? ` × ${g.qty}` : g.qty < 0 ? ` (${t('taken back')})` : ''}</div><div className="s" dir="auto">{[g.by, g.who, g.phase ? g.note : null].filter(Boolean).join(' · ')}</div></div><span className="hint num">{fdate(g.at)}</span></div>)}</div>{f.log.length > n && <button type="button" className="link" onClick={() => setN(200)}>{t('Show all {n}', { n: f.log.length })}</button>}</>;
}
function Late({ i, phase: p }: { i: Item; phase: string }) {
  const { t, act, open, phase, d } = useProd(), [r, setR] = useState('pass'), [c, setC] = useState('');
  return <Modal title={`${t('Quality check')} · ${phase(p)}`}><div className="hint">{t('This phase was finished and nobody checked it.')}</div><div className="seg">{[['pass', 'Pass'], ['rework', 'Rework'], ['scrap', 'Scrap']].map(([k, n]) => <button key={k} type="button" aria-pressed={r === k} onClick={() => setR(k)}>{t(n)}</button>)}</div>{r !== 'pass' && <label>{t('Defect cause (required)')}<select value={c} onChange={e => setC(e.target.value)}><option value="">{t('Choose…')}</option>{d.causes.map(x => <option key={x.id} value={x.id}>{t(x.name)}</option>)}</select></label>}
    <div className="row" style={{ justifyContent: 'flex-end' }}><Go off={r !== 'pass' && !c} on={async () => { if (await act(r, { items: [{ id: i.id, phase: i.phase, st: i.st }], phase: p, cause: c }, t('Saved'))) open(null); }}>{t('Save')}</Go></div></Modal>;
}
interface Wait { oi: number; order: number; placed: string; pid: string; name: string; qty: number; have: number; free: number }
/** Whose piece is it: give to a waiting order, back to stock, or shift one back. */
function Order({ l, i }: { l: Line; i: Item }) {
  const { t, d, act, open, phase } = useProd(), [w, setW] = useState<Wait[] | null>(null), [why, setWhy] = useState(''), [taker, setTaker] = useState(''), [lock, setLock] = useState(i.locked);
  useEffect(() => { read<Wait[]>('waiting').then(x => setW(x.filter(o => o.pid === l.pid)), () => setW([])); }, [l.pid]);
  const same = new Set(d.lines.filter(x => x.pid === l.pid && (x.spec ?? '') === (l.spec ?? '')).map(x => x.id)), behind = i.order && !i.locked ? d.items.filter(x => same.has(x.line) && x.id !== i.id && x.order && !x.locked) : [], ln = (x: Item) => d.lines.find(y => y.id === x.line)!;
  const save = async (a: string, p: Record<string, unknown>, m: string) => { if (await act(a, p, m)) open(null); };
  return <Modal title={`L${l.no}-${i.no} · ${i.order ? '#' + i.order : t('stock')}`}><div className="hint">{l.name} · {phase(i.phase)}</div>
    {i.order && <label className="chk"><input type="checkbox" checked={lock} onChange={async e => { const on = e.target.checked; if (await act('lock', { item: i.id, on }, t('Saved'))) setLock(on); }} />🔒 {t('Custom piece: stays with this order')}</label>}
    {!lock && <><label>{t('Reason')}{i.order ? ` (${t('required')})` : ''}<input dir="auto" value={why} onChange={e => setWhy(e.target.value)} placeholder={i.order ? t('e.g. the customer does not answer') : ''} /></label>
      {i.order && <Go cls="" off={!why.trim()} on={() => save('allocate', { item: i.id, oi: '', why }, t('Back to stock'))}>{t('Make it free for stock')}</Go>}
      {behind.length > 0 && <div className="panel"><h3>{t('Shift back')}</h3><div className="hint">{t('The order you choose takes this piece. This order and everyone between them move one piece back.')}</div><select value={taker} onChange={e => setTaker(e.target.value)} aria-label={t('Order')}><option value="">{t('Choose the order…')}</option>{behind.map(x => <option key={x.id} value={x.id}>#{x.order} · {ln(x).batch} L{ln(x).no}-{x.no} · {phase(x.phase)}</option>)}</select><Go cls="" off={!taker || !why.trim()} on={() => save('shift', { silent: i.id, taker, why }, t('Orders shifted'))}>{t('Shift')}</Go></div>}
      <div className="list"><label>{t('Orders waiting for this product')}</label>{w == null ? '…' : w.map(o => <div key={o.oi} className="item"><span className="tag info">#{o.order}</span><div className="s">{fdate(o.placed)} · {t('{a} of {b} have a piece', { a: o.have, b: o.qty })}</div><Go cls="sm" off={!!i.order && !why.trim()} on={() => save('allocate', { item: i.id, oi: o.oi, why }, t('Given to #{n}', { n: o.order }))}>{t('Give')}</Go></div>)}{w?.length === 0 && <span className="hint">{t('None.')}</span>}</div></>}
    {!i.parts && <Go cls="sm" on={() => save('follow_parts', { item: i.id }, t('Its parts are now followed one by one'))}>{t('Follow its parts one by one')}</Go>}</Modal>;
}
function EditLine({ l }: { l: Line }) {
  const { t, act, open } = useProd(), [q, setQ] = useState(l.qty), [pr, setPr] = useState<string>(l.priority), [due, setDue] = useState(l.due ?? ''), [why, setWhy] = useState(l.notes ?? ''), [rm, setRm] = useState<string | null>(null);
  return <Modal title={`${t('Edit')} · ${l.name}`}><div className="form2"><label>{t('Quantity')}<input type="number" inputMode="numeric" min={l.shipped} value={q} onChange={e => setQ(Number(e.target.value))} /></label><label>{t('Required by')}<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label></div>
    <div className="seg">{[['normal', 'Normal'], ['high', 'High'], ['extreme', 'Extreme']].map(([k, n]) => <button key={k} type="button" aria-pressed={pr === k} onClick={() => setPr(k)}>{t(n)}</button>)}</div><label>{t('Note (optional)')}<input dir="auto" value={why} onChange={e => setWhy(e.target.value)} /></label>
    <div className="row" style={{ justifyContent: 'flex-end' }}><Go off={!(q > 0)} on={async () => { if (await act('line_set', { line: l.id, qty: q, priority: pr, due, why }, t('Saved'))) open(null); }}>{t('Save')}</Go></div>
    <div className="sub">{rm == null ? <button type="button" className="link" style={{ color: 'var(--bad)' }} onClick={() => setRm('')}>{t('Remove this line…')}</button> : <><input dir="auto" placeholder={t('Reason (required)')} value={rm} onChange={e => setRm(e.target.value)} /><Go cls="danger" off={!rm.trim()} on={async () => { if (await act('line_remove', { line: l.id, why: rm }, t('Line removed'))) open(null); }}>{t('Remove')}</Go></>}</div></Modal>;
}
function Route({ l }: { l: Line }) {
  const { t, act, open, d, phase } = useProd(), [v, setV] = useState(l.route), opts = d.phases.filter(p => !['packing', 'shipping'].includes(p.code));
  return <Modal title={`${t('Phases')} · ${l.name}`}><div className="hint">{t('For this line only. Packing and shipping are always there.')}</div><div className="chips">{opts.map(p => <button key={p.code} type="button" className="chip" aria-pressed={v.includes(p.code)} onClick={() => setV(v.includes(p.code) ? v.filter(x => x !== p.code) : [...v, p.code])}><Dot p={p.code} />{phase(p.code)}</button>)}</div><div className="row" style={{ justifyContent: 'flex-end' }}><Go off={!v.some(x => opts.some(o => o.code === x))} on={async () => { if (await act('route', { line: l.id, phases: v.filter(x => opts.some(o => o.code === x)) }, t('Saved'))) open(null); }}>{t('Save')}</Go></div></Modal>;
}
/** One QR label per piece; a phone camera opens the piece in the ERP. */
export function Labels({ lines }: { lines: Line[] }) {
  const { t, d } = useProd(), [svg, setSvg] = useState<Record<number, string>>({}), items = useMemo(() => d.items.filter(i => lines.some(l => l.id === i.line)), [d, lines]);
  useEffect(() => { let on = true; Promise.all(items.map(async i => [i.id, await QRCode.toString(`${location.origin}/owner/production?code=${i.qr}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' })] as const)).then(x => { if (on) setSvg(Object.fromEntries(x)); }); return () => { on = false; }; }, [items]);
  const print = () => { const w = window.open('', '_blank'); if (!w) return; const el = document.querySelector('.pr .labels'); w.document.write(`<title>${t('QR labels')}</title><style>body{font-family:system-ui;margin:8mm}.labels{display:grid;grid-template-columns:repeat(3,1fr);gap:3mm}.label{border:1px solid #999;border-radius:2mm;padding:2mm;display:grid;grid-template-columns:24mm 1fr;gap:2mm;align-items:center;font-size:8.5pt;break-inside:avoid}.label svg{width:24mm;height:24mm}.label b{font-size:12pt;display:block}</style>${el?.outerHTML ?? ''}`); w.document.close(); w.focus(); setTimeout(() => w.print(), 200); };
  return <Modal title={`${t('QR labels')} · ${items.length}`}><div className="hint">{t('Scan a label with the phone camera to open that piece.')}</div><div className="row"><button className="btn pri" type="button" onClick={print} disabled={!Object.keys(svg).length}>{t('Print')}</button></div>
    <div className="labels">{items.map(i => { const l = lines.find(x => x.id === i.line)!; return <div key={i.id} className="label"><span dangerouslySetInnerHTML={{ __html: svg[i.id] ?? '' }} /><span><b>L{l.no}-{i.no}</b>{l.batch}<br />{l.name}{l.spec ? ` · ${l.spec}` : ''}{i.order && <><br />#{i.order}</>}</span></div>; })}</div></Modal>;
}
export { days };
