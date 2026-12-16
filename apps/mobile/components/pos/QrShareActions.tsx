import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, Platform, Share, Linking, Alert } from 'react-native';
import { Feather } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import * as MediaLibrary from 'expo-media-library';
import { File, Paths } from 'expo-file-system';

interface QrShareActionsProps {
  /** VietQR picture URL */
  imageUrl: string;
  /** Used for the picture's file name, e.g. the transfer content */
  fileLabel: string;
  /** Text sent with "Gửi tin" (bank, amount, content, link) */
  message: string;
  /** Customer link (/pay/...), copied by "Sao chép" when present */
  link?: string | null;
  disabled?: boolean;
}

type Busy = 'image' | 'text' | 'save' | 'copy' | null;

async function downloadQr(imageUrl: string, fileLabel: string): Promise<string> {
  const safe = fileLabel.replace(/[^a-zA-Z0-9_-]/g, '') || 'QR';
  const file = new File(Paths.cache, `QR-${safe}.png`);
  if (file.exists) file.delete();
  const saved = await File.downloadFileAsync(imageUrl, file, { idempotent: true });
  return saved.uri;
}

/** Send / save / copy a payment QR: picture to Zalo, Messenger, SMS..., or save it to Photos. */
export function QrShareActions({ imageUrl, fileLabel, message, link, disabled }: QrShareActionsProps) {
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  const flash = (text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2500);
  };

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<void>) => {
    if (busy || disabled) return;
    setBusy(kind);
    try {
      await fn();
    } catch (e: any) {
      Alert.alert('Chưa thực hiện được', e?.message || 'Bạn thử lại nhé.');
    } finally {
      setBusy(null);
    }
  };

  const shareImage = () => run('image', async () => {
    if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync())) {
      await Share.share({ message: `${message}\n${imageUrl}` });
      return;
    }
    const uri = await downloadQr(imageUrl, fileLabel);
    await Sharing.shareAsync(uri, { mimeType: 'image/png', UTI: 'public.png', dialogTitle: 'Gửi mã QR thanh toán' });
  });

  const shareText = () => run('text', async () => {
    await Share.share({ message });
  });

  const saveImage = () => run('save', async () => {
    if (Platform.OS === 'web') {
      await Linking.openURL(imageUrl);
      return;
    }
    const perm = await MediaLibrary.requestPermissionsAsync(true);
    if (!perm.granted) {
      throw new Error('Ứng dụng chưa được cấp quyền lưu ảnh. Bạn bật quyền Ảnh cho ONI trong Cài đặt của máy.');
    }
    const uri = await downloadQr(imageUrl, fileLabel);
    await MediaLibrary.saveToLibraryAsync(uri);
    flash('Đã lưu mã QR vào thư viện ảnh');
  });

  const copy = () => run('copy', async () => {
    await Clipboard.setStringAsync(link || message);
    flash(link ? 'Đã sao chép link thanh toán' : 'Đã sao chép thông tin chuyển khoản');
  });

  const items: Array<{ key: Exclude<Busy, null>; icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void }> = [
    { key: 'image', icon: 'image', label: 'Gửi ảnh', onPress: shareImage },
    { key: 'text', icon: 'send', label: link ? 'Gửi link' : 'Gửi tin', onPress: shareText },
    { key: 'save', icon: 'download', label: 'Lưu ảnh', onPress: saveImage },
    { key: 'copy', icon: 'copy', label: 'Sao chép', onPress: copy },
  ];

  return (
    <View className="w-full">
      <View className="flex-row justify-between">
        {items.map((it) => (
          <TouchableOpacity
            key={it.key}
            onPress={it.onPress}
            disabled={!!busy || disabled}
            activeOpacity={0.7}
            className="flex-1 items-center py-2.5 mx-1 rounded-xl bg-slate-50 border border-slate-200"
            style={{ opacity: disabled ? 0.45 : 1 }}
          >
            {busy === it.key ? (
              <ActivityIndicator size="small" color="#fa5908" />
            ) : (
              <Feather name={it.icon} size={18} color="#334155" />
            )}
            <Text className="text-xxs font-semibold text-slate-600 mt-1">{it.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {!!notice && <Text className="text-xxs text-emerald-600 font-semibold text-center mt-2">{notice}</Text>}
    </View>
  );
}
