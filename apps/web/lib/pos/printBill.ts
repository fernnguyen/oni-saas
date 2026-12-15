import type { LocalOrder, LocalOrderItem, LocalPayment } from '@/lib/localDb/schema'
import { BANKS } from '@/lib/constants/banks'
import { normalizePaymentMethod } from '@oni/core'

function getMethodLabel(method: string, isBilingual: boolean) {
  const norm = normalizePaymentMethod(method)
  const labels: Record<string, { vi: string, en: string }> = {
    cash: { vi: 'Tiền mặt', en: 'Cash' },
    card: { vi: 'Thẻ', en: 'Card' },
    bank_transfer: { vi: 'Chuyển khoản', en: 'Bank Transfer' },
    momo: { vi: 'MoMo', en: 'MoMo' },
    vnpay: { vi: 'VNPay', en: 'VNPay' },
    zalopay: { vi: 'ZaloPay', en: 'ZaloPay' },
    debt: { vi: 'Ghi nợ', en: 'Debt' },
  }
  const entry = labels[norm]
  if (!entry) return method
  return isBilingual ? `${entry.vi} / ${entry.en}` : entry.vi
}

function translateProductName(name: string, isBilingual: boolean) {
  if (!isBilingual) return name
  if (name.includes('Tiền phòng (Qua đêm)')) return 'Tiền phòng (Qua đêm) / Room Charge (Overnight)'
  if (name.includes('Tiền giờ sử dụng')) {
    const match = name.match(/\(([^)]+)\)/)
    const duration = match ? match[1] : ''
    const enDuration = duration
      .replace(/phút/g, 'm')
      .replace(/p/g, 'm')
      .replace(/giờ/g, 'h')
      .replace(/g/g, 'h')
      .replace(/ngày/g, 'd')
    return duration 
      ? `Tiền giờ sử dụng (${duration}) / Hourly Charge (${enDuration})`
      : 'Tiền giờ sử dụng / Hourly Charge'
  }
  if (name.includes('Tiền phòng')) return name + ' / Room Charge'
  if (name.includes('Tiền bàn')) return name + ' / Table Charge'
  return name
}

