import React, { useEffect, useRef, useState } from 'react';
import {
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  ScrollView,
  Platform,
  BackHandler,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { supabase } from '../../lib/supabase';
import { sessionNeedsMfa, verifyTotpCode } from '../../lib/auth/mfa';

/**
 * Xác thực 2 lớp: người dùng đã đăng nhập (AAL1) nhưng tài khoản có bật 2FA.
 * Chỉ khi nhập đúng mã 6 số từ ứng dụng Authenticator mới được vào app.
 */
export default function TwoFactorScreen() {
  const router = useRouter();
  const inputRef = useRef<TextInput>(null);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        router.replace('/(auth)/login');
        return;
      }
      // Đã xác thực rồi (ví dụ quay lại màn này): đi tiếp.
      if (!(await sessionNeedsMfa())) {
        router.replace('/(auth)/select-branch');
        return;
      }
      const userEmail = data.session.user.email ?? null;
      setEmail(userEmail && !userEmail.endsWith('.oni.vn') ? userEmail : null);
    })();
  }, [router]);

  // Không cho nút Back của Android bỏ qua bước này.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);

  async function handleVerify(value = code) {
    const trimmed = value.replace(/\D/g, '');
    if (trimmed.length !== 6 || loading || blocked) return;
    setLoading(true);
    setError(null);
    const result = await verifyTotpCode(trimmed);
    if (result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      router.replace('/(auth)/select-branch');
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    setError(result.message);
    setBlocked(!!result.fatal);
    setCode('');
    setLoading(false);
    if (!result.fatal) setTimeout(() => inputRef.current?.focus(), 50);
  }

  async function handleSignOut() {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    await supabase.auth.signOut().catch(() => {});
    router.replace('/(auth)/login');
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 48 }}
          keyboardShouldPersistTaps="handled"
        >
          <View
            style={{
              width: 64, height: 64, borderRadius: 32, backgroundColor: '#fff7ed',
              alignItems: 'center', justifyContent: 'center', marginBottom: 24,
            }}
          >
            <Feather name="shield" size={30} color="#fa5908" />
          </View>

          <Text style={{ fontSize: 26, fontWeight: '700', color: '#0f172a', marginBottom: 8 }}>
            Xác thực 2 lớp
          </Text>
          <Text style={{ fontSize: 14, color: '#64748b', lineHeight: 22, marginBottom: 32 }}>
            Tài khoản {email ? <Text style={{ fontWeight: '600', color: '#334155' }}>{email} </Text> : null}
            đã bật xác thực 2 lớp. Mở ứng dụng Authenticator và nhập mã 6 số đang hiển thị.
          </Text>

          <Text style={{ fontSize: 14, color: '#475569', fontWeight: '600', marginBottom: 8 }}>Mã xác thực</Text>
          <TextInput
            ref={inputRef}
            value={code}
            onChangeText={(t) => {
              const digits = t.replace(/\D/g, '').slice(0, 6);
              setCode(digits);
              setError(null);
              if (digits.length === 6) handleVerify(digits);
            }}
            placeholder="000000"
            placeholderTextColor="#cbd5e1"
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            autoFocus
            maxLength={6}
            editable={!loading && !blocked}
            style={{
              height: 60, borderWidth: 1, borderRadius: 12, textAlign: 'center',
              borderColor: error ? '#f87171' : '#cbd5e1',
              fontSize: 26, letterSpacing: 10, color: '#0f172a', marginBottom: 12,
              fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
            }}
          />

          {error && (
            <View
              style={{
                flexDirection: 'row', alignItems: 'flex-start', backgroundColor: '#fef2f2',
                borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#fecaca', marginBottom: 16,
              }}
            >
              <Feather name="alert-circle" size={16} color="#dc2626" style={{ marginRight: 8, marginTop: 1 }} />
              <Text style={{ flex: 1, fontSize: 13, color: '#dc2626', lineHeight: 19 }}>{error}</Text>
            </View>
          )}

          <TouchableOpacity
            onPress={() => handleVerify()}
            disabled={loading || blocked || code.length !== 6}
            activeOpacity={0.8}
            style={{
              height: 52, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
              backgroundColor: '#fa5908', opacity: loading || blocked || code.length !== 6 ? 0.5 : 1,
              marginTop: 4, marginBottom: 24,
            }}
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={{ color: '#fff', fontSize: 15, fontWeight: '700' }}>Xác nhận</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={handleSignOut}
            activeOpacity={0.7}
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}
          >
            <Feather name="log-out" size={15} color="#64748b" />
            <Text style={{ fontSize: 14, color: '#64748b', marginLeft: 6 }}>Không phải bạn? Đăng xuất</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
