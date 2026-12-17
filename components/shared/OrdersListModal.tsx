'use client';

import { useEffect, useState } from 'react';
import type { OrderRow } from '@/app/api/monthly/orders/route';
import type { PipelineOrder } from '@/app/api/pipeline/orders/route';
import OrderDetailSheet from '@/components/shared/OrderDetailSheet';

type Sort = 'newest' | 'oldest' | 'value';

/**
 * A list of orders fetched from `url` (an /api/monthly/orders query), each order
 * number opening the usual order popup. Same look as the Monthly section's list.
 */
export default function OrdersListModal({ title, url, onClose }: {
  title: string;
  url: string;
  onClose: () => void;
}) {
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [err, setErr] = useState('');
  const [sort, setSort] = useState<Sort>('value');

  const [detail, setDetail] = useState<PipelineOrder | null>(null);
  const [detailLoad, setDetailLoad] = useState<'idle' | 'loading' | 'error'>('idle');
  const [detailErr, setDetailErr] = useState('');

  useEffect(() => {
    fetch(url)
      .then(r => r.json())
      .then((data: OrderRow[] | { error: string }) => {
        if (!Array.isArray(data)) throw new Error(data.error);
        setOrders(data);
      })
      .catch((e: Error) => setErr(e.message));
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !detail && detailLoad === 'idle') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, detail, detailLoad]);

  function openDetail(id: number) {
    setDetail(null);
    setDetailLoad('loading');
    setDetailErr('');
    fetch(`/api/orders/${id}`)
      .then(r => r.json())
      .then((data: PipelineOrder | { error: string }) => {
        if ('error' in data) throw new Error(data.error);
        setDetail(data);
        setDetailLoad('idle');
      })
      .catch((e: Error) => { setDetailErr(e.message); setDetailLoad('error'); });
  }
  const closeDetail = () => { setDetail(null); setDetailLoad('idle'); };

  const sorted = orders ? [...orders].sort((a, b) =>
    sort === 'value' ? b.total - a.total
    : sort === 'oldest' ? (a.at ?? '').localeCompare(b.at ?? '')
    : (b.at ?? '').localeCompare(a.at ?? '')) : [];
  const total = orders?.reduce((s, o) => s + o.total, 0) ?? 0;

  const msg: React.CSSProperties = { padding: '24px 0', textAlign: 'center', fontSize: 13, color: '#7A6F65' };

  return (
    <>
      <style>{STYLES}</style>
      <div className="olm-overlay" onClick={onClose}>
        <div className="olm-modal" onClick={e => e.stopPropagation()}>
          <div className="olm-hdr">
            <div>
              <div className="olm-title">{title}</div>
              {orders && (
                <div className="olm-sub">
                  {orders.length} order{orders.length !== 1 ? 's' : ''} &nbsp;·&nbsp; Total: {Math.round(total).toLocaleString('en-GB')} EGP
                </div>
              )}
            </div>
            <button className="olm-close" onClick={onClose} aria-label="Close">×</button>
          </div>
          <div className="olm-body">
            {err ? <div style={{ ...msg, color: '#b0341e' }}>{err}</div>
              : !orders ? <div style={msg}>Loading orders…</div>
              : orders.length === 0 ? <div style={msg}>No orders found</div>
              : (
                <>
                  {orders.length > 1 && (
                    <div className="olm-sort">
                      <span>Sort</span>
                      {([['newest', 'Newest'], ['oldest', 'Oldest'], ['value', 'Highest value']] as const).map(([k, l]) => (
                        <button key={k} className={`olm-sort-btn${sort === k ? ' active' : ''}`} onClick={() => setSort(k)}>{l}</button>
                      ))}
                    </div>
                  )}
                  <table className="olm-tbl">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Customer</th>
                        <th className="right">Items</th>
                        <th className="right">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map(o => (
                        <tr key={o.id}>
                          <td><button className="olm-num-btn" onClick={() => openDetail(o.id)}>{o.number}</button></td>
                          <td style={{ color: '#555' }}>
                            {o.customer || '—'}
                            {o.at && (
                              <div style={{ fontSize: 10, color: '#9e9087' }}>
                                {new Date(o.at).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}
                              </div>
                            )}
                          </td>
                          <td className="right" style={{ color: '#888' }}>{o.items}</td>
                          <td className="right" style={{ fontWeight: 600 }}>{Math.round(o.total).toLocaleString('en-GB')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
          </div>
        </div>
      </div>

      {detail ? (
        <OrderDetailSheet order={detail} onBack={closeDetail} onClose={() => { closeDetail(); onClose(); }} />
      ) : detailLoad !== 'idle' && (
        <div className="olm-overlay" style={{ zIndex: 1100 }} onClick={closeDetail}>
          <div className="olm-modal" onClick={e => e.stopPropagation()} style={{ padding: 24, textAlign: 'center', fontSize: 13, maxWidth: 360 }}>
            {detailLoad === 'loading'
              ? <span style={{ color: '#7A6F65' }}>Loading order…</span>
              : <span style={{ color: '#b0341e' }}>{detailErr}</span>}
          </div>
        </div>
      )}
    </>
  );
}

const STYLES = `
.olm-overlay { position:fixed; inset:0; background:rgba(0,0,0,0.45); z-index:1000; display:flex; align-items:center; justify-content:center; padding:16px; }
.olm-modal { background:#fff; border-radius:16px; width:100%; max-width:580px; max-height:82vh; display:flex; flex-direction:column; box-shadow:0 8px 32px rgba(0,0,0,0.18); }
.olm-hdr { display:flex; align-items:center; justify-content:space-between; padding:14px 16px; border-bottom:1px solid #E8D9C4; flex-shrink:0; }
.olm-title { font-size:14px; font-weight:700; color:#2c3e50; }
.olm-sub { font-size:11px; color:#9e9087; margin-top:2px; }
.olm-close { border:none; background:none; font-size:22px; line-height:1; cursor:pointer; color:#aaa; padding:0 2px; }
.olm-close:hover { color:#555; }
.olm-body { overflow-y:auto; padding:10px 14px 14px; }
.olm-sort { display:flex; align-items:center; gap:6px; padding:0 0 8px; font-size:11px; color:#9e9087; }
.olm-sort-btn { border:1px solid #E8D9C4; background:#fff; border-radius:10px; padding:2px 9px; font:inherit; font-size:11px; font-weight:600; color:#7A6F65; cursor:pointer; }
.olm-sort-btn.active { border-color:#7A4610; color:#7A4610; background:#fef3e2; }
.olm-tbl { width:100%; border-collapse:collapse; font-size:12px; }
.olm-tbl th { font-size:10px; font-weight:700; color:#9e9087; text-transform:uppercase; letter-spacing:0.6px; padding:6px 8px; border-bottom:1px solid #E8D9C4; text-align:left; white-space:nowrap; }
.olm-tbl th.right, .olm-tbl .right { text-align:right; }
.olm-tbl td { padding:7px 8px; border-bottom:1px solid #f5f0ea; }
.olm-tbl tr:last-child td { border-bottom:none; }
.olm-tbl tr:hover td { background:#faf7f3; }
.olm-num-btn { background:none; border:none; padding:0; cursor:pointer; font-weight:700; color:#7A4610; font-size:12px; font-family:inherit; }
`;
