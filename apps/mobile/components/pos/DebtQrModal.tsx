import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Modal, Pressable, TouchableOpacity, Image, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QrShareActions } from './QrShareActions';
import {
  createDebtPaymentRequest,
  formatVnd,
  getVietQRBankCode,
  paymentShareUrl,
  transferContentOf,
  transferMessage,
  vietQrImageUrl,
  type FundDTO,
  type PaymentRequestDTO,
} from '../../lib/pos/paymentQr';

interface DebtQrModalProps {
  visible: boolean;
  onClose: () => void;
  customer: { id: string; name?: string | null } | null;
  amount: number;
  /** Bank fund picked in the debt form, if it has an account number */
  fundId?: string;
}

/** QR for collecting a customer's debt: ONI… code from the server, shareable as a picture or a link. */
export function DebtQrModal({ visible, onClose, customer, amount, fundId }: DebtQrModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<{ request: PaymentRequestDTO; fund: FundDTO; shopId: string } | null>(null);

  const load = useCallback(async () => {
    if (!customer?.id || amount <= 0) return;
    setLoading(true);
    setError('');
    setData(null);
    try {
      const shopId = (await AsyncStorage.getItem('active_shop_id')) || '';
      const r = await createDebtPaymentRequest(shopId, { customer_id: customer.id, amount, fund_id: fundId });
      if (!r.fund?.account_number || !r.fund?.bank_name) {
        throw new Error('Cửa hàng chưa có quỹ ngân hàng kèm số tài khoản để nhận chuyển khoản.');
      }
      setData({ request: r.request, fund: r.fund, shopId });
    } catch (e: any) {
      setError(e?.message || 'Không tạo được mã QR thu nợ.');
    } finally {
      setLoading(false);
    }
  }, [customer?.id, amount, fundId]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  const qrAmount = data ? Number(data.request.amount) - Number(data.request.paid_amount || 0) : amount;
  const content = data ? transferContentOf(data.request) : '';
  const link = data ? paymentShareUrl(data.shopId, data.request.share_token) : null;
  const qrUrl = data ? vietQrImageUrl(data.fund, qrAmount, content) : '';
  const message = data
    ? transferMessage({
        title: `Thanh toán công nợ${customer?.name ? ` – ${customer.name}` : ''}`,
        bank: data.fund,
        amount: qrAmount,
        content,
        link,
      })
    : '';

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View className="flex-1 justify-center items-center px-6">
        <Pressable className="absolute inset-0 bg-black/60" onPress={onClose} />
        <View
          className="w-full max-w-sm p-6 rounded-2xl bg-white border border-slate-100 items-center"
          style={{ shadowColor: '#000000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.12, shadowRadius: 16, elevation: 12 }}
        >
          <View className="w-full flex-row justify-between items-center mb-4">
            <Text className="text-sm font-semibold text-slate-800">QR thu nợ</Text>
            <TouchableOpacity onPress={onClose} className="p-1">
              <Feather name="x" size={20} color="#64748b" />
            </TouchableOpacity>
          </View>

          {loading ? (
            <View className="w-full h-64 items-center justify-center">
              <ActivityIndicator size="small" color="#fa5908" />
              <Text className="text-xxs text-slate-500 font-medium mt-3">Đang tạo mã thanh toán…</Text>
            </View>
          ) : error ? (
            <View className="w-full items-center py-6">
              <Feather name="alert-circle" size={28} color="#dc2626" />
              <Text className="text-sm text-slate-700 text-center mt-3 mb-4 leading-5">{error}</Text>
              <TouchableOpacity onPress={load} className="px-4 py-2.5 rounded-xl bg-slate-100">
                <Text className="text-xs font-semibold text-slate-700">Thử lại</Text>
              </TouchableOpacity>
            </View>
          ) : data ? (
            <>
              <View className="w-full flex-row justify-between items-center bg-slate-900 p-4 rounded-xl mb-4">
                <View className="flex-1 pr-2">
                  <Text className="text-white text-xs font-semibold" numberOfLines={1}>{String(data.fund.account_name || '').toUpperCase()}</Text>
                  <Text className="text-sm font-bold mt-0.5 text-white">{data.fund.account_number}</Text>
                  <Text className="text-micro text-slate-300 mt-1">{getVietQRBankCode(data.fund.bank_name)}</Text>
                </View>
                <Feather name="credit-card" size={20} color="#94a3b8" />
              </View>

              <View className="p-3 bg-slate-50 border border-slate-200 rounded-2xl mb-4 items-center">
                <Image source={{ uri: qrUrl }} className="w-48 h-48 rounded-xl" resizeMode="contain" />
              </View>

              <View className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 mb-4">
                <View className="flex-row justify-between mb-1.5">
                  <Text className="text-xxs text-slate-400 font-medium">Khách hàng:</Text>
                  <Text className="text-slate-800 text-xs font-semibold" numberOfLines={1}>{customer?.name || data.request.customer_name || ''}</Text>
                </View>
                <View className="flex-row justify-between mb-1.5">
                  <Text className="text-xxs text-slate-400 font-medium">Số tiền:</Text>
                  <Text className="text-orange-500 text-xs font-semibold">{formatVnd(qrAmount)}</Text>
                </View>
                <View className="flex-row justify-between">
                  <Text className="text-xxs text-slate-400 font-medium">Nội dung chuyển:</Text>
                  <Text className="text-slate-800 text-xs font-semibold">{content}</Text>
                </View>
              </View>

              <View className="w-full mb-3">
                <QrShareActions imageUrl={qrUrl} fileLabel={content} message={message} link={link} />
              </View>

              <Text className="text-xxs text-slate-500 leading-4 text-center">
                Khách chuyển đúng nội dung trên thì công nợ được tự gạch khi cửa hàng đã bật Thông báo chuyển khoản. Khi đó bạn không cần bấm "Xác nhận thu nợ" cho khoản này nữa.
              </Text>
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}
