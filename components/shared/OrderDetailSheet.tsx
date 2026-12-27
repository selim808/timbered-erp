'use client';

import { useEffect, useState } from 'react';
import ItemJourney from './ItemJourney';
import { PhaseSelect, waPhone } from './PipelineOrderCard';
import { buildWaMessage, certUrl } from '@/lib/waMessages';
import { clearFeedCache } from '@/lib/ordersFeedCache';

// Tapping WA sends the follow-up (completed) or win-back (cancelled) message,
// so the order's items move to the matching After-sales phase.
const FOLLOWUP_SENT_PHASE = 'Follow-up Sent';
const RETENTION_SENT_PHASE = 'Retention Sent';
import type { PipelineOrder, PipelineLineItem } from '@/app/api/pipeline/orders/route';
import { getPhaseGroups, getPhases, onPhasesUpdated } from '@/lib/phaseCache';

export interface OrderSheetRow {
  o: PipelineOrder;
  item: PipelineLineItem;
}

interface Props {
  title?: string;
  rows?: OrderSheetRow[];
  order?: PipelineOrder;   // direct single-order mode — skips the list
  onClose: () => void;
  onBack?: () => void;
}

/** e.g. "04 Nov 2026, 14:05" in Cairo time. */
function fmtCancelTime(iso: string) {
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Africa/Cairo', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/**
 * WA link with the message that fits the order, as on the After-sales tabs:
 * cancelled → win-back (retention); completed → feedback + guarantee certificate link.
 */
function isCancelled(o: PipelineOrder) {
  return o.status === 'cancelled' || !!o.cancelledAt || o.cancelledDaysAgo != null;
}
function isCompleted(o: PipelineOrder) {
  return !isCancelled(o) && (o.status === 'completed' || !!o.warrantyCode);
}

function waHref(o: PipelineOrder): string {
  const base = `https://wa.me/${waPhone(o.customerPhone)}`;
  const cancelled = isCancelled(o);
  const completed = isCompleted(o);
  const msg = cancelled ? buildWaMessage('retention', true, false)
    : completed ? buildWaMessage('feedback', true, false, certUrl(o.warrantyCode))
    : '';
  return msg ? `${base}?text=${encodeURIComponent(msg)}` : base;
}

function statusStyle(s: string): { background: string; color: string } {
  if (s === 'completed')  return { background: '#e8f8f0', color: '#27ae60' };
  if (s === 'processing') return { background: '#e8f0fb', color: '#2563EB' };
  if (s === 'cancelled')  return { background: '#fde8e8', color: '#e74c3c' };
  if (s === 'pending')    return { background: '#fef3e2', color: '#B86E1A' };
  return { background: '#f0f0f0', color: '#888' };
}

function fmtPrice(n: number) {
  return n.toLocaleString('en-EG', { maximumFractionDigits: 0 });
}

export default function OrderDetailSheet({ title, rows, order, onClose, onBack }: Props) {
  const [detailOrderId, setDetailOrderId] = useState<number | null>(null);
  const [journeyItem, setJourneyItem] = useState<PipelineLineItem | null>(null);
  // Phase changes made here, by line item id (shown at once, saved in the background).
  const [phaseEdits, setPhaseEdits] = useState<Record<number, string>>({});
  const [savingItem, setSavingItem] = useState<number | null>(null);
  const [phaseError, setPhaseError] = useState('');
  const [phaseGroups, setPhaseGroups] = useState(getPhaseGroups);
  const [phaseList, setPhaseList] = useState(getPhases);

  useEffect(() => onPhasesUpdated((g, p) => { setPhaseGroups(g); setPhaseList(p); }), []);

  const isDirectMode = !!order;
  const detailOrder: PipelineOrder | null =
    order ?? (detailOrderId != null ? (rows?.find(r => r.o.id === detailOrderId)?.o ?? null) : null);

  // Phases only move while an order is open (processing / on hold).
  const canEditPhase = !!detailOrder && (!detailOrder.status || detailOrder.status === 'processing' || detailOrder.status === 'on-hold');

  async function changePhase(o: PipelineOrder, li: PipelineLineItem, phase: string) {
    if (!phase) return;
    const prev = phaseEdits[li.id] ?? li.phase ?? '';
    if (phase === prev) return;
    setPhaseEdits(e => ({ ...e, [li.id]: phase }));
    setSavingItem(li.id);
    setPhaseError('');
    try {
      const res = await fetch(`/api/pipeline/orders/${o.id}/phase`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lineItemId: String(li.id), phase }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Error ${res.status}`);
    } catch (e) {
      setPhaseEdits(ed => ({ ...ed, [li.id]: prev }));
      setPhaseError(`Couldn't move "${li.name}" — ${e instanceof Error ? e.message : 'save failed'}`);
    } finally {
      setSavingItem(null);
    }
  }

  // WA on a completed order → Follow-up Sent; on a cancelled one → Retention Sent.
  async function markWaSent(o: PipelineOrder) {
    const target = isCompleted(o) ? FOLLOWUP_SENT_PHASE : isCancelled(o) ? RETENTION_SENT_PHASE : null;
    if (!target) return;
    setPhaseError('');
    const failed: string[] = [];
    for (const li of o.lineItems) {
      const prev = phaseEdits[li.id] ?? li.phase ?? '';
      if (prev === target) continue;
      setPhaseEdits(e => ({ ...e, [li.id]: target }));
      try {
        const res = await fetch(`/api/pipeline/orders/${o.id}/phase`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lineItemId: String(li.id), phase: target }),
        });
        if (!res.ok) throw new Error();
      } catch {
        setPhaseEdits(e => ({ ...e, [li.id]: prev }));
        failed.push(li.name);
      }
    }
    if (failed.length) setPhaseError(`Couldn't mark as ${target}: ${failed.join(', ')}`);
    // The After-sales tabs keep cached pages; drop them so the order shows in its new tab.
    if (target === FOLLOWUP_SENT_PHASE) { clearFeedCache('completed'); clearFeedCache('followupSent'); }
    else clearFeedCache('cancelled');
  }

  const showBack = isDirectMode ? !!onBack : !!(detailOrder || onBack);
  const handleBack = isDirectMode
    ? () => onBack?.()
    : () => (detailOrder ? setDetailOrderId(null) : onBack?.());

  return (
    <>
      <style>{`
        .od-item-row { cursor:pointer; }
        .od-item-row:hover td { background:#FBF5EC; }
        .od-item-name { text-decoration:underline dotted; text-underline-offset:3px; }
        .od-table .poc-phase-sel { font-size:11px; border:1px solid #e8ddd4; border-radius:6px; padding:3px 4px; color:#555; background:#fff; max-width:150px; font-family:inherit; cursor:pointer; }
        .od-overlay { position:fixed; inset:0; background:rgba(0,0,0,.6); z-index:1100; display:flex; align-items:flex-start; justify-content:center; padding:20px; overflow-y:auto; }
        .od-box { background:#fff; border-radius:14px; width:100%; max-width:480px; overflow:hidden; margin:auto; }
        .od-header { background:#7A4610; color:#fff; padding:12px 16px; display:flex; align-items:center; gap:10px; }
        .od-title { font-size:13px; font-weight:700; flex:1; }
        .od-back { background:none; border:none; color:#fff; font-size:16px; font-weight:700; cursor:pointer; padding:0 4px; line-height:1; }
        .od-close { background:none; border:none; color:#fff; font-size:18px; cursor:pointer; padding:0 2px; }
        .od-body { max-height:70vh; overflow-y:auto; }
        .od-order-row { display:flex; align-items:center; gap:8px; padding:9px 16px; border-bottom:1px solid #f0e8e0; cursor:pointer; }
        .od-order-row:hover { background:#fdf8f4; }
        .od-order-row:last-child { border-bottom:none; }
        .od-order-num { font-size:11px; font-weight:700; color:#7A4610; flex-shrink:0; }
        .od-order-name { font-size:12px; flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .od-order-qty { font-size:11px; color:#888; flex-shrink:0; }
        .od-order-val { font-size:11px; font-weight:700; color:#7A4610; flex-shrink:0; }
        .od-order-days { font-size:10px; color:#bbb; flex-shrink:0; white-space:nowrap; }
        .od-order-phase { font-size:10px; color:#aaa; flex-shrink:0; max-width:90px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .od-section { padding:10px 16px; border-bottom:1px solid #f0e8e0; }
        .od-cancel { background:#fdf2f0; }
        .od-cancel-tbl { width:100%; border-collapse:collapse; font-size:13px; }
        .od-cancel-tbl th { text-align:left; width:70px; font-size:11px; font-weight:700; color:#9e9087; padding:3px 0; vertical-align:top; }
        .od-cancel-tbl td { padding:3px 0; color:#1C1A17; }
        .od-cancel-sub { color:#9e9087; font-size:12px; }
        .od-label { font-size:10px; color:#aaa; font-weight:700; text-transform:uppercase; letter-spacing:.4px; margin-bottom:4px; }
        .od-val { font-size:12px; color:#333; margin-bottom:2px; }
        .od-contact { display:flex; gap:8px; margin-top:6px; }
        .od-contact-btn { display:inline-flex; align-items:center; gap:4px; font-size:11px; font-weight:700; border-radius:20px; padding:4px 12px; text-decoration:none; border:none; cursor:pointer; flex-shrink:0; }
        .od-contact-btn.wa { background:#25D366; color:#fff; }
        .od-contact-btn.call { background:#f0e8e0; color:#7A4610; }
        .od-contact-btn.shopify { background:#5E8E3E; color:#fff; }
        .od-table { width:100%; border-collapse:collapse; font-size:11px; }
        .od-table th { text-align:left; color:#aaa; font-weight:700; font-size:10px; text-transform:uppercase; padding:4px 6px; border-bottom:1px solid #f0e8e0; }
        .od-table td { padding:5px 6px; border-bottom:1px solid #f8f4f0; vertical-align:top; }
        .od-table tr:last-child td { border-bottom:none; }
        .od-total { display:flex; justify-content:space-between; padding:10px 16px; background:#fef3e2; font-size:13px; font-weight:700; color:#7A4610; }
        .od-status { display:inline-block; font-size:10px; font-weight:700; text-transform:capitalize; border-radius:10px; padding:1px 8px; margin-right:6px; }
        .od-kv { display:flex; justify-content:space-between; gap:12px; font-size:12px; color:#333; padding:2px 0; }
        .od-kv span:first-child { color:#9e9087; }
        .od-empty { padding:20px; text-align:center; color:#aaa; font-size:13px; }
      `}</style>

      <div className="od-overlay" onClick={onClose}>
        <div className="od-box" onClick={e => e.stopPropagation()}>
          <div className="od-header">
            {showBack && <button className="od-back" onClick={handleBack}>←</button>}
            <span className="od-title">
              {detailOrder ? `${detailOrder.number} · ${detailOrder.customerName}` : (title ?? '')}
            </span>
            <button className="od-close" onClick={onClose}>✕</button>
          </div>

          {detailOrder ? (
            <div className="od-body">
              {(detailOrder.status || detailOrder.orderedAt) && (
                <div className="od-section">
                  {detailOrder.status && (
                    <span className="od-status" style={statusStyle(detailOrder.status)}>{detailOrder.status}</span>
                  )}
                  {detailOrder.orderedAt && <span className="od-val">Placed {fmtCancelTime(detailOrder.orderedAt)}</span>}
                  {detailOrder.completedAt && (
                    <div className="od-val" style={{ marginTop: 2 }}>Completed {fmtCancelTime(detailOrder.completedAt)}</div>
                  )}
                </div>
              )}
              <div className="od-section">
                <div className="od-label">Customer</div>
                <div className="od-val">{detailOrder.customerName}</div>
                {detailOrder.customerPhone && (
                  <>
                    <div className="od-val">{detailOrder.customerPhone}</div>
                    <div className="od-contact">
                      <a className="od-contact-btn wa"
                        href={waHref(detailOrder)}
                        onClick={() => void markWaSent(detailOrder)}
                        target="_blank" rel="noreferrer">WA</a>
                      <a className="od-contact-btn call"
                        href={`tel:${detailOrder.customerPhone.replace(/\D/g, '')}`}>Call</a>
                      {detailOrder.shopifyUrl && (
                        <a className="od-contact-btn shopify" href={detailOrder.shopifyUrl}
                          target="_blank" rel="noreferrer">Shopify</a>
                      )}
                    </div>
                  </>
                )}
                {detailOrder.customerAddress && (
                  <div className="od-val" style={{ marginTop: 4 }}>
                    {[detailOrder.customerAddress, detailOrder.customerAddress2, detailOrder.customerState]
                      .filter(Boolean).join(', ')}
                  </div>
                )}
                {detailOrder.email && <div className="od-val" style={{ color: '#888' }}>{detailOrder.email}</div>}
              </div>
              {(detailOrder.cancelledAt || detailOrder.cancelReason) && (
                <div className="od-section od-cancel">
                  <div className="od-label" style={{ color: '#c0392b' }}>Cancellation</div>
                  <table className="od-cancel-tbl">
                    <tbody>
                      {detailOrder.cancelledAt && (
                        <tr><th>Time</th><td>
                          {fmtCancelTime(detailOrder.cancelledAt)}
                          {detailOrder.daysToCancel != null && (
                            <span className="od-cancel-sub"> · {detailOrder.daysToCancel === 0 ? 'same day as ordered' : `${detailOrder.daysToCancel}d after ordering`}</span>
                          )}
                        </td></tr>
                      )}
                      <tr><th>Reason</th><td>{detailOrder.cancelReason || '—'}</td></tr>
                      <tr><th>Timing</th><td>{detailOrder.cancelTiming || '—'}</td></tr>
                      <tr><th>Impact</th><td>{detailOrder.cancelImpact || '—'}</td></tr>
                    </tbody>
                  </table>
                </div>
              )}
              {detailOrder.customerNote && (
                <div className="od-section">
                  <div className="od-label">Note</div>
                  <div className="od-val">{detailOrder.customerNote}</div>
                </div>
              )}
              <div className="od-section">
                <div className="od-label">Items</div>
                <table className="od-table">
                  <thead><tr><th>Item</th><th>Qty</th><th>Total</th><th>Phase</th></tr></thead>
                  <tbody>
                    {detailOrder.lineItems.map(li => (
                      <tr key={li.id} className="od-item-row" onClick={() => setJourneyItem(li)} title="Show this item's journey">
                        <td><span className="od-item-name">{li.name}</span></td>
                        <td>×{li.quantity}</td>
                        <td>{fmtPrice(li.total)}</td>
                        {canEditPhase ? (
                          <td onClick={e => e.stopPropagation()} style={{ opacity: savingItem === li.id ? 0.5 : 1 }}>
                            <PhaseSelect groups={phaseGroups} phases={phaseList}
                              value={phaseEdits[li.id] ?? li.phase ?? ''}
                              onChange={v => void changePhase(detailOrder, li, v)} />
                          </td>
                        ) : (
                          <td style={{ color: '#aaa', fontSize: 11 }}>{(phaseEdits[li.id] ?? li.phase) || '—'}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {phaseError && <div style={{ color: '#b0341e', fontSize: 12, marginTop: 6 }}>{phaseError}</div>}
              </div>
              {(detailOrder.paymentMethod || detailOrder.shippingTotal || detailOrder.discountTotal || detailOrder.fees?.length) ? (
                <div className="od-section">
                  <div className="od-label">Payment &amp; shipping</div>
                  {detailOrder.paymentMethod && <div className="od-kv"><span>Payment</span><span>{detailOrder.paymentMethod}</span></div>}
                  {!!detailOrder.shippingTotal && (
                    <div className="od-kv"><span>{detailOrder.shippingMethod || 'Shipping'}</span><span>{fmtPrice(detailOrder.shippingTotal)}</span></div>
                  )}
                  {(detailOrder.fees ?? []).map((f, i) => (
                    <div key={i} className="od-kv"><span>{f.name || 'Fee'}</span><span>{fmtPrice(f.total)}</span></div>
                  ))}
                  {!!detailOrder.discountTotal && (
                    <div className="od-kv"><span>Discount</span><span style={{ color: '#27ae60' }}>−{fmtPrice(detailOrder.discountTotal)}</span></div>
                  )}
                </div>
              ) : null}
              <div className="od-total">
                <span>Total</span><span>{fmtPrice(detailOrder.total)} EGP</span>
              </div>
            </div>
          ) : (
            <div className="od-body">
              {(rows ?? []).length === 0
                ? <div className="od-empty">No orders found</div>
                : (rows ?? []).map(({ o, item }) => (
                    <div key={o.id} className="od-order-row" onClick={() => setDetailOrderId(o.id)}>
                      <span className="od-order-num">{o.number}</span>
                      <span className="od-order-name">{o.customerName}</span>
                      <span className="od-order-qty">×{item.quantity}</span>
                      <span className="od-order-val">{fmtPrice(item.total)} EGP</span>
                      <span className="od-order-days">{o.daysOpen}d</span>
                      <span className="od-order-phase">{item.phase}</span>
                    </div>
                  ))
              }
            </div>
          )}
        </div>
      </div>
      {journeyItem && detailOrder && (
        <ItemJourney
          orderNumber={String(detailOrder.number || detailOrder.id)}
          item={journeyItem}
          onClose={() => setJourneyItem(null)}
        />
      )}
    </>
  );
}
