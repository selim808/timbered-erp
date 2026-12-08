'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import type { PipelineOrder, PipelineLineItem } from '@/app/api/pipeline/orders/route';
import PipelineOrderList, { PhaseGroup, Phase, fmtPrice, waPhone } from '@/components/shared/PipelineOrderCard';
import OrderDetailSheet from '@/components/shared/OrderDetailSheet';
import ProductPopup from '@/components/shared/ProductPopup';
import { getPhaseGroups, getPhases, onPhasesUpdated } from '@/lib/phaseCache';
import { PREDEFINED_PHASE_GROUPS, PREDEFINED_PHASES } from '@/data/phases';
import {
  readFeedCache, writeFeedCache, fetchFeedOrders, clearFeedCache,
  type OrdersFeed, type OrdersFeedResponse,
} from '@/lib/ordersFeedCache';

/** Phone digits without country code / trunk zero, so 010…, +2010… and 2010… all match. */
function phoneDigits(s: string): string {
  return s.replace(/\D/g, '').replace(/^(20|0)/, '');
}

/** Client-side match for the in-memory (active) tabs: number, name, phone, address, note, items. */
function matchesSearch(o: PipelineOrder, query: string): boolean {
  const words = query.toLowerCase().replace(/#/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [
    o.number, String(o.id), o.customerName, o.customerPhone, o.customerAddress,
    o.customerAddress2, o.customerCity, o.customerState, o.customerNote, o.cancelReason,
    ...o.lineItems.map(li => li.name),
  ].filter(Boolean).join(' ').toLowerCase();
  const phone = phoneDigits(o.customerPhone ?? '');
  return words.every(w => {
    if (hay.includes(w)) return true;
    const d = phoneDigits(w);
    return d.length >= 4 && phone.includes(d);
  });
}

const AFTER_SALES_GROUP = 'After-Sales';
const FOLLOWUP_PHASE    = 'Follow-up';
// Where a Follow-up order goes once its WhatsApp is confirmed sent.
const FOLLOWUP_SENT_PHASE = 'Follow-up Sent';
// Cancelled orders are a read-only feed, not a phase items get moved into, so
// the tab sits beside Follow-up without a row in the phases table.
const CANCELLED_TAB     = 'Cancelled';

// Short divider that fits a phone screen (box-drawing line)
const WA_SEPARATOR = '─────────';

// Follow-up asks a delivered customer for feedback; Cancelled tries to win the
// customer back, so each tab sends its own message.
type WaTemplate = 'feedback' | 'retention';

function arabicBlock(template: WaTemplate): string {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'صباح الخير يا فندم' : 'مساء الخير يا فندم';
  const body = template === 'feedback'
    ? 'حابين نعرف رأى حضرتك فى المنتج و الخدمة'
    : `لاحظنا إن طلب حضرتك اتلغى، و حابين نعرف السبب عشان نقدر نخدم حضرتك بشكل أفضل

لو حضرتك حابب نساعدك تختار قطعة تانية أو نظبط معاد تسليم يناسب حضرتك، إحنا تحت أمرك

و عندنا عرض خاص لحضرتك لو حبيت تكمل طلبك معانا`;
  return `${greeting}

${body}`;
}

const ENGLISH_BLOCKS: Record<WaTemplate, string> = {
  feedback: `Hello,

we would like to know your feedback on product and service`,
  retention: `Hello,

we noticed that your order was cancelled, and we would like to know the reason so we can serve you better.

If you would like us to help you pick another piece, or arrange a delivery date that suits you, we are here for you.

We also have a special offer for you if you would like to place your order again.`,
};

// Optional guarantee-certificate line appended to the Follow-up message.
const CERT_LINES = {
  ar: 'و دى شهادة ضمان المنتج لمدة 3 سنين:',
  en: 'Here is your 3-year guarantee certificate:',
};

function buildWaMessage(
  template: WaTemplate, arabic: boolean, english: boolean, certUrl?: string,
): string {
  const parts: string[] = [];
  if (arabic) parts.push(arabicBlock(template));
  if (english) parts.push(ENGLISH_BLOCKS[template]);
  if (certUrl && parts.length) {
    const lines: string[] = [];
    if (arabic) lines.push(CERT_LINES.ar);
    if (english) lines.push(CERT_LINES.en);
    parts.push([...lines, certUrl].join('\n'));
  }
  return parts.join(`\n${WA_SEPARATOR}\n`);
}

const WA_CERT_KEY = 'tg_wa_cert';

/** Public link to an order's guarantee certificate (see app/g/[code]). */
function certUrlFor(o: PipelineOrder): string | undefined {
  if (!o.warrantyCode) return undefined;
  const base = process.env.NEXT_PUBLIC_SITE_URL || window.location.origin;
  return `${base}/g/${o.warrantyCode}`;
}

