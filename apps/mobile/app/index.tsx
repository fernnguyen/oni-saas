import {useEffect, useState} from 'react';
import {ActivityIndicator, View} from 'react-native';
import {useRouter} from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from '../lib/supabase';
import {sessionNeedsMfa, TWO_FACTOR_ROUTE} from '../lib/auth/mfa';

export default function IndexPage() {
  const router = useRouter();
  const [isChecking, setIsChecking] = useState(true);

  useEffect(() => {
    const checkSession = async () => {
      try {
        const {data: {session}} = await supabase.auth.getSession();
        if (session && (await sessionNeedsMfa())) {
          // Phiên chưa qua xác thực 2 lớp (ví dụ app bị tắt giữa chừng) → nhập mã trước
          router.replace(TWO_FACTOR_ROUTE);
        } else if (session) {
          // Kiểm tra xem đã có chi nhánh active được chọn trước đó chưa
          const activeShopId = await AsyncStorage.getItem('active_shop_id');
          if (activeShopId) {
            // Kiểm tra xem có đường dẫn chờ khôi phục không (ví dụ sau khi cấp quyền ở Settings)
            const pendingPath = await AsyncStorage.getItem('pending_restore_path');
            if (pendingPath) {
              await AsyncStorage.removeItem('pending_restore_path');
              router.replace(pendingPath as any);
            } else {
              // Đã chọn chi nhánh -> Vào thẳng Dashboard chính
              router.replace('/(tabs)');
            }
          } else {
            // Đã đăng nhập nhưng chưa chọn chi nhánh -> Vào màn chọn chi nhánh
            router.replace('/(auth)/select-branch');
          }
        } else {
          // Chưa đăng nhập -> Vào màn hình Login
          router.replace('/(auth)/login');
        }
      } catch (err) {
        console.error('Lỗi kiểm tra session:', err);
        router.replace('/(auth)/login');
      } finally {
        setIsChecking(false);
      }
    };
    checkSession();
  }, []);

  if (isChecking) {
    return (
      <View style={{flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#f8fafc'}}>
        <ActivityIndicator size="large" color="#fa5908" />
      </View>
    );
  }

  return null;
}