function fmtVND(amount: number) {
  return amount.toLocaleString('vi-VN') + 'đ'
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function fmtTimeSpan(checkInIso: string, checkOutIso?: string) {
  const inDate = new Date(checkInIso)
  const inTimeStr = inDate.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  const day = String(inDate.getDate()).padStart(2, '0')
  const month = String(inDate.getMonth() + 1).padStart(2, '0')
  const inDateStr = `${day}/${month}`
  
  if (!checkOutIso) {
    return { in: inTimeStr, out: '' }
  }
  
  const outDate = new Date(checkOutIso)
  const outTimeStr = outDate.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  const outDay = String(outDate.getDate()).padStart(2, '0')
  const outMonth = String(outDate.getMonth() + 1).padStart(2, '0')
  const outDateStr = `${outDay}/${outMonth}`
  
  if (inDateStr === outDateStr && inDate.getFullYear() === outDate.getFullYear()) {
    return { in: inTimeStr, out: outTimeStr }
  } else {
    return { in: `${inTimeStr} ${inDateStr}`, out: `${outTimeStr} ${outDateStr}` }
  }
}

export async function printBill({
  order,
  items,
  payments,
  shopName,
  settings,
  printCount = 1,
  shopId,
  receiptType = 'sale',
}: {
  order: LocalOrder | Record<string, any>
  items: LocalOrderItem[] | Record<string, any>[]
  payments: LocalPayment[] | Record<string, any>[]
  shopName: string
  settings?: any
  printCount?: number
  shopId?: string
  receiptType?: 'sale' | 'temporary'
}) {
  let currentSettings = settings
  if (!currentSettings && shopId) {
    try {
      const res = await fetch(`/api/shops/${shopId}/settings`)
      if (res.ok) currentSettings = await res.json()
    } catch (e) {
      console.error('Failed to fetch settings for printBill', e)
    }
  }

  // Support both LocalOrder and Server Order structures
  // Server orders often keep the number in id (ORD-E007393D-10223) with order_no empty
  const orderNo = (order as any).order_no || (order as any).server_id || (order as any).order_id ||
    (!(order as any).local_id ? (order as any).id : '')
  const baseId = (order as any).local_id || ''
  const shortId = baseId.slice(-8).toUpperCase()
  const displayOrderCode = orderNo ? orderNo : `LORD-${shortId}`
  
  const createdDate = order.created_at || new Date().toISOString()
  const subtotal = Number(order.subtotal || 0)
  const discount = Number(order.discount_amount || 0)
  const tax = Number((order as any).tax_amount || 0)
  const total = Number(order.total_amount || 0)
  const customerName = order.customer_name
  
  let orderMeta: any = {}
  try {
    orderMeta = typeof (order as any).metadata === 'string' ? JSON.parse((order as any).metadata) : ((order as any).metadata || {})
  } catch {}

  const customerPhone = orderMeta?.customer_phone || (order as any).customer_phone || ''
  const customerAddress = orderMeta?.customer_address || (order as any).customer_address || ''
  const displayCustomerName = customerName 
    ? (customerPhone ? `${customerName} (${customerPhone})` : customerName)
    : ''

  const isBilingual = !!currentSettings?.print_bilingual
  const isTemporaryReceipt = receiptType === 'temporary'
  const billTitle = isTemporaryReceipt
    ? (isBilingual ? 'PHIẾU TẠM TÍNH<br/><span style="font-size:10px;font-weight:normal;text-transform:uppercase;color:#000">PROVISIONAL BILL</span>' : 'PHIẾU TẠM TÍNH')
    : (isBilingual ? 'HOÁ ĐƠN BÁN HÀNG<br/><span style="font-size:10px;font-weight:normal;text-transform:uppercase;color:#000">SALES RECEIPT</span>' : 'HOÁ ĐƠN BÁN HÀNG')
  const reprintHtml = !isTemporaryReceipt && printCount > 1
    ? (isBilingual 
        ? `<p class="sub" style="font-style: italic; margin-top: 2px;">(In lại lần ${printCount - 1} / Duplicate #${printCount - 1})</p>`
        : `<p class="sub" style="font-style: italic; margin-top: 2px;">(In lại lần ${printCount - 1})</p>`)
    : ''
  
  const taxIdHtml = currentSettings?.tax_id ? `<p class="sub">${isBilingual ? 'MST / Tax ID' : 'MST'}: ${currentSettings.tax_id}</p>` : ''
  const addressHtml = currentSettings?.address ? `<p class="sub">${currentSettings.address}</p>` : ''
  const phoneHtml = currentSettings?.phone ? `<p class="sub">Hotline: ${currentSettings.phone}</p>` : ''
  
  let qrHtml = ''
  
  // QR to pay what the order still owes. Invoices travel with the goods (delivery, debt), so the QR
  // carries the order number as transfer content: SePay and the owner's iPhone match on it and post the
  // money to the order. A fully paid order prints no QR, so nobody pays twice.
  // Method values carry the branch ("debt-<branchId>", "bank_transfer-<branchId>"): compare normalised codes
  const bankTransferPayment = (payments || []).find((p) => normalizePaymentMethod(String(p.method || '')) === 'bank_transfer')
  const status = String((order as any).status || '').toLowerCase()
  const serverDebt = (order as any).debt_amount
  const debtFromPayments = (payments || [])
    .filter((p) => normalizePaymentMethod(String(p.method || '')) === 'debt')
    .reduce((sum, p) => sum + Math.max(0, Number(p.amount) || 0), 0)
  const owed = serverDebt !== undefined && serverDebt !== null && String(serverDebt) !== ''
    ? Math.max(0, Number(serverDebt) || 0, debtFromPayments)
    : debtFromPayments
  const transferPending = !!bankTransferPayment && !['completed', 'paid'].includes(status)
  const depositForQr = Number(orderMeta?.deposit_amount || 0)

  let qrAmount = 0
  if (isTemporaryReceipt) qrAmount = Math.max(0, total - depositForQr)
  else if (owed > 0) qrAmount = owed
  else if (transferPending) qrAmount = Number(bankTransferPayment?.amount || 0) || total
  // Not synced yet: LORD-<last 8 of the POS id>. The server keeps that id (orders.reference_no), so
  // SePay / the iPhone find the order once it is synced.
  const transferContent = orderNo || (shortId ? `LORD-${shortId}` : '')

  let activeBankCode = ''
  let activeBankAccountNumber = ''
  let activeBankAccountName = ''
  let activeQrTemplate = 'qr_only'

  if (qrAmount > 0) {
    // The QR is generated from the bank fund in the cash book; shop settings are only a fallback
    const resolvedFundId = bankTransferPayment?.fund_id || orderMeta?.fund_id
    let fundInfo: any = null
    if (shopId) {
      try {
        const res = await fetch(`/api/shops/${shopId}/payment-funds?active=TRUE`)
        if (res.ok) {
          const json = await res.json()
          const funds = json.data || []
          if (resolvedFundId) fundInfo = funds.find((f: any) => f.id === resolvedFundId)
          if (!fundInfo?.account_number) {
            fundInfo = funds.find((f: any) => (f.method === 'bank_transfer' || f.type === 'bank') && f.is_default === 'TRUE' && f.account_number) ||
                       funds.find((f: any) => (f.method === 'bank_transfer' || f.type === 'bank') && f.account_number)
          }
        }
      } catch (e) {
        console.error('Failed to fetch payment funds for printBill', e)
      }
    }
    if (fundInfo?.account_number && fundInfo?.bank_name) {
      activeBankCode = fundInfo.bank_name
      activeBankAccountNumber = fundInfo.account_number
      activeBankAccountName = fundInfo.account_name || ''
      activeQrTemplate = fundInfo.qr_template || 'qr_only'
    } else {
      activeBankCode = currentSettings?.bank_code || ''
      activeBankAccountNumber = currentSettings?.bank_account_number || ''
      activeBankAccountName = currentSettings?.bank_account_name || ''
      activeQrTemplate = currentSettings?.qr_template || 'qr_only'
    }
  }

  const qrCaption = `<div style="margin-top: 4px; font-size: 12px; line-height: 1.4;">
          <p>${isBilingual ? 'Nội dung CK / Transfer note' : 'Nội dung CK'}: <b>${transferContent}</b></p>
          <p>${isBilingual ? 'Số tiền / Amount' : 'Số tiền'}: <b>${fmtVND(qrAmount)}</b>${!isTemporaryReceipt && owed > 0 ? (isBilingual ? ' (còn nợ lúc in / due at print time)' : ' (còn nợ lúc in)') : ''}</p>
        </div>`

  if (qrAmount > 0 && transferContent && activeBankCode && activeBankAccountNumber && activeQrTemplate) {
    const qrUrl = `https://img.vietqr.io/image/${activeBankCode}-${activeBankAccountNumber}-${activeQrTemplate}.png?amount=${qrAmount}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(activeBankAccountName)}`
    
    if (activeQrTemplate === 'qr_only') {
      const bank = BANKS.find(b => b.code.toUpperCase() === activeBankCode.toUpperCase() || b.shortName.toUpperCase() === activeBankCode.toUpperCase())
      const resolvedBankName = bank ? `${bank.shortName} (${bank.code})` : activeBankCode
      
      qrHtml = `<div class="sep"></div>
      <div style="text-align:center; margin-top: 10px;">
        <p style="font-weight:bold; margin-bottom: 4px;">${isBilingual ? 'Quét QR để thanh toán / Scan to pay' : 'Quét QR để thanh toán'}</p>
        <img src="${qrUrl}" style="width: 100%; max-width: 100px; margin: 0 auto;" />
        <div style="margin-top: 6px; font-size: 12px; line-height: 1.4;">
          <p>Ngân hàng: ${resolvedBankName}</p>
          <p>STK: ${activeBankAccountNumber}</p>
          <p style="font-weight:bold; text-transform:uppercase;">${activeBankAccountName}</p>
        </div>
        ${qrCaption}
      </div>`
    } else {
      qrHtml = `<div class="sep"></div>
      <div style="text-align:center; margin-top: 10px;">
        <p style="font-weight:bold; margin-bottom: 4px;">${isBilingual ? 'Quét QR để thanh toán / Scan to pay' : 'Quét QR để thanh toán'}</p>
        <img src="${qrUrl}" style="width: 100%; max-width: 160px; margin: 0 auto;" />
        ${qrCaption}
      </div>`
    }
  }
  
  const wifiHtml = currentSettings?.wifi_info ? `<p style="text-align:center;">Wi-Fi: ${currentSettings.wifi_info}</p>` : ''
  const showBrandAttribution = currentSettings?.show_brand_attribution !== false
  const customFooter = currentSettings?.receipt_footer 
    ? `<p class="footer">${currentSettings.receipt_footer}</p>` 
    : `<p class="footer">${isBilingual ? 'Cảm ơn quý khách! / Thank you!' : 'Cảm ơn quý khách!'}</p>`
  const attributionHtml = showBrandAttribution
    ? `<br/><br/><div class="sep"></div><p class="sub" style="font-size: 11px; margin-top: 6px;">Hệ thống quản lý bán hàng <b>ONI.vn</b></p>`
    : ''
  const footerHtml = `${customFooter}${attributionHtml}`

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<title>Hoá đơn #${shortId}</title>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body { 
  font-family: Arial, Helvetica, sans-serif;
  font-size: 12px; 
  font-weight: bold;
  -webkit-font-smoothing: none;
  width: 72mm; 
  margin: 0 auto;
  padding: 4px; 
  color: #000; 
  line-height: 1.3;
}
img { 
  max-width: 100%; 
  filter: grayscale(100%) contrast(1000%); 
}
h1 { font-size: 16px; text-align: center; font-weight: bold; margin-bottom: 4px; }
h2 { font-size: 18px; text-align: center; font-weight: bold; margin-top: 8px; margin-bottom: 6px; }
.sub { font-size: 12px; text-align: center; color: #000; margin-bottom: 2px; }
.sep { border-top: 1px dashed #000; margin: 8px 0; }
table { width: 100%; border-collapse: collapse; }
td { padding: 2px 0; vertical-align: top; }
.r { text-align: right; }
.c { text-align: center; }
.pl { padding-left: 4px; }
.bold { font-weight: bold; }
.total-row td { font-size: 14px; font-weight: bold; padding-top: 4px; }
.footer { text-align: center; font-size: 11px; margin-top: 6px; }
@media print {
  @page { margin: 0; size: 80mm auto; }
  body {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
}
</style>
</head>
<body>
<h1>${shopName}</h1>
${addressHtml}
${phoneHtml}
${taxIdHtml}
<h2>${billTitle}</h2>
${reprintHtml}
<p class="sub">${isBilingual ? 'Ngày / Date: ' + fmtDate(createdDate) : fmtDate(createdDate)}</p>
<p class="sub">${isBilingual ? 'Mã đơn / Order No: ' + displayOrderCode : 'Mã đơn: ' + displayOrderCode}</p>
<div class="sep"></div>
${(() => {
  const timeSpan = orderMeta?.check_in ? fmtTimeSpan(orderMeta.check_in, orderMeta.check_out) : null;
  const walkInText = isBilingual ? 'Khách lẻ / Walk-in' : 'Khách lẻ'
  const customerLabel = isBilingual ? 'Khách / Cust' : 'Khách'
  const checkInLabel = isBilingual ? 'Vào / In' : 'Vào'
  const checkOutLabel = isBilingual ? 'Ra / Out' : 'Ra'

  return `<table style="margin-bottom: 4px; width: 100%;">
  <tr>
    <td style="width: 100%; padding-bottom: 2px;">${customerLabel}: ${displayCustomerName ? displayCustomerName : walkInText}</td>
  </tr>
  ${customerAddress ? `<tr>
    <td style="width: 100%; padding-bottom: 2px;">${isBilingual ? 'Địa chỉ / Addr' : 'Địa chỉ'}: ${customerAddress}</td>
  </tr>` : ''}
  ${orderMeta?.resource_name ? `<tr>
    <td style="width: 100%; padding-bottom: 2px;">${isBilingual ? 'Vị trí / Area' : 'Vị trí'}: ${orderMeta.resource_name}</td>
  </tr>` : ''}
  ${timeSpan ? `<tr>
    <td style="width: 100%; padding-top: 2px;">
      <table style="width: 100%;">
        <tr>
          <td style="width: 50%; padding-right: 4px;">${checkInLabel}: ${timeSpan.in}</td>
          <td style="width: 50%; padding-left: 4px;">${timeSpan.out ? `${checkOutLabel}: ${timeSpan.out}` : ''}</td>
        </tr>
      </table>
    </td>
  </tr>` : ''}
</table>`
})()}
<div class="sep"></div>
<table>
<tr>
  <td class="bold" style="width: 6%">${isBilingual ? 'TT<br/>No' : 'TT'}</td>
  <td class="bold pl">${isBilingual ? 'Sản phẩm<br/>Product' : 'Sản phẩm'}</td>
  <td class="c bold pl" style="width: 10%">${isBilingual ? 'SL<br/>Qty' : 'SL'}</td>
  <td class="r bold pl" style="width: 23%">${isBilingual ? 'Đ.giá<br/>Price' : 'Đ.giá'}</td>
  <td class="r bold pl" style="width: 25%">${isBilingual ? 'T.tiền<br/>Amt' : 'T.tiền'}</td>
</tr>
${items
  .map((it, idx) => {
    // Build sub-line for variant/modifier info
    let subLine = ''
    let parsedModifiers = (it as any).modifiers
    if (typeof parsedModifiers === 'string') {
      try {
        parsedModifiers = JSON.parse(parsedModifiers)
      } catch {
        parsedModifiers = []
      }
    }

    if ((it as any).variant_label && !(parsedModifiers && parsedModifiers.length > 0)) {
      subLine = `<br/><span style="font-size:10px;color:#000;font-style:italic">${(it as any).variant_label}</span>`
    } else if (Array.isArray(parsedModifiers) && parsedModifiers.length > 0) {
      const modParts = parsedModifiers.map((m: any) => m.option).join(', ')
      const modAdj = (it as any).modifier_total > 0 ? ` (+${Number((it as any).modifier_total).toLocaleString('vi-VN')}đ)` : ''
      subLine = `<br/><span style="font-size:10px;color:#000">${modParts}${modAdj}</span>`
    }
    const itemDiscount = Number((it as any).line_discount || (it as any).discount_amount || 0)
    if (itemDiscount > 0) {
      subLine += `<br/><span style="font-size:10px;color:#000;font-style:italic">${isBilingual ? 'Giảm giá / Discount: ' : 'Giảm giá: '}-${fmtVND(itemDiscount)}</span>`
    }
    const effectivePrice = Number(it.unit_price) + (Number((it as any).modifier_total) || 0)
    const rate = parseFloat((it as any).tax_rate || '0') || 0
    const taxLabel = rate > 0 ? ` (VAT ${rate}%)` : ''
    return `<tr>
  <td>${idx + 1}</td>
  <td class="pl">${translateProductName(it.product_name, isBilingual)}${taxLabel}${subLine}</td>
  <td class="c pl">${it.qty}</td>
  <td class="r pl">${fmtVND(effectivePrice)}</td>
  <td class="r pl">${fmtVND(Number(it.line_total))}</td>
</tr>`
  })
  .join('')}
</table>
<table>
<tr><td>${isBilingual ? 'Tạm tính / Subtotal:' : 'Tạm tính:'}</td><td class="r">${fmtVND(subtotal)}</td></tr>
${discount > 0 ? `<tr><td>${isBilingual ? 'Giảm giá / Discount:' : 'Giảm giá:'}</td><td class="r">-${fmtVND(discount)}</td></tr>` : ''}
${tax > 0 ? `<tr><td>${isBilingual ? 'Thuế (VAT) / Tax (VAT):' : 'Thuế (VAT):'}</td><td class="r">${fmtVND(tax)}</td></tr>` : ''}

${(() => {
  const deposit = Number(orderMeta?.deposit_amount || 0)
  const isOtaCollect = orderMeta?.payment_flow === 'OTA_COLLECT'
  const otaAgency = orderMeta?.booking_channel_id || 'OTA'
  
  // Find F&B/Minibar room item totals to subtract if OTA prepaid room fee
  let otaPrepaidAmount = 0
  if (isOtaCollect) {
    const roomFeeItem = items.find(it => it.product_id === 'TIME_CHARGE' || it.product_name.includes('Tiền phòng'))
    otaPrepaidAmount = Number(roomFeeItem?.line_total || 0)
  }

  let rows = ''
  if (deposit > 0) {
    rows += `<tr><td>${isBilingual ? 'Đã đặt cọc / Deposit:' : 'Đã đặt cọc:'}</td><td class="r">-${fmtVND(deposit)}</td></tr>`
  }
  if (otaPrepaidAmount > 0) {
    rows += `<tr><td>${isBilingual ? `Đã trả qua ${otaAgency} / Paid via ${otaAgency}:` : `Đã trả qua ${otaAgency}:`}</td><td class="r">-${fmtVND(otaPrepaidAmount)}</td></tr>`
  }

  const finalDue = Math.max(0, total - deposit - otaPrepaidAmount)
  
  rows += `<tr class="total-row"><td>${isBilingual ? 'TỔNG CỘNG / TOTAL:' : 'TỔNG CỘNG:'}</td><td class="r">${fmtVND(total)}</td></tr>`
  
  if (deposit > 0 || otaPrepaidAmount > 0) {
    rows += `<tr class="total-row" style="color: #000;"><td>${isBilingual ? 'THỰC THU TẠI QUẦY / REMAINING DUE:' : 'THỰC THU TẠI QUẦY:'}</td><td class="r">${fmtVND(finalDue)}</td></tr>`
  }
  return rows
})()}
</table>
<div class="sep"></div>
<table>
${payments.map((p) => {
  const amt = Number(p.amount)
  if (amt < 0) {
    return `<tr><td>${isBilingual ? 'Trả lại khách / Change:' : 'Trả lại khách:'}</td><td class="r">${fmtVND(Math.abs(amt))}</td></tr>`
  }
  return `<tr><td>${getMethodLabel(p.method, isBilingual)}:</td><td class="r">${fmtVND(amt)}</td></tr>`
}).join('')}
</table>
${order.note ? `<div class="sep"></div><p>${isBilingual ? 'Ghi chú / Note' : 'Ghi chú'}: ${order.note}</p>` : ''}
${qrHtml}
<div class="sep"></div>
${wifiHtml}
${footerHtml}
</body>
</html>`

  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  document.body.appendChild(iframe)
  
  const iframeDoc = iframe.contentWindow?.document
  if (!iframeDoc) return
  
  iframeDoc.open()
  iframeDoc.write(html)
  iframeDoc.close()

  iframe.onload = () => {
    iframe.contentWindow?.focus()
    iframe.contentWindow?.print()
    setTimeout(() => {
      if (document.body.contains(iframe)) {
        document.body.removeChild(iframe)
      }
    }, 1000)
  }
}