export default function PhaseGroupPage() {
  const { id } = useParams<{ id: string }>();
  const [group, setGroup]             = useState<PhaseGroup | null>(null);
  const [orders, setOrders]           = useState<PipelineOrder[]>([]);
  const [activePhase, setActivePhase] = useState<string | null>(null);
  const [phaseGroups, setPhaseGroups] = useState<PhaseGroup[]>(PREDEFINED_PHASE_GROUPS);
  const [phases, setPhases]           = useState<Phase[]>(PREDEFINED_PHASES);
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState('');
  const [detailOrder, setDetailOrder]   = useState<PipelineOrder | null>(null);
  const [productPopup, setProductPopup] = useState<PipelineLineItem | null>(null);
  const [waOrder, setWaOrder]         = useState<PipelineOrder | null>(null);
  const [waArabic, setWaArabic]       = useState(true);
  const [waEnglish, setWaEnglish]     = useState(false);
  const [waMode, setWaMode]           = useState<'ar' | 'en' | 'other'>('ar');
  // Remembered per browser; the toggle only renders after mount, so no hydration mismatch.
  const [waCert, setWaCert]           = useState(() => {
    try { return typeof window === 'undefined' || localStorage.getItem(WA_CERT_KEY) !== '0'; } catch { return true; }
  });
  const [bulkMode, setBulkMode]       = useState(false);
  const [bulkPhase, setBulkPhase]     = useState('');
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [noteFilter, setNoteFilter]   = useState(false);
  const [toast, setToast]             = useState('');
  const [search, setSearch]           = useState('');
  const [query, setQuery]             = useState('');   // debounced copy of search
  const [reopeningIds, setReopeningIds] = useState<Set<number>>(new Set());
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Closed-order feeds (After-Sales → Follow-up = completed, Cancelled = cancelled)
  const [feedOrders, setFeedOrders]         = useState<PipelineOrder[]>([]);
  const [feedPage, setFeedPage]             = useState(1);
  const [feedTotalPages, setFeedTotalPages] = useState(1);
  const [feedTotals, setFeedTotals]         = useState<Partial<Record<OrdersFeed, number>>>({});
  const [feedLoading, setFeedLoading]       = useState(false);
  const [feedError, setFeedError]           = useState('');

  const isAfterSales = group?.name.toLowerCase() === AFTER_SALES_GROUP.toLowerCase();
  const feed: OrdersFeed | null =
    !isAfterSales                    ? null
      : activePhase === FOLLOWUP_PHASE ? 'completed'
      : activePhase === FOLLOWUP_SENT_PHASE ? 'followupSent'
      : activePhase === CANCELLED_TAB  ? 'cancelled'
      : null;
  const waTemplate: WaTemplate = feed === 'cancelled' ? 'retention' : 'feedback';
  // The certificate link only belongs on the Follow-up (completed orders) message.
  const certFor = (o: PipelineOrder) => (feed === 'completed' && waCert ? certUrlFor(o) : undefined);

  function toggleWaCert(on: boolean) {
    setWaCert(on);
    try { localStorage.setItem(WA_CERT_KEY, on ? '1' : '0'); } catch { /* storage blocked */ }
  }

  function showToast(msg: string) {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2500);
  }

  // WA button on a feed order. Ar/En go straight to WhatsApp; Other opens
  // the popup so the languages can be combined/customised.
  function handleWaClick(o: PipelineOrder) {
    if (waMode === 'other') {
      setWaArabic(true);
      setWaEnglish(false);
      setWaOrder(o);
      return;
    }
    if (!o.customerPhone) { showToast('No phone number'); return; }
    const msg = buildWaMessage(waTemplate, waMode === 'ar', waMode === 'en', certFor(o));
    const href = `https://wa.me/${waPhone(o.customerPhone)}?text=${encodeURIComponent(msg)}`;
    window.open(href, '_blank', 'noopener,noreferrer');
    askSent(o);
  }

  // ── "Sent?" after a Follow-up WhatsApp: confirmed → items move to Follow-up Sent ──
  const [waConfirm, setWaConfirm] = useState<PipelineOrder | null>(null);
  const [waMoving, setWaMoving] = useState(false);
  function askSent(o: PipelineOrder) {
    if (feed === 'completed') setWaConfirm(o);
  }
  async function confirmSent() {
    const o = waConfirm;
    if (!o) return;
    setWaMoving(true);
    let ok = true;
    for (const li of o.lineItems) {
      if (li.phase === FOLLOWUP_SENT_PHASE) continue;
      if (!(await handlePhaseChange(o.id, li.id, FOLLOWUP_SENT_PHASE))) ok = false;
    }
    setWaMoving(false);
    setWaConfirm(null);
    if (!ok) return; // handlePhaseChange already showed why
    setFeedOrders(os => os.filter(x => x.id !== o.id));
    setFeedTotals(t => ({
      ...t,
      completed: Math.max(0, (t.completed ?? 1) - 1),
      ...(t.followupSent != null ? { followupSent: t.followupSent + 1 } : {}),
    }));
    clearFeedCache('completed');
    clearFeedCache('followupSent');
    showToast(`#${o.number} → ${FOLLOWUP_SENT_PHASE}`);
  }

  // Swap in the live phase list once the background sync brings it (renamed group or phases included).
  useEffect(() => onPhasesUpdated((g, p) => {
    setPhaseGroups(g);
    setPhases(p);
    const fresh = g.find(x => x.id === id);
    if (fresh) setGroup(fresh);
  }), [id]);

  useEffect(() => {
    // Phases come from the predefined/cached snapshot — no network needed.
    const groups = getPhaseGroups();
    const phs    = getPhases();
    setPhaseGroups(groups);
    setPhases(phs);
    const g = groups.find(g => g.id === id);
    if (!g) { setError('Phase group not found'); setLoading(false); return; }
    setGroup(g);
    const first = phs.filter(p => p.phase_group_id === g.id)[0];
    // After-sales opens on its leading Follow-up tab.
    if (g.name.toLowerCase() === AFTER_SALES_GROUP.toLowerCase()) setActivePhase(FOLLOWUP_PHASE);
    else if (first) setActivePhase(first.name);

    // Only the orders actually require a live fetch.
    fetch('/api/pipeline/orders')
      .then(r => r.json())
      .then((ords) => {
        if (!Array.isArray(ords)) { setError(ords?.error ?? 'Failed to load orders'); return; }
        setOrders(ords);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [id]);

  // Tab badges for both feeds come from whatever is already cached, so the tab
  // the user hasn't opened yet still shows its count.
  useEffect(() => {
    if (!isAfterSales) return;
    const seeded: Partial<Record<OrdersFeed, number>> = {};
    (['completed', 'cancelled'] as OrdersFeed[]).forEach(f => {
      const c = readFeedCache(f, 1);
      if (c) seeded[f] = Number(c.data.total) || 0;
    });
    setFeedTotals(t => ({ ...seeded, ...t }));
  }, [isAfterSales]);

  // Debounce the search box so the feed search doesn't hit the server per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  // Reset to page 1 whenever the user switches feeds or changes the search
  useEffect(() => {
    if (feed) setFeedPage(1);
  }, [feed, query]);

  const [feedMatches, setFeedMatches] = useState<number | null>(null);

  const applyFeed = useCallback((f: OrdersFeed, d: OrdersFeedResponse, q = '') => {
    setFeedOrders(Array.isArray(d.orders) ? d.orders : []);
    setFeedTotalPages(Number(d.totalPages) || 1);
    // A search result's total is the match count, not the feed's size, so it
    // must not overwrite the tab badge.
    if (q) setFeedMatches(Number(d.total) || 0);
    else { setFeedMatches(null); setFeedTotals(t => ({ ...t, [f]: Number(d.total) || 0 })); }
  }, []);

  // Load one page of a feed. Serves the cached copy instantly and only hits the
  // network when the cache is missing/stale (>5h) or a refresh is forced.
  // A search (q) always goes to the server, over the whole feed, uncached.
  const loadFeed = useCallback((f: OrdersFeed, page: number, opts?: { force?: boolean; q?: string }) => {
    const force = opts?.force ?? false;
    const q = opts?.q ?? '';
    setFeedError('');

    if (q) {
      setFeedLoading(true);
      fetchFeedOrders(f, page, q)
        .then(d => applyFeed(f, d, q))
        .catch((e: Error) => setFeedError(e.message))
        .finally(() => setFeedLoading(false));
      return;
    }

    const cached = force ? null : readFeedCache(f, page);
    if (cached) {
      applyFeed(f, cached.data);
      setFeedLoading(false);
      if (!cached.stale) return;            // fresh enough — no network
      // Stale: quietly refresh in the background, keep showing cache.
      fetchFeedOrders(f, page)
        .then(d => { writeFeedCache(f, page, d); applyFeed(f, d); })
        .catch(() => {});
      return;
    }

    // No cache (or forced refresh): live fetch with the loading state.
    setFeedLoading(true);
    fetchFeedOrders(f, page)
      .then(d => { writeFeedCache(f, page, d); applyFeed(f, d); })
      .catch((e: Error) => setFeedError(e.message))
      .finally(() => setFeedLoading(false));
  }, [applyFeed]);

  function handleRefreshFeed() {
    if (feed) loadFeed(feed, feedPage, { force: true, q: query });
  }

  useEffect(() => {
    if (!feed) return;
    // Switching feeds leaves the previous feed's orders on screen for a beat;
    // clearing them keeps the two lists from bleeding into each other.
    setFeedOrders([]);
    loadFeed(feed, feedPage, { q: query });
  }, [feed, feedPage, query, loadFeed]);

  function reloadActiveOrders() {
    fetch('/api/pipeline/orders')
      .then(r => r.json())
      .then(ords => { if (Array.isArray(ords)) setOrders(ords); })
      .catch(() => {});
  }

  // Phase change works on both the active pipeline and the After-Sales feeds
  // (Follow-up / Cancelled), so update whichever list holds the item.
  async function handlePhaseChange(orderId: number, liId: number, phase: string): Promise<boolean> {
    const inFeed = !!feed && feedOrders.some(o => o.id === orderId);
    const source = inFeed ? feedOrders : orders;
    const setList = inFeed ? setFeedOrders : setOrders;
    const prev = source.find(o => o.id === orderId)?.lineItems.find(li => li.id === liId)?.phase ?? '';
    const setPhase = (p: string) => setList(os => os.map(o =>
      o.id !== orderId ? o : { ...o, lineItems: o.lineItems.map(li => li.id === liId ? { ...li, phase: p } : li) }
    ));
    if (!phase) return false;  // "— phase —" placeholder isn't a phase
    setPhase(phase);
    const res = await fetch(`/api/pipeline/orders/${orderId}/phase`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lineItemId: String(liId), phase }),
    });
    if (!res.ok) {
      setPhase(prev);
      const msg = (await res.json().catch(() => null))?.error;
      showToast(msg ? `Phase not saved: ${msg}` : 'Failed to save phase change');
      return false;
    }
    if (inFeed && feed) clearFeedCache(feed);  // cached pages hold the old phase
    return true;
  }

  // Mark a completed order as not completed: it leaves Follow-up and goes back
  // into the active pipeline.
  async function handleReopen(o: PipelineOrder) {
    const ok = window.confirm(
      `Mark order #${o.number} (${o.customerName}) as NOT completed?\n\n` +
      'It moves back to the active pipeline. On Shopify its fulfilment is cancelled ' +
      '(items become unfulfilled again) and the order is unarchived. The customer is not notified.'
    );
    if (!ok) return;
    setReopeningIds(s => new Set(s).add(o.id));
    try {
      const res = await fetch(`/api/pipeline/orders/${o.id}/reopen`, { method: 'POST' });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error ?? 'Failed to reopen order');
      setFeedOrders(os => os.filter(x => x.id !== o.id));
      setFeedTotals(t => ({ ...t, completed: Math.max(0, (t.completed ?? 1) - 1) }));
      clearFeedCache('completed');
      reloadActiveOrders();
      showToast(`#${o.number} moved back to the pipeline`);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setReopeningIds(s => { const n = new Set(s); n.delete(o.id); return n; });
    }
  }

  const groupPhases = useMemo(() =>
    group ? phases.filter(p => p.phase_group_id === group.id) : [],
    [group, phases]
  );

  const groupPhaseNames = useMemo(() => new Set(groupPhases.map(p => p.name)), [groupPhases]);

  // Tab strip: the group's own phases, plus the synthetic Follow-up (completed
  // orders) and Cancelled tabs on After-Sales. Follow-up is added only if the
  // group has no phase of that name.
  const tabs = useMemo(() => {
    const list = groupPhases.map(p => ({ key: p.id, name: p.name }));
    if (!isAfterSales) return list;
    // Follow-up and Cancelled are the most used, so they lead the row.
    const followup = list.find(t => t.name === FOLLOWUP_PHASE) ?? { key: 'tab-followup', name: FOLLOWUP_PHASE };
    return [
      followup,
      { key: 'tab-cancelled', name: CANCELLED_TAB },
      ...list.filter(t => t.name !== FOLLOWUP_PHASE),
    ];
  }, [groupPhases, isAfterSales]);

  // Count of line items per phase (for tab badges)
  const phaseItemCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (!group) return map;
    for (const o of orders)
      for (const li of o.lineItems)
        if (groupPhaseNames.has(li.phase))
          map.set(li.phase, (map.get(li.phase) ?? 0) + 1);
    return map;
  }, [orders, group, groupPhaseNames]);

  function tabCount(name: string): number {
    if (isAfterSales && name === FOLLOWUP_PHASE) return feedTotals.completed ?? 0;
    if (isAfterSales && name === CANCELLED_TAB)  return feedTotals.cancelled ?? 0;
    if (isAfterSales && name === FOLLOWUP_SENT_PHASE && feedTotals.followupSent != null) return feedTotals.followupSent;
    return phaseItemCounts.get(name) ?? 0;
  }

  async function handleBulkApply() {
    if (!bulkPhase || selectedItems.size === 0) return;
    const updates = Array.from(selectedItems).map(key => {
      const [orderId, liId] = key.split('-').map(Number);
      return { orderId, liId };
    });
    let saved = 0;
    for (const { orderId, liId } of updates) if (await handlePhaseChange(orderId, liId, bulkPhase)) saved++;
    setSelectedItems(new Set());
    showToast(saved === updates.length
      ? `Applied "${bulkPhase}" to ${saved} items`
      : `Applied "${bulkPhase}" to ${saved} of ${updates.length} items — ${updates.length - saved} failed`);
  }

  function toggleItem(key: string) {
    setSelectedItems(s => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });
  }
  function toggleGroup(keys: string[]) {
    setSelectedItems(s => {
      const allSel = keys.every(k => s.has(k));
      const n = new Set(s);
      if (allSel) keys.forEach(k => n.delete(k)); else keys.forEach(k => n.add(k));
      return n;
    });
  }

  // Orders that have at least one item in the active phase
  const visibleOrders = useMemo(() => {
    if (feed) {
      // Feeds are already searched server-side (across every page).
      return feedOrders.filter(o => !noteFilter || !!o.customerNote);
    }
    return orders
      .filter(o => o.lineItems.some(li => li.phase === activePhase))
      .filter(o => !noteFilter || !!o.customerNote)
      .filter(o => !query || matchesSearch(o, query));
  }, [feed, feedOrders, orders, activePhase, noteFilter, query]);

  const filterLineItems = useMemo(
    () => feed
      ? undefined
      : (_o: PipelineOrder, li: PipelineLineItem) => li.phase === activePhase,
    [feed, activePhase]
  );

  const totalItems = useMemo(() => {
    if (feed) return visibleOrders.reduce((s, o) => s + o.lineItems.length, 0);
    return visibleOrders.reduce((s, o) => s + o.lineItems.filter(li => li.phase === activePhase).length, 0);
  }, [feed, visibleOrders, activePhase]);

  const totalValue = useMemo(() => {
    if (feed) return visibleOrders.reduce((s, o) => s + o.total, 0);
    return visibleOrders.reduce(
      (s, o) => s + o.lineItems.filter(li => li.phase === activePhase).reduce((si, li) => si + li.total, 0),
      0
    );
  }, [feed, visibleOrders, activePhase]);

  if (loading) return <div className="pg-state">Loading…</div>;
  if (error)   return <div className="pg-state" style={{ color: '#e74c3c' }}>{error}</div>;
  if (!group)  return null;

  return (
    <>
      <style>{`
        .pg-state   { text-align:center; color:#aaa; padding:60px 20px; font-size:14px; }
        .pg-head    { position:sticky; top:64px; z-index:51; background:#fff; box-shadow:0 2px 6px rgba(0,0,0,.06); }
        .pg-sub-nav { display:flex; background:#fff; border-bottom:1px solid #e8ddd4; overflow-x:auto; }
        .pg-search  { display:flex; align-items:center; gap:6px; padding:6px 12px; background:#fff; border-bottom:1px solid #e8ddd4; }
        .pg-search input { flex:1; min-width:0; font-size:13px; border:1.5px solid #e8ddd4; border-radius:20px; padding:6px 12px; outline:none; color:#333; background:#fdfaf7; }
        .pg-search input:focus { border-color:#7A4610; background:#fff; }
        .pg-search-clear { font-size:12px; font-weight:700; color:#888; background:none; border:none; cursor:pointer; padding:4px 6px; }
        .pg-sub-nav::-webkit-scrollbar { display:none; }
        .pg-sub-btn { font-size:12px; font-weight:700; color:#aaa; background:none; border:none; border-bottom:2px solid transparent; padding:8px 16px; cursor:pointer; white-space:nowrap; flex-shrink:0; }
        .pg-sub-btn.active { color:#7A4610; border-bottom-color:#7A4610; }
        .pg-sub-refresh { margin-left:auto; font-size:11px; font-weight:700; color:#7A4610; background:#fef3e2; border:1px solid #e8ddd4; border-radius:20px; padding:4px 12px; cursor:pointer; white-space:nowrap; flex-shrink:0; }
        .pg-sub-refresh:hover:not(:disabled) { background:#7A4610; color:#fff; }
        .pg-sub-refresh:disabled { opacity:.6; cursor:default; }
        .pg-tab-cnt { margin-left:5px; font-size:10px; border-radius:10px; padding:1px 6px; font-weight:700; }
        .pg-badges  { display:flex; gap:8px; align-items:center; padding:7px 12px; background:#fff; border-bottom:1px solid #e8ddd4; }
        .pg-badge   { font-size:11px; font-weight:600; padding:2px 9px; border-radius:10px; }
        .pg-badge.brown { background:#fef3e2; color:#7A4610; }
        .pg-badge.green { background:#e8f5ee; color:#1a7a3c; }
        .pg-content { padding:8px 8px 80px; }
        .pg-empty   { text-align:center; color:#aaa; padding:40px 20px; font-size:13px; }
        .pg-sent { position:fixed; left:50%; bottom:76px; transform:translateX(-50%); width:min(440px, calc(100% - 24px)); z-index:450; background:#fff; border:1.5px solid #25D366; border-radius:14px; box-shadow:0 8px 28px rgba(0,0,0,.2); padding:12px 14px; }
        .pg-sent-q { font-size:13px; color:#1C1A17; margin-bottom:10px; }
        .pg-sent-btns { display:flex; gap:8px; justify-content:flex-end; }
        .pg-sent-no, .pg-sent-yes { border-radius:20px; padding:7px 14px; font:inherit; font-size:12px; font-weight:700; cursor:pointer; }
        .pg-sent-no { background:#fff; border:1px solid #E8D9C4; color:#7A6F65; }
        .pg-sent-yes { background:#25D366; border:1px solid #25D366; color:#fff; }
        .pg-sent-yes:disabled, .pg-sent-no:disabled { opacity:.6; cursor:default; }
        .pg-toast   { position:fixed; bottom:80px; left:50%; transform:translateX(-50%); background:#333; color:#fff; font-size:12px; font-weight:600; padding:8px 18px; border-radius:20px; z-index:500; pointer-events:none; white-space:nowrap; }
        .pg-toolbar { display:flex; align-items:center; gap:7px; padding:7px 12px; background:#fff; border-bottom:1px solid #e8ddd4; flex-wrap:wrap; }
        .pg-tb-label { font-size:10px; font-weight:700; color:#aaa; text-transform:uppercase; letter-spacing:.4px; white-space:nowrap; }
        .pg-toggle { position:relative; width:36px; height:20px; flex-shrink:0; }
        .pg-toggle input { opacity:0; width:0; height:0; }
        .pg-toggle-slider { position:absolute; inset:0; background:#ddd; border-radius:20px; cursor:pointer; transition:background .2s; }
        .pg-toggle input:checked + .pg-toggle-slider { background:#7A4610; }
        .pg-toggle-slider:before { content:''; position:absolute; width:14px; height:14px; left:3px; top:3px; background:#fff; border-radius:50%; transition:transform .2s; }
        .pg-toggle input:checked + .pg-toggle-slider:before { transform:translateX(16px); }
        .pg-wa-mode { display:flex; align-items:center; gap:8px; padding:2px 4px; }
        .pg-wa-radio { display:flex; align-items:center; gap:3px; font-size:11px; font-weight:700; color:#7A4610; cursor:pointer; }
        .pg-wa-radio input { width:14px; height:14px; accent-color:#25D366; cursor:pointer; }
        .pg-filter-btn { font-size:10px; font-weight:700; padding:3px 10px; border-radius:20px; border:1.5px solid #e8ddd4; background:#fff; color:#888; cursor:pointer; white-space:nowrap; }
        .pg-filter-btn.active { background:#7A4610; color:#fff; border-color:#7A4610; }
        .pg-bulk-sel { font-size:11px; border:1.5px solid #e8ddd4; border-radius:8px; padding:3px 4px; color:#555; max-width:110px; }
        .pg-bulk-apply { font-size:11px; font-weight:700; background:#7A4610; color:#fff; border:none; border-radius:8px; padding:4px 10px; cursor:pointer; white-space:nowrap; }
        .pg-bulk-apply:disabled { background:#ccc; cursor:default; }
        .pg-pager  { display:flex; align-items:center; justify-content:center; gap:10px; padding:14px 8px 4px; }
        .pg-pager-btn { font-size:11px; font-weight:700; padding:6px 14px; border-radius:20px; border:1.5px solid #7A4610; background:#fff; color:#7A4610; cursor:pointer; white-space:nowrap; }
        .pg-pager-btn:hover:not(:disabled) { background:#7A4610; color:#fff; }
        .pg-pager-btn:disabled { border-color:#e8ddd4; color:#ccc; cursor:default; }
        .pg-pager-info { font-size:11px; font-weight:600; color:#888; white-space:nowrap; }
        .wa-overlay { position:fixed; inset:0; background:rgba(0,0,0,.45); z-index:600; display:flex; align-items:center; justify-content:center; padding:20px; }
        .wa-modal { background:#fff; border-radius:14px; width:100%; max-width:340px; padding:16px; box-shadow:0 10px 40px rgba(0,0,0,.2); }
        .wa-head { display:flex; flex-direction:column; gap:2px; margin-bottom:12px; }
        .wa-title { font-size:14px; font-weight:700; color:#222; }
        .wa-cust { font-size:12px; color:#888; }
        .wa-opt { display:flex; align-items:center; gap:9px; padding:7px 4px; font-size:14px; font-weight:600; color:#333; cursor:pointer; }
        .wa-opt input { width:17px; height:17px; accent-color:#25D366; flex-shrink:0; cursor:pointer; }
        .wa-opt-sub { font-size:11px; font-weight:500; color:#aaa; }
        .wa-preview { margin:10px 0 14px; padding:10px 12px; background:#f6f3ef; border-radius:10px; font-size:12px; color:#444; line-height:1.5; white-space:pre-wrap; word-break:break-word; min-height:40px; }
        .wa-preview-empty { color:#bbb; font-style:italic; }
        .wa-actions { display:flex; gap:8px; }
        .wa-btn-cancel { flex:1; font-size:13px; font-weight:700; padding:9px; border-radius:10px; border:1.5px solid #e8ddd4; background:#fff; color:#888; cursor:pointer; }
        .wa-btn-send { flex:2; text-align:center; font-size:13px; font-weight:700; padding:9px; border-radius:10px; background:#25D366; color:#fff; text-decoration:none; cursor:pointer; }
        .wa-btn-send.disabled { background:#cde7d5; cursor:default; }
      `}</style>

      {/* Fixed header: tabs, stats, search and toolbar stay put while the list scrolls */}
      <div className="pg-head">
      {/* Phase tabs */}
      <div className="pg-sub-nav">
        {tabs.map(t => {
          const count  = tabCount(t.name);
          const active = activePhase === t.name;
          return (
            <button
              key={t.key}
              className={`pg-sub-btn${active ? ' active' : ''}`}
              onClick={() => setActivePhase(t.name)}
            >
              {t.name}
              {count > 0 && (
                <span
                  className="pg-tab-cnt"
                  style={{ background: active ? '#7A4610' : '#f0e8e0', color: active ? '#fff' : '#7A4610' }}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Stats bar */}
      <div className="pg-badges">
        <span className="pg-badge brown">{totalItems} items · {visibleOrders.length} orders</span>
        {totalValue > 0 && <span className="pg-badge green">{fmtPrice(totalValue)} EGP</span>}
        {feed && query && feedMatches != null && (
          <span className="pg-badge brown">{feedMatches} match{feedMatches === 1 ? '' : 'es'}</span>
        )}
      </div>

      {/* Search */}
      <div className="pg-search">
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={feed
            ? `Search all ${feed} orders — #, name, phone, item…`
            : 'Search orders — #, name, phone, item…'}
          aria-label="Search orders"
        />
        {search && (
          <button className="pg-search-clear" onClick={() => setSearch('')} aria-label="Clear search">✕</button>
        )}
      </div>

      {/* Toolbar */}
      <div className="pg-toolbar">
        <span className="pg-tb-label">Bulk</span>
        <label className="pg-toggle">
          <input type="checkbox" checked={bulkMode} onChange={e => { setBulkMode(e.target.checked); if (!e.target.checked) setSelectedItems(new Set()); }} />
          <span className="pg-toggle-slider" />
        </label>
        {bulkMode && (
          <>
            <select className="pg-bulk-sel" value={bulkPhase} onChange={e => setBulkPhase(e.target.value)}>
              <option value="">— phase —</option>
              {phaseGroups.map(g => (
                <optgroup key={g.id} label={g.name}>
                  {phases.filter(p => p.phase_group_id === g.id).map(p => (
                    <option key={p.id} value={p.name}>{p.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button className="pg-bulk-apply" disabled={!bulkPhase || selectedItems.size === 0} onClick={handleBulkApply}>
              Apply ({selectedItems.size})
            </button>
          </>
        )}
        {feed && (
          <div className="pg-wa-mode">
            <span className="pg-tb-label">WA</span>
            {([['ar', 'Ar'], ['en', 'En'], ['other', 'Other']] as const).map(([m, label]) => (
              <label key={m} className="pg-wa-radio">
                <input type="radio" name="waMode" checked={waMode === m} onChange={() => setWaMode(m)} />
                <span>{label}</span>
              </label>
            ))}
            {feed === 'completed' && (
              <label className="pg-wa-radio" title="Add the guarantee certificate link to the message">
                <input type="checkbox" checked={waCert} onChange={e => toggleWaCert(e.target.checked)} />
                <span>Certificate</span>
              </label>
            )}
          </div>
        )}
        <button className={`pg-filter-btn${noteFilter ? ' active' : ''}`} onClick={() => setNoteFilter(f => !f)}>
          📝 Notes
        </button>
        {/* In the toolbar, not the tab row, so it never scrolls off-screen on phones. */}
        {feed && (
          <button
            className="pg-sub-refresh"
            onClick={handleRefreshFeed}
            disabled={feedLoading}
            title={`Fetch latest ${feed} orders`}
          >
            {feedLoading ? '⏳' : '↻'} Refresh
          </button>
        )}
      </div>
      </div>

      {/* Order list */}
      <div className="pg-content">
        {feed && feedError ? (
          <div className="pg-empty" style={{ color: '#e74c3c' }}>{feedError}</div>
        ) : feed && feedLoading ? (
          <div className="pg-empty">{query ? `Searching ${feed} orders…` : `Loading ${feed} orders…`}</div>
        ) : visibleOrders.length === 0 ? (
          <div className="pg-empty">
            {query
              ? `No orders match “${query}”`
              : feed ? `No ${feed} orders` : 'No orders in this phase'}
          </div>
        ) : (
          <>
            <PipelineOrderList
              orders={visibleOrders}
              groups={phaseGroups}
              phases={phases}
              filterLineItems={filterLineItems}
              bulkMode={bulkMode}
              selectedItems={selectedItems}
              onToggleItem={toggleItem}
              onToggleGroup={toggleGroup}
              onPhaseChange={handlePhaseChange}
              onOpenDetail={o => setDetailOrder(o)}
              onImageClick={li => setProductPopup(li)}
              onWaClick={feed ? handleWaClick : undefined}
              onReopen={feed === 'completed' ? handleReopen : undefined}
              reopeningIds={reopeningIds}
            />
            {feed && feedTotalPages > 1 && (
              <div className="pg-pager">
                <button
                  className="pg-pager-btn"
                  disabled={feedPage <= 1 || feedLoading}
                  onClick={() => setFeedPage(p => Math.max(1, p - 1))}
                >
                  ← Newer
                </button>
                <span className="pg-pager-info">
                  Page {feedPage} of {feedTotalPages} · {query ? (feedMatches ?? 0) : (feedTotals[feed] ?? 0)} orders
                </span>
                <button
                  className="pg-pager-btn"
                  disabled={feedPage >= feedTotalPages || feedLoading}
                  onClick={() => setFeedPage(p => Math.min(feedTotalPages, p + 1))}
                >
                  Older →
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {detailOrder && (
        <OrderDetailSheet order={detailOrder} onClose={() => setDetailOrder(null)} />
      )}
      {productPopup && (
        <ProductPopup li={productPopup} orders={orders} onClose={() => setProductPopup(null)} />
      )}

      {waOrder && (() => {
        const msg = buildWaMessage(waTemplate, waArabic, waEnglish, certFor(waOrder));
        const canSend = msg.length > 0 && !!waOrder.customerPhone;
        const href = canSend
          ? `https://wa.me/${waPhone(waOrder.customerPhone!)}?text=${encodeURIComponent(msg)}`
          : '#';
        return (
          <div className="wa-overlay" onClick={() => setWaOrder(null)}>
            <div className="wa-modal" onClick={e => e.stopPropagation()}>
              <div className="wa-head">
                <span className="wa-title">
                  {waTemplate === 'retention' ? 'Retention message' : 'WhatsApp message'}
                </span>
                <span className="wa-cust">{waOrder.customerName}</span>
              </div>

              <label className="wa-opt">
                <input type="checkbox" checked={waArabic} onChange={e => setWaArabic(e.target.checked)} />
                <span>العربية <span className="wa-opt-sub">Arabic</span></span>
              </label>
              <label className="wa-opt">
                <input type="checkbox" checked={waEnglish} onChange={e => setWaEnglish(e.target.checked)} />
                <span>English</span>
              </label>
              {feed === 'completed' && (
                <label className="wa-opt">
                  <input type="checkbox" checked={waCert} onChange={e => toggleWaCert(e.target.checked)} />
                  <span>Guarantee certificate <span className="wa-opt-sub">link</span></span>
                </label>
              )}

              <div className="wa-preview">
                {msg
                  ? msg.split('\n').map((line, i) => <div key={i}>{line || ' '}</div>)
                  : <span className="wa-preview-empty">Select at least one language</span>}
              </div>

              <div className="wa-actions">
                <button className="wa-btn-cancel" onClick={() => setWaOrder(null)}>Cancel</button>
                <a
                  className={`wa-btn-send${canSend ? '' : ' disabled'}`}
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={e => { if (!canSend) { e.preventDefault(); return; } askSent(waOrder); setWaOrder(null); }}
                >
                  Open WhatsApp
                </a>
              </div>
            </div>
          </div>
        );
      })()}

      {waConfirm && (
        <div className="pg-sent">
          <div className="pg-sent-q">
            WhatsApp sent to <b>#{waConfirm.number}</b> {waConfirm.customerName}?
          </div>
          <div className="pg-sent-btns">
            <button className="pg-sent-no" onClick={() => setWaConfirm(null)} disabled={waMoving}>Not sent</button>
            <button className="pg-sent-yes" onClick={() => void confirmSent()} disabled={waMoving}>
              {waMoving ? 'Moving…' : `✓ Sent → ${FOLLOWUP_SENT_PHASE}`}
            </button>
          </div>
        </div>
      )}
      {toast && <div className="pg-toast">{toast}</div>}
    </>
  );
}
