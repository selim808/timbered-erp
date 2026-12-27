/** WhatsApp message templates for the After-sales feeds and the order popup. */

// Short divider that fits a phone screen (box-drawing line)
const WA_SEPARATOR = '─────────';

// Follow-up asks a delivered customer for feedback; Cancelled tries to win the
// customer back, so each tab sends its own message.
export type WaTemplate = 'feedback' | 'retention';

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

export function buildWaMessage(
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

/** Public link to an order's guarantee certificate (see app/g/[code]). Browser only. */
export function certUrl(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const base = process.env.NEXT_PUBLIC_SITE_URL || window.location.origin;
  return `${base}/g/${code}`;
}
