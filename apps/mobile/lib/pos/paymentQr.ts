import { getApiBaseUrl, getApiHeaders } from '../api/config';

/**
 * Payment QR helpers shared by the order QR (after checkout) and the debt QR.
 *
 * - Order QR: transfer content is the server's order number (same as the web POS and what
 *   "Thông báo chuyển khoản" matches). Until the order has synced we hold the QR back; offline we
 *   fall back to the local order number, which is long enough not to collide.
 * - Debt QR: a server payment request ("Yêu cầu thanh toán"): ONI… code + public /pay link.
 */

export interface QrBank {
  bank_name: string;
  account_number: string;
  account_name?: string | null;
}

/** pending: waiting for the server order number · ready: server number · offline: local number */
export type QrPayloadStatus = 'pending' | 'ready' | 'offline';

export interface QrPayload {
  amount: number;
  orderNo: string;
  fund_id: string;
  /** Local order number the payload was opened with (to match the background sync result) */
  localOrderNo?: string;
  status?: QrPayloadStatus;
}

// Bank short code as VietQR expects it
export function getVietQRBankCode(bankName: string): string {
  const name = String(bankName || '').toUpperCase().replace(/[\s-]/g, '');
  if (name.includes('MBBANK') || name === 'MB') return 'MB';
  if (name.includes('VIETCOMBANK') || name === 'VCB') return 'VCB';
  if (name.includes('TECHCOMBANK') || name === 'TCB') return 'TCB';
  if (name.includes('BIDV')) return 'BIDV';
  if (name.includes('AGRIBANK') || name === 'VBA') return 'VBA';
  if (name.includes('VIETINBANK') || name === 'CTG' || name === 'ICB') return 'ICB';
  if (name.includes('ACB')) return 'ACB';
  if (name.includes('VPBANK') || name === 'VPB') return 'VPB';
  if (name.includes('TPBANK') || name === 'TPB') return 'TPB';
  if (name.includes('SACOMBANK') || name === 'STB') return 'STB';
  if (name.includes('HDBANK') || name === 'HDB') return 'HDB';
  if (name.includes('VIB')) return 'VIB';
  if (name.includes('SHB')) return 'SHB';
  if (name.includes('MSB')) return 'MSB';
  if (name.includes('OCB')) return 'OCB';
  if (name.includes('LIENVIET') || name.includes('LPBANK') || name === 'LPB') return 'LPB';
  if (name.includes('SEABANK') || name === 'SEAB') return 'SEAB';
  if (name.includes('EXIMBANK') || name === 'EIB') return 'EIB';
  return bankName;
}

/** Bank apps reject symbols in the transfer content */
export function cleanTransferContent(content: string): string {
  return String(content || '').replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
}

export function vietQrImageUrl(bank: QrBank, amount: number, content: string, template = 'compact2'): string {
  const q: string[] = [];
  if (amount > 0) q.push(`amount=${Math.round(amount)}`);
  const clean = cleanTransferContent(content);
  if (clean) q.push(`addInfo=${encodeURIComponent(clean)}`);
  if (bank.account_name) q.push(`accountName=${encodeURIComponent(bank.account_name)}`);
  return `https://img.vietqr.io/image/${getVietQRBankCode(bank.bank_name)}-${bank.account_number}-${template}.png?${q.join('&')}`;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Local order number for an order made on this device, e.g. HD-BL-K7Q2M9XA.
 * Time (base 32) + random, so two devices or two quick orders do not share a number
 * (the old 4-digit tail repeated every 10 seconds).
 */
export function makeLocalOrderNo(prefix: string): string {
  const time = Date.now().toString(32).toUpperCase().slice(-5);
  let rand = '';
  for (let i = 0; i < 3; i++) rand += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return `${prefix}-${time}${rand}`;
}

/**
 * The background sync of a just-paid order finished: show the server order number on the open QR
 * (or the local one when the sync failed). Only touches the payload opened for this order.
 */
export function settleQrPayload(
  setQrPayload: (updater: (p: any) => any) => void,
  localOrderNo: string,
  serverOrderNo: string | null | undefined,
) {
  setQrPayload((p: QrPayload | null) => {
    if (!p || p.localOrderNo !== localOrderNo || p.status !== 'pending') return p;
    const ok = !!serverOrderNo && serverOrderNo !== localOrderNo;
    return { ...p, orderNo: ok ? String(serverOrderNo) : p.orderNo, status: ok ? 'ready' : 'offline' };
  });
}

export function formatVnd(v: number): string {
  return `${Math.round(Number(v) || 0).toLocaleString('vi-VN')}đ`;
}

/** Text to send along with the QR (Zalo, Messenger, SMS...) */
export function transferMessage(input: {
  title: string;
  bank: QrBank;
  amount: number;
  content: string;
  link?: string | null;
}): string {
  const lines = [
    input.title,
    `Ngân hàng: ${getVietQRBankCode(input.bank.bank_name)}`,
    `Số tài khoản: ${input.bank.account_number}`,
    input.bank.account_name ? `Chủ tài khoản: ${String(input.bank.account_name).toUpperCase()}` : '',
    `Số tiền: ${formatVnd(input.amount)}`,
    `Nội dung chuyển khoản: ${cleanTransferContent(input.content)}`,
    input.link ? `Mở mã QR: ${input.link}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

// ── Debt QR (server payment request) ──

export interface PaymentRequestDTO {
  id: string;
  kind: 'order' | 'debt';
  code: string;
  order_no?: string | null;
  customer_name?: string | null;
  amount: string | number;
  paid_amount: string | number;
  status: string;
  share_token: string;
  expires_at: string;
}

export interface FundDTO extends QrBank {
  id: string;
  name: string;
  qr_template?: string;
}

/** What the customer transfers with (mirrors transferContentOf on the server) */
export function transferContentOf(r: { kind: string; code: string; order_no?: string | null }): string {
  return r.kind === 'order' && r.order_no ? r.order_no : r.code;
}

export function paymentShareUrl(shopId: string, shareToken: string): string {
  return `${getApiBaseUrl()}/pay/${shopId}/${shareToken}`;
}

export async function createDebtPaymentRequest(
  shopId: string,
  body: { customer_id: string; amount: number; fund_id?: string },
): Promise<{ request: PaymentRequestDTO; fund: FundDTO | null; reused: boolean }> {
  const headers = await getApiHeaders();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${getApiBaseUrl()}/api/shops/${shopId}/payment-requests`, {
      method: 'POST',
      headers: { ...(headers || {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'debt', ...body, share: true }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message =
        data?.code === 'no_bank_fund'
          ? 'Cửa hàng chưa có quỹ ngân hàng kèm số tài khoản để nhận chuyển khoản.'
          : res.status === 401
            ? 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
            : data?.error || 'Không tạo được mã QR thu nợ.';
      throw new Error(message);
    }
    return data;
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('Máy chủ phản hồi quá lâu, chưa tạo được mã QR. Bạn thử lại nhé.');
    if (e instanceof TypeError) throw new Error('Không kết nối được máy chủ. Mã QR thu nợ cần có mạng.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
