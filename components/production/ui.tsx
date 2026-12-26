'use client';

import { useMemo, useState } from 'react';
import { PHASE_COLOR, dueIn, itemsArg, thumb, useProd, type Box, type Item, type Line } from './core';

export function Thumb({ l, lg }: { l: { name: string; img: string | null }; lg?: boolean }) {
  const [bad, setBad] = useState(false), u = thumb(l.img, lg ? 240 : 96);
  // eslint-disable-next-line @next/next/no-img-element
  if (u && !bad) return <img className={`thumb${lg ? ' lg' : ''}`} src={u} alt="" loading="lazy" onError={() => setBad(true)} />;
  return <span className={`thumb${lg ? ' lg' : ''}`} aria-hidden="true">{(l.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 3).toUpperCase()}</span>;
}
export const Dot = ({ p }: { p: string }) => <span className="sdot" style={{ '--c': PHASE_COLOR[p] ?? '#7a6a59' } as React.CSSProperties} />;
export const colorOf = (p: string) => ({ '--c': PHASE_COLOR[p] ?? '#7a6a59' }) as React.CSSProperties;

export function LineTags({ l, xs }: { l: Line; xs?: Item[] }) {
  const { t, d } = useProd(), due = dueIn(l, d.today), bl = d.issues.some(i => i.line === l.id && i.kind === 'blocker'), o = xs?.filter(i => i.order).length ?? 0;
  return <span className="tags">
    {bl && <span className="tag bad">{t('Blocked')}</span>}
    {l.priority !== 'normal' && <span className={`tag ${l.priority === 'extreme' ? 'bad' : 'warn'}`}>{t(l.priority === 'extreme' ? 'Extreme' : 'High')}</span>}
    {due != null && due < 0 && <span className="tag bad">{t('{n}d late', { n: -due })}</span>}{due != null && due >= 0 && due <= 3 && <span className="tag warn">{t('due in {n}d', { n: due })}</span>}
    {xs && o > 0 && <span className="tag info">{t('{n} for orders', { n: o })}</span>}{xs && xs.length - o > 0 && <span className="tag mute">{t('{n} stock', { n: xs.length - o })}</span>}
  </span>;
}
export function Modal({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  const { open, t } = useProd();
  return <div className="modal" onMouseDown={e => { if (e.target === e.currentTarget) open(null); }}><div className="sheet" role="dialog" aria-modal="true">
    <div className="mhead"><h2>{title}</h2><button className="ibtn" type="button" onClick={() => open(null)} aria-label={t('Close')}>✕</button></div>{children}</div></div>;
}
export function Qty({ n, v, set }: { n: number; v: number; set: (v: number) => void }) {
  const c = (x: number) => set(Math.max(1, Math.min(n, x || 1)));
  return <div className="qstep"><button type="button" className="btn" onClick={() => c(v - 1)} aria-label="−">−</button><input type="number" inputMode="numeric" min={1} max={n} value={v} onChange={e => c(parseInt(e.target.value, 10))} /><button type="button" className="btn" onClick={() => c(v + 1)} aria-label="+">+</button></div>;
}
/** A button that waits for its save and cannot be tapped twice. */
export function Go({ on, children, cls = 'pri big', off }: { on: () => Promise<unknown>; children: React.ReactNode; cls?: string; off?: boolean }) {
  const [b, setB] = useState(false);
  return <button type="button" className={`btn ${cls}`} disabled={b || off} onClick={async () => { setB(true); try { await on(); } finally { setB(false); } }}>{b ? '…' : children}</button>;
}
const SECTION: Record<string, string> = { Assembly: 'assembly', Veneering: 'veneering', Painting: 'painting' };
export function Workers({ phase, v, set }: { phase: string; v: number[]; set: (v: number[]) => void }) {
  const { d, t, pname } = useProd(), [all, setAll] = useState(false);
  const crew = d.people.filter(p => !p.owner), mine = crew.filter(p => SECTION[p.section ?? ''] === phase || p.phases.includes(phase)), show = all || !mine.length ? crew : crew.filter(p => mine.includes(p) || v.includes(p.id));
  return <div className="list"><label>{t('Who? (optional)')}</label><div className="chips">{show.map(p => <button key={p.id} type="button" className="chip" aria-pressed={v.includes(p.id)} onClick={() => set(v.includes(p.id) ? v.filter(x => x !== p.id) : [...v, p.id])}>{pname(p.id)}</button>)}
    {!all && show.length < crew.length && <button type="button" className="chip" onClick={() => setAll(true)}>{t('Everyone…')}</button>}</div></div>;
}
export const stName = (st: string) => ({ waiting: 'Waiting', ongoing: 'In progress', check: 'To check', hold: 'Hold', done: 'Done' })[st] ?? st;

/** The popup of one box: start, finish, check, hold, send back. */
export function BoxSheet({ box, mode: m0 }: { box: Box; mode?: string }) {
  const { t, phase, act, open, go, d } = useProd(), { line: l, items, st } = box, n = items.length;
  const main = st === 'waiting' ? 'start' : st === 'ongoing' ? 'finish' : st === 'check' ? 'pass' : 'resume';
  const [mode, setMode] = useState(m0 ?? main), [q, setQ] = useState(n), [pick, setPick] = useState<number[] | null>(null), [who, setWho] = useState<number[]>(() => [...new Set(items.flatMap(i => i.who ?? []))].filter(x => d.people.some(p => p.id === x)));
  const [why, setWhy] = useState(''), [cause, setCause] = useState(''), needs = d.phases.find(p => p.code === box.phase)?.check;
  const at = l.route.indexOf(box.phase), before = l.route.slice(0, at + (st === 'waiting' ? 0 : 1)), after = l.route.slice(at + 1).filter(p => p !== 'shipping');
  const [to, setTo] = useState(''), dest = to || (mode === 'back' ? before.at(-1) : after[0]) || '';
  const xs = useMemo(() => pick ? items.filter(i => pick.includes(i.id)) : items.slice(0, q), [items, pick, q]), k = xs.length, next = l.route[at + 1];
  const bad = ['rework', 'scrap', 'back'].includes(mode), label: Record<string, string> = { start: 'Start {n}', finish: 'Finish {n}', pass: 'Pass {n}', resume: 'Resume {n}', rework: 'Rework {n}', scrap: 'Scrap {n}', hold: 'Hold {n}', back: 'Send back {n}', jump: 'Move {n}' };
  const save = async (withPass = false) => {
    const p: Record<string, unknown> = { items: itemsArg(xs), workers: ['start', 'finish', 'jump'].includes(mode) ? who : [], why, cause };
    if (mode === 'back' || mode === 'jump') p.phase = dest; if (withPass) p.pass = true;
    const undo = !withPass && (mode === 'start' || mode === 'finish') ? { phase: box.phase, what: mode === 'finish' && st === 'waiting' ? 'direct' : mode } : undefined;
    if (await act(mode, p, `${t(label[mode], { n: k })} · ${l.name}`, undo)) open(null);
  };
  if (box.phase === 'shipping') return <Modal title={l.name}><div className="row"><Thumb l={l} lg /><div>{t('{n} ready to ship', { n })}<div className="hint">{l.batch} · L{l.no}</div></div></div><div className="row"><button className="btn pri" type="button" onClick={() => { open(null); go('lists', { l: 'ship' }); }}>{t('Make a shipment')}</button><button className="btn" type="button" onClick={() => { open(null); go('lines', { line: l.id }); }}>{t('Open line')}</button></div></Modal>;
  return <Modal title={`${phase(box.phase)} · ${t(box.queue ? 'Not started' : stName(st))}`}>
    <div className="wimg"><Thumb l={l} lg /><div><b>{l.name}</b><div className="hint">{l.batch} · L{l.no}{l.spec ? ` · ${l.spec}` : ''} · {t('{a} of {b} pieces here', { a: n, b: l.qty })}</div><LineTags l={l} xs={items} /></div></div>
    {st === 'check' && ['pass', 'rework', 'scrap'].includes(mode) && <div className="seg">{['pass', 'rework', 'scrap'].map(x => <button key={x} type="button" aria-pressed={mode === x} onClick={() => setMode(x)}>{t({ pass: 'Pass', rework: 'Rework', scrap: 'Scrap' }[x]!)}</button>)}</div>}
    {(mode === 'back' || mode === 'jump') && <div className="list"><label>{t(mode === 'back' ? 'Back to' : 'Forward to')}</label><div className="chips">{(mode === 'back' ? before : after).map(p => <button key={p} type="button" className="chip" aria-pressed={dest === p} onClick={() => setTo(p)}><Dot p={p} />{phase(p)}{p === box.phase ? ` (${t('redo')})` : ''}</button>)}</div></div>}
    <div className="list"><label>{t('How many pieces?')}</label>{!pick && <Qty n={n} v={q} set={setQ} />}
      {n > 1 && !pick && <button type="button" className="link" onClick={() => setPick(items.slice(0, q).map(i => i.id))}>{t('Choose the exact pieces…')}</button>}
      {pick ? <div className="chips">{items.map(i => <button key={i.id} type="button" className="chip" aria-pressed={pick.includes(i.id)} onClick={() => setPick(pick.includes(i.id) ? pick.filter(x => x !== i.id) : [...pick, i.id])}>L{l.no}-{i.no}{i.order ? ` · #${i.order}` : ''}</button>)}</div>
        : xs.some(i => i.order) && <div className="hint">{t('Orders first:')} {xs.filter(i => i.order).map(i => '#' + i.order).join(', ')}</div>}</div>
    {bad && <label>{t('Defect cause (required)')}<select value={cause} onChange={e => setCause(e.target.value)}><option value="">{t('Choose…')}</option>{d.causes.map(c => <option key={c.id} value={c.id}>{t(c.name)}</option>)}</select></label>}
    {['start', 'finish', 'jump'].includes(mode) && <Workers phase={mode === 'jump' ? dest : box.phase} v={who} set={setWho} />}
    <label>{t(mode === 'hold' ? 'Reason (required)' : 'Note (optional)')}<input dir="auto" value={why} onChange={e => setWhy(e.target.value)} /></label>
    <div className="row" style={{ justifyContent: 'flex-end' }}>
      {mode === 'finish' && needs && <Go cls="big" on={() => save(true)} off={!k}>{t('Finish and pass the check')}</Go>}
      <Go on={() => save()} cls={bad ? 'pri big' : mode === 'pass' ? 'ok big' : 'pri big'} off={!k || (bad && !cause) || (mode === 'hold' && !why.trim())}>{t(label[mode], { n: k })}</Go></div>
    <div className="hint">{mode === 'finish' ? (needs ? t('Then it waits for the quality check.') : `→ ${phase(next ?? 'shipping')}`) : mode === 'pass' ? `→ ${next === 'shipping' ? t('Ready to ship') : phase(next ?? '')}` : mode === 'scrap' ? t('A scrapped piece loses its order; give the order another piece.') : ''}</div>
    <div className="sub">
      {mode !== main && <button className="link" type="button" onClick={() => setMode(main)}>← {t('Back')}</button>}
      {st === 'waiting' && mode !== 'finish' && <button className="link" type="button" onClick={() => setMode('finish')}>{t('Already finished? Finish directly')}</button>}
      {st !== 'hold' && mode !== 'hold' && <button className="link" type="button" onClick={() => setMode('hold')}>⏸ {t('Hold')}</button>}
      {before.length > 0 && st !== 'check' && st !== 'hold' && mode !== 'back' && <button className="link" type="button" onClick={() => { setTo(''); setMode('back'); }}>↩ {t('Send back / rework')}</button>}
      {after.length > 0 && (st === 'waiting' || st === 'ongoing') && mode !== 'jump' && <button className="link" type="button" onClick={() => { setTo(''); setMode('jump'); }}>{t('It is already further…')}</button>}
      <button className="link" type="button" onClick={() => { open(null); go('lines', { line: l.id }); }}>{t('Open line')}</button></div>
  </Modal>;
}
export function IssueSheet({ line }: { line?: Line }) {
  const { t, act, open, d, pname } = useProd(), [kind, setKind] = useState('blocker'), [why, setWhy] = useState(''), [to, setTo] = useState('');
  return <Modal title={t('Problem or note')}>{line && <div className="hint">{line.name} · {line.batch} L{line.no}</div>}
    <div className="seg">{[['blocker', 'Blocker'], ['action', 'Action'], ['note', 'Note']].map(([k, n]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{t(n)}</button>)}</div>
    <label>{t('What happened?')}<textarea rows={3} dir="auto" value={why} onChange={e => setWhy(e.target.value)} /></label>
    {kind === 'action' && <label>{t('Who should do it?')}<select value={to} onChange={e => setTo(e.target.value)}><option value="">{t('Anyone')}</option>{d.people.map(p => <option key={p.id} value={p.id}>{pname(p.id)}</option>)}</select></label>}
    <div className="row" style={{ justifyContent: 'flex-end' }}><Go off={!why.trim()} on={async () => { if (await act('issue_new', { line: line?.id ?? '', kind, why, to }, t('Saved'))) open(null); }}>{t('Save')}</Go></div></Modal>;
}
