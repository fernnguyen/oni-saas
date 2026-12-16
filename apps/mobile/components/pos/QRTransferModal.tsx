import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, Image, Modal, Pressable, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button } from '../ui/Button';
import { QrShareActions } from './QrShareActions';
import { cleanTransferContent, transferMessage, vietQrImageUrl, type QrPayload } from '../../lib/pos/paymentQr';

// The QR waits this long for the server order number before falling back to the local one
const SERVER_NO_WAIT_MS = 15000;

interface QRTransferModalProps {
  visible: boolean;
  onClose: () => void;
  qrPayload: QrPayload | null;
  onConfirm: () => void;
  paymentFundsList: any[];
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(value);
}

export default function QRTransferModal({ visible, onClose, qrPayload, onConfirm, paymentFundsList }: QRTransferModalProps) {
  const [waitedOut, setWaitedOut] = useState(false);
  const isPending = qrPayload?.status === 'pending';

  useEffect(() => {
    setWaitedOut(false);
    if (!visible || !isPending) return;
    const t = setTimeout(() => setWaitedOut(true), SERVER_NO_WAIT_MS);
    return () => clearTimeout(t);
  }, [visible, isPending, qrPayload?.localOrderNo]);

  if (!qrPayload) return null;

  // Tìm quỹ ngân hàng tương ứng để render tên, stk
  const fund = paymentFundsList?.find(f => f.id === qrPayload.fund_id);
  const bankName = fund?.bank_name || '';
  const accountNo = fund?.account_number || '';
  const accountName = fund?.account_name || '';

  // Silent skip: Nếu không có hoặc chưa cài đặt thông tin số tài khoản và ngân hàng thì không hiển thị
  if (!bankName || !accountNo) return null;

  const bank = { bank_name: bankName, account_number: accountNo, account_name: accountName };
  const cleanOrderNo = cleanTransferContent(qrPayload.orderNo);
  // Hold the picture back while the server number is on its way, so nobody pays with a code that changes
  const waiting = isPending && !waitedOut;
  const isLocalCode = qrPayload.status === 'offline' || (isPending && waitedOut);
  const qrUrl = vietQrImageUrl(bank, qrPayload.amount, cleanOrderNo);
  const shareMessage = transferMessage({
    title: `Thanh toán hoá đơn ${cleanOrderNo}`,
    bank,
    amount: qrPayload.amount,
    content: cleanOrderNo,
  });

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent={true}
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-center items-center px-6">
        <Pressable
          className="absolute inset-0 bg-black/60"
          onPress={onClose}
        />
        <View className="w-full max-w-sm p-6 rounded-2xl bg-white border border-slate-100 items-center relative" style={{shadowColor: '#000000', shadowOffset: {width: 0, height: 10}, shadowOpacity: 0.12, shadowRadius: 16, elevation: 12}}>
          
          {/* Header */}
          <View className="w-full flex-row justify-between items-center mb-4">
            <Text className="text-sm font-semibold text-slate-800">Mã QR Chuyển Khoản</Text>
            <TouchableOpacity onPress={onClose} className="p-1">
              <Ionicons name="close" size={22} color="#64748b" />
            </TouchableOpacity>
          </View>

          {/* Bank Card Graphic */}
          <View className="w-full bg-slate-900 p-4 rounded-xl mb-4 relative overflow-hidden" style={{shadowColor: '#000000', shadowOffset: {width: 0, height: 1}, shadowOpacity: 0.05, shadowRadius: 2, elevation: 2}}>
            <View className="absolute w-24 h-24 rounded-full -top-10 -left-10" />
            <Text className="text-micro font-semibold text-slate-400">THÔNG TIN TÀI KHOẢN</Text>
            <Text className="text-white text-xs font-semibold mt-2">{accountName.toUpperCase()}</Text>
            <Text className="text-sm font-bold mt-0.5 text-white">{accountNo}</Text>
            <Text className="text-micro text-slate-300 mt-1">{bankName.toUpperCase()}</Text>
          </View>

          {/* QR Image Frame */}
          <View className="p-4 bg-slate-50 border border-slate-200 rounded-2xl mb-4 items-center justify-center relative">
            {waiting ? (
              <View className="w-48 h-48 items-center justify-center">
                <ActivityIndicator size="small" color="#fa5908" />
                <Text className="text-xxs text-slate-500 font-medium mt-3 text-center px-2">Đang lấy mã hoá đơn từ máy chủ…</Text>
              </View>
            ) : (
              <Image
                source={{uri: qrUrl}}
                className="w-48 h-48 rounded-xl"
                resizeMode="contain"
              />
            )}
            
            <View className="absolute bg-orange-500 px-3 py-1 rounded-full border-2 border-white -bottom-2.5" style={{backgroundColor: '#fa5908'}}>
              <Text className="text-white text-micro font-semibold">VietQR ONIPay</Text>
            </View>
          </View>

          {/* Details */}
          <View className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3.5 mb-5">
            <View className="flex-row justify-between mb-1.5">
              <Text className="text-xxs text-slate-400 font-medium">Số tiền thanh toán:</Text>
              <Text className="text-orange-500 text-xs font-semibold">{formatCurrency(qrPayload.amount)}</Text>
            </View>

            <View className="flex-row justify-between">
              <Text className="text-xxs text-slate-400 font-medium">Nội dung chuyển:</Text>
              <Text className="text-slate-800 text-xs font-semibold">{waiting ? '…' : cleanOrderNo}</Text>
            </View>
            {isLocalCode && (
              <Text className="text-xxs text-amber-600 font-medium mt-2 leading-4">
                Đơn chưa đồng bộ lên máy chủ nên đang dùng mã hoá đơn tạm trên máy. Khoản chuyển này cần đối soát tay.
              </Text>
            )}
          </View>

          <View className="w-full mb-4">
            <QrShareActions imageUrl={qrUrl} fileLabel={cleanOrderNo} message={shareMessage} disabled={waiting} />
          </View>

          {/* Confirm */}
          <Button
            variant="primary"
            title="Đã nhận đủ tiền thanh toán"
            icon={<Ionicons name="checkmark-circle" size={14} color="white" />}
            onPress={onConfirm}
            className="w-full py-3.5 rounded-xl bg-emerald-500 border-0" 
            style={{shadowColor: '#10b981', shadowOffset: {width: 0, height: 4}, shadowOpacity: 0.2, shadowRadius: 8, elevation: 6}}
          />
        </View>
      </View>
    </Modal>
  );
}
