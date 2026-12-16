import React, {useState, useEffect} from 'react';
import {Text, View, ScrollView, TouchableOpacity, ActivityIndicator, Alert, TextInput, Modal, Platform, Pressable, DeviceEventEmitter, Image} from 'react-native';
import {useRouter, useLocalSearchParams} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {SafeAreaView} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getApiBaseUrl, saveApiBaseUrl, getApiHeaders, loadApiBaseUrl} from '../../lib/api/config';
import {SyncManager} from '../../lib/sync/SyncManager';
import {db, switchDatabaseScope} from '../../lib/db/client';
import * as schema from '../../lib/db/schema';
import {supabase} from '../../lib/supabase';
import {sessionNeedsMfa, TWO_FACTOR_ROUTE} from '../../lib/auth/mfa';
import {eq} from 'drizzle-orm';

interface Branch {
 id: string;
 name: string;
 address: string;
 phone: string;
 isActive: boolean;
 industry_type: string;
}

interface SignedInUser {
 id: string;
 email: string | null;
 name: string;
 avatarUrl: string | null;
 provider: string | null;
}

interface TenantMembership {
 id: string;
 name: string;
 slug: string;
 industryType: string | null;
 isDefault: boolean;
}

interface TenantCreationLimit {
 ownedCount: number;
 maxPerAccount: number;
 canCreate: boolean;
 message: string | null;
}

export default function SelectBranchScreen() {
 const router = useRouter();
 const { targetShopId } = useLocalSearchParams();

 const navigateToTabs = async (shopId: string) => {
   try {
     // 1. Xóa thời gian sync cũ để KeepAliveManager biết cần sync lại khi vào tabs
     await AsyncStorage.removeItem('last_keep_alive_sync_time');
     
     // 2. Đồng bộ quyền hạn & vai trò của chi nhánh mới ngay lập tức
     const currentUrl = await loadApiBaseUrl();
     const headers = await getApiHeaders();
     const res = await fetch(`${currentUrl}/api/shops/${shopId}/permissions`, { headers });
     if (res.ok) {
       const data = await res.json();
       if (data && Array.isArray(data.permissions)) {
         await AsyncStorage.setItem('active_user_permissions', JSON.stringify(data.permissions));
       }
       if (data && data.role) {
         await AsyncStorage.setItem('active_user_role_code', data.role.code || 'staff');
         await AsyncStorage.setItem('active_user_role_name', data.role.name || 'Nhân viên');
       }
     }
   } catch (err) {
     console.warn('[SelectBranch] Lỗi tải quyền hạn khi chuyển hướng:', err);
   } finally {
     router.replace('/(tabs)');
   }
 };
 const [branches, setBranches] = useState<Branch[]>([]);
 const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
 const [selectedBranchId, setSelectedBranchId] = useState<string>('');
 const [isLoading, setIsLoading] = useState(true);
 const [isSyncing, setIsSyncing] = useState(false);
 const [syncProgress, setSyncProgress] = useState(0);
 const [tenantId, setTenantId] = useState('');
 const [isOffline, setIsOffline] = useState(false);
 const [signedInUser, setSignedInUser] = useState<SignedInUser | null>(null);
 const [hasTenantMembership, setHasTenantMembership] = useState<boolean | null>(null);
 const [loadError, setLoadError] = useState<string | null>(null);
 const [tenants, setTenants] = useState<TenantMembership[]>([]);
 const [selectedTenantId, setSelectedTenantId] = useState('');
 const [isChoosingTenant, setIsChoosingTenant] = useState(false);
 const [tenantCreationLimit, setTenantCreationLimit] = useState<TenantCreationLimit>({
   ownedCount: 0,
   maxPerAccount: 1,
   canCreate: true,
   message: null,
 });
 const tenantLimitReached = !tenantCreationLimit.canCreate;

 // States quản lý ca làm việc (Shift Management)
 const [showShiftModal, setShowShiftModal] = useState(false);
 const [openingCashInput, setOpeningCashInput] = useState('0');
 const [isShiftLoading, setIsShiftLoading] = useState(false);

 // Cấu hình linh hoạt URL API
 const [showConfig, setShowConfig] = useState(false);
 const [apiUrlInput, setApiUrlInput] = useState('');
 const [refreshTrigger, setRefreshTrigger] = useState(0);

 const handleBackPress = () => {
   Alert.alert(
     'Đăng xuất',
     'Bạn có chắc chắn muốn đăng xuất khỏi tài khoản này và quay lại màn hình đăng nhập?',
     [
       {
         text: 'Hủy',
         style: 'cancel',
       },
       {
         text: 'Đăng xuất',
         style: 'destructive',
         onPress: async () => {
           try {
             setIsLoading(true);
             await supabase.auth.signOut();
             await AsyncStorage.removeItem('active_tenant_code');
             await AsyncStorage.removeItem('active_tenant_id');
             await AsyncStorage.removeItem('active_shop_id');
             await AsyncStorage.removeItem('active_shop_name');
             router.replace('/(auth)/login');
           } catch (err) {
             console.error('Lỗi khi đăng xuất:', err);
             router.replace('/(auth)/login');
           } finally {
             setIsLoading(false);
           }
         },
       },
     ],
     { cancelable: true }
   );
 };

  // 1. Tải danh sách chi nhánh thực tế từ Next.js REST API
  useEffect(() => {
    // Xóa active_shop_id để chặn KeepAliveManager chạy ngầm trước khi chọn xong chi nhánh
    AsyncStorage.removeItem('active_shop_id').catch(() => {});

    const fetchBranches = async () => {
      // Chốt chặn: phiên chưa qua xác thực 2 lớp thì không tải dữ liệu cửa hàng.
      if (await sessionNeedsMfa()) {
        router.replace(TWO_FACTOR_ROUTE);
        return;
      }
      try {
        setIsLoading(true);
        setIsOffline(false);
        setLoadError(null);
        setHasTenantMembership(null);
        const currentUrl = await loadApiBaseUrl();
        setApiUrlInput(currentUrl);

        const headers = await getApiHeaders();
        
        // A. Lấy tenant_id của user hiện tại qua API
        const meRes = await fetch(`${currentUrl}/api/tenants/me`, {headers});
        if (!meRes.ok) {
          throw new Error(`Không thể xác thực Tenant. Mã lỗi: ${meRes.status}`);
        }
        const meData = await meRes.json();
        if (meData.user) {
          setSignedInUser({
            id: meData.user.id,
            email: meData.user.email ?? null,
            name: meData.user.name || 'Người dùng',
            avatarUrl: meData.user.avatar_url ?? null,
            provider: meData.user.provider ?? null,
          });
        }
        const creationStatus = meData.tenant_creation;
        setTenantCreationLimit({
          ownedCount: Number.isFinite(Number(creationStatus?.owned_count))
            ? Number(creationStatus.owned_count)
            : 0,
          maxPerAccount: Number.isFinite(Number(creationStatus?.max_per_account))
            ? Math.max(1, Number(creationStatus.max_per_account))
            : 1,
          // Backward compatible with servers that do not expose tenant_creation yet.
          canCreate: creationStatus?.can_create !== false,
          message: typeof creationStatus?.message === 'string' ? creationStatus.message : null,
        });

        const mappedTenants: TenantMembership[] = Array.isArray(meData.tenants)
          ? meData.tenants.map((tenant: any) => ({
              id: tenant.id,
              name: tenant.name || 'Gian hàng chưa đặt tên',
              slug: tenant.slug || '',
              industryType: tenant.industry_type ?? null,
              isDefault: tenant.is_default === true,
            }))
          : [];
        const storedDefaultIndex = mappedTenants.findIndex((tenant) => tenant.isDefault);
        const defaultIndex = storedDefaultIndex >= 0 ? storedDefaultIndex : 0;
        let availableTenants = mappedTenants.map((tenant, index) => ({
          ...tenant,
          isDefault: index === defaultIndex,
        }));
        // Tương thích ngắn hạn khi mobile mới gọi backend chưa deploy field tenants[].
        if (availableTenants.length === 0 && meData.tenant_id) {
          availableTenants = [{
            id: meData.tenant_id,
            name: 'Gian hàng mặc định',
            slug: '',
            industryType: null,
            isDefault: true,
          }];
        }
        setTenants(availableTenants);
        
        if (availableTenants.length === 0) {
          setBranches([]);
          setHasTenantMembership(false);
          setIsChoosingTenant(false);
          setShowConfig(false);
          return;
        }
        setHasTenantMembership(true);
        const [loginType, activeTenantCode] = await Promise.all([
          AsyncStorage.getItem('auth_login_type'),
          AsyncStorage.getItem('active_tenant_code'),
        ]);

        let tId = selectedTenantId;
        if (!tId) {
          const tenantFromCode = activeTenantCode
            ? availableTenants.find((tenant) => tenant.slug === activeTenantCode)
            : undefined;
          const isSocialLogin = loginType === 'apple' || loginType === 'google' || loginType === 'zalo';

          if (isSocialLogin && availableTenants.length > 1) {
            setBranches([]);
            setIsChoosingTenant(true);
            setShowConfig(false);
            return;
          }

          tId = tenantFromCode?.id
            || availableTenants.find((tenant) => tenant.isDefault)?.id
            || availableTenants[0].id;
        }

        const activeTenant = availableTenants.find((tenant) => tenant.id === tId);
        setIsChoosingTenant(false);
        setTenantId(tId);
        await AsyncStorage.setItem('active_tenant_id', tId);
        if (activeTenant?.slug) {
          await AsyncStorage.setItem('active_tenant_code', activeTenant.slug);
        }
        switchDatabaseScope(tId);

        // B. Lấy danh sách shops hoạt động của Tenant qua API
        const shopsRes = await fetch(`${currentUrl}/api/shops?tenant_id=${tId}`, {headers});
        if (!shopsRes.ok) {
          throw new Error(`Không thể tải danh sách chi nhánh. Mã lỗi: ${shopsRes.status}`);
        }
        const shopsData = await shopsRes.json();
        const rawShops = shopsData.shops || [];

        const mappedBranches = rawShops.map((shop: any) => ({
          id: shop.id,
          name: shop.name || 'Chi nhánh chưa đặt tên',
          address: shop.address || 'Địa chỉ đang cập nhật',
          phone: shop.phone || 'SĐT đang cập nhật',
          isActive: shop.is_active !== false,
          industry_type: shop.industry_type || 'retail',
        }));

        setBranches(mappedBranches);
        // Lưu cache danh sách chi nhánh
        await AsyncStorage.setItem(`cached_branches_${tId}`, JSON.stringify(mappedBranches));

        // C. Tải số lượng tin chưa đọc theo chi nhánh (có AbortController timeout bảo vệ)
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4000); // 4 giây timeout
          const unreadRes = await fetch(`${currentUrl}/api/notifications/unread-counts?tenantId=${tId}`, {
            headers,
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          if (unreadRes.ok) {
            const unreadData = await unreadRes.json();
            if (unreadData && unreadData.byBranch) {
              setUnreadCounts(unreadData.byBranch);
              
              // Cập nhật huy hiệu icon điện thoại bằng tổng số tin chưa đọc
              const totalUnread = unreadData.total || 0;
              if (Platform.OS !== 'web') {
                const Notifications = require('expo-notifications');
                Notifications.setBadgeCountAsync(totalUnread).catch(() => {});
              }
            }
          }
        } catch (unreadErr) {
          console.warn('[SelectBranch] Không thể tải unread counts (mạng lỗi hoặc timeout):', unreadErr);
        }

        if (mappedBranches.length > 0) {
          // Mặc định chọn chi nhánh hoạt động đầu tiên tìm thấy
          // HOẶC nếu có targetShopId thì chọn targetShopId
          const firstActive = mappedBranches.find((b: any) => b.isActive);
          const initialSelected = targetShopId && mappedBranches.some((b: any) => b.id === targetShopId)
            ? (targetShopId as string)
            : (firstActive ? firstActive.id : mappedBranches[0].id);
          setSelectedBranchId(initialSelected);
        }
        setShowConfig(false); // Ẩn card cấu hình nếu tải dữ liệu thành công
      } catch (error: any) {
        console.error('Lỗi khi tải chi nhánh thực tế:', error);
        
        // Thử khôi phục từ cache
        try {
          const cachedTId = selectedTenantId || await AsyncStorage.getItem('active_tenant_id');
          if (cachedTId) {
            setTenantId(cachedTId);
            switchDatabaseScope(cachedTId);
            const cachedBranchesStr = await AsyncStorage.getItem(`cached_branches_${cachedTId}`);
            if (cachedBranchesStr) {
              const parsedBranches = JSON.parse(cachedBranchesStr);
              if (Array.isArray(parsedBranches) && parsedBranches.length > 0) {
                setBranches(parsedBranches);
                const firstActive = parsedBranches.find((b: any) => b.isActive);
                setSelectedBranchId(firstActive ? firstActive.id : parsedBranches[0].id);
                setIsOffline(true);
                setShowConfig(false);
                setHasTenantMembership(true);
                return; // Kết thúc sớm và không hiện Alert lỗi kết nối
              }
            }
          }
        } catch (cacheErr) {
          console.error('Không thể đọc dữ liệu chi nhánh từ cache:', cacheErr);
        }

        // Hiển thị lỗi ngay trong màn hình; không tự bật modal cấu hình và Alert
        // chồng lên nhau. Người dùng vẫn có thể mở cấu hình bằng nút bánh răng.
        setBranches([]);
        setLoadError(error.message || 'Không thể kết nối đến máy chủ.');
        setShowConfig(false);
      } finally {
        setIsLoading(false);
      }
    };

    fetchBranches();
  }, [refreshTrigger, selectedTenantId]);

  // Lưu địa chỉ API và tải lại
  const handleSaveApiUrl = async () => {
    if (!apiUrlInput.trim()) {
      Alert.alert('Thông báo', 'Vui lòng nhập địa chỉ Server hợp lệ!');
      return;
    }
    try {
      await saveApiBaseUrl(apiUrlInput.trim());
      setShowConfig(false);
      Alert.alert('Thành công', `Đã đổi địa chỉ REST API thành: ${apiUrlInput.trim()}`);
      setRefreshTrigger(prev => prev + 1);
    } catch (err) {
      Alert.alert('Lỗi', 'Không thể lưu địa chỉ Server mới.');
    }
  };

  // Hỗ trợ bắt đầu ca làm việc ngoại tuyến (offline startup bypass)
  const handleStartSessionOffline = async (branch: Branch, tId: string) => {
    setIsSyncing(true);
    try {
      // Đảm bảo CSDL được chuyển đúng vùng tenant
      switchDatabaseScope(tId);

      // Xóa active_shift_id cũ trước khi kiểm tra ca mới
      await AsyncStorage.removeItem('active_shift_id');

      // Tải cấu hình ca từ cache AsyncStorage cho chi nhánh này
      const cachedShiftSettings = await AsyncStorage.getItem(`cached_enable_shift_management_${branch.id}`);
      const isShiftEnabled = cachedShiftSettings === 'true';

      // Lưu cấu hình Quản lý ca vào AsyncStorage
      await AsyncStorage.setItem('enable_shift_management', isShiftEnabled ? 'true' : 'false');

      if (isShiftEnabled) {
        // Kiểm tra xem trong SQLite local shop_shifts có ca nào đang mở
        const localShifts = await db.select()
          .from(schema.shop_shifts)
          .where(eq(schema.shop_shifts.status, 'open'));

        if (localShifts.length > 0) {
          const activeShift = localShifts[0];
          await AsyncStorage.setItem('active_shift_id', activeShift.id);
          setIsSyncing(false);
          await navigateToTabs(branch.id);
        } else {
          setIsSyncing(false);
          setOpeningCashInput('0');
          setShowShiftModal(true);
        }
      } else {
        await AsyncStorage.removeItem('active_shift_id');
        setIsSyncing(false);
        await navigateToTabs(branch.id);
      }
    } catch (err: any) {
      console.error('Lỗi khởi chạy ca làm việc ngoại tuyến:', err);
      Alert.alert('Lỗi mở ca ngoại tuyến', `Không thể mở ca ngoại tuyến: ${err.message}`);
      setIsSyncing(false);
    }
  };

  // 2. Kích hoạt ca làm việc di động và tải dữ liệu Offline về SQLite cục bộ
  const handleStartSession = async () => {
    const branch = branches.find(b => b.id === selectedBranchId);
    if (!branch) {
      Alert.alert('Thông báo', 'Vui lòng chọn một chi nhánh hợp lệ!');
      return;
    }
    
    if (!branch.isActive) {
      Alert.alert('Thông báo', 'Chi nhánh này đang tạm khóa để bảo trì dữ liệu, vui lòng chọn chi nhánh khác!');
      return;
    }

    setIsSyncing(true);
    setSyncProgress(0.1);

    try {
      // Đảm bảo CSDL được chuyển đúng vùng tenant trước khi pull và ghi dữ liệu
      switchDatabaseScope(tenantId);

      // Nếu thay đổi sang chi nhánh khác, hãy xóa sạch giỏ hàng tạm của chi nhánh cũ để tránh lệch dữ liệu
      const oldShopId = await AsyncStorage.getItem('active_shop_id');
      if (oldShopId !== branch.id) {
        await AsyncStorage.removeItem('temp_cart');
        await AsyncStorage.removeItem('temp_discount');
        await AsyncStorage.removeItem('temp_note');
        await AsyncStorage.removeItem('temp_customer');
        await AsyncStorage.removeItem('temp_table_carts');
        await AsyncStorage.removeItem('temp_table_customers');
      }

      // Lưu lại thông tin chi nhánh vào AsyncStorage
      await AsyncStorage.setItem('active_shop_id', branch.id);
      await AsyncStorage.setItem('active_shop_name', branch.name);
      await AsyncStorage.setItem('active_shop_industry', branch.industry_type);

      // Emit event to update mounted Header components and the Tab layout label
      DeviceEventEmitter.emit('branch-changed', {
        shopId: branch.id,
        shopName: branch.name,
        industry: branch.industry_type
      });

      // Kích hoạt Sync toàn phần tải dữ liệu từ Cloud về ghi SQLite offline
      const syncSuccess = await SyncManager.pullFullDatabase(
        branch.id,
        tenantId,
        (progress) => {
          setSyncProgress(progress);
        }
      );

      if (!syncSuccess) {
        // Kiểm tra xem SQLite cục bộ đã có dữ liệu sản phẩm chưa
        const localProducts = await db.select({ id: schema.products.id }).from(schema.products).limit(1);
        const hasLocalData = localProducts.length > 0;

        if (hasLocalData) {
          setIsSyncing(false);
          Alert.alert(
            'Đồng bộ không thành công',
            'Không thể kết nối máy chủ để đồng bộ dữ liệu mới. Bạn có muốn sử dụng dữ liệu ngoại tuyến hiện có trên máy để bán hàng không?',
            [
              {
                text: 'Hủy',
                style: 'cancel',
              },
              {
                text: 'Tiếp tục (Ngoại tuyến)',
                onPress: () => handleStartSessionOffline(branch, tenantId),
              }
            ]
          );
          return;
        } else {
          Alert.alert(
            'Đồng bộ thất bại',
            'Tải danh mục đầu phiên thất bại và thiết bị chưa có dữ liệu lưu trữ từ trước. Vui lòng kiểm tra kết nối mạng và thử lại.'
          );
          setIsSyncing(false);
          return;
        }
      }

      // Xóa active_shift_id cũ trước khi kiểm tra ca mới
      await AsyncStorage.removeItem('active_shift_id');

      // Kiểm tra Cài đặt Quản lý ca (Settings) từ server
      const currentUrl = await loadApiBaseUrl();
      const headers = await getApiHeaders();
      
      let isShiftEnabled = false;
      try {
        const settingsRes = await fetch(`${currentUrl}/api/shops/${branch.id}/settings`, { headers });
        if (settingsRes.ok) {
          const settingsJson = await settingsRes.json();
          isShiftEnabled = settingsJson.enable_shift_management ?? false;
          // Lưu cache cài đặt ca
          await AsyncStorage.setItem(`cached_enable_shift_management_${branch.id}`, isShiftEnabled ? 'true' : 'false');
        } else {
          const cached = await AsyncStorage.getItem(`cached_enable_shift_management_${branch.id}`);
          if (cached) isShiftEnabled = cached === 'true';
        }
      } catch (err) {
        console.warn('Lỗi khi tải cài đặt ca từ server, thử đọc từ cache:', err);
        const cached = await AsyncStorage.getItem(`cached_enable_shift_management_${branch.id}`);
        if (cached) isShiftEnabled = cached === 'true';
      }

      // Lưu cấu hình Quản lý ca vào AsyncStorage để POS/Checkout sử dụng offline
      await AsyncStorage.setItem('enable_shift_management', isShiftEnabled ? 'true' : 'false');

      if (isShiftEnabled) {
        let activeShiftOnServer = null;
        try {
          const userEmail = await AsyncStorage.getItem('saved_email') || '';
          const shiftsRes = await fetch(`${currentUrl}/api/shops/${branch.id}/shifts?status=open&branch_id=${branch.id}&user_id=${userEmail}`, { headers });
          if (shiftsRes.ok) {
            const shiftsJson = await shiftsRes.json();
            if (shiftsJson.total > 0 && shiftsJson.data && shiftsJson.data.length > 0) {
              activeShiftOnServer = shiftsJson.data[0];
            }
          }
        } catch (err) {
          console.warn('Lỗi kiểm tra ca mở trên server:', err);
        }

        if (activeShiftOnServer) {
          // Đã có ca mở trên server -> dùng luôn ca này
          await AsyncStorage.setItem('active_shift_id', activeShiftOnServer.id);
          
          const loggedUserName = await AsyncStorage.getItem('user_name');

          // Lưu ca vào SQLite cục bộ
          await db.insert(schema.shop_shifts).values({
            id: activeShiftOnServer.id,
            opened_at: activeShiftOnServer.opened_at,
            status: 'open',
            opening_cash: parseFloat(activeShiftOnServer.opening_cash || '0'),
            actual_closing_cash: 0,
            employee_name: (() => {
              const name = activeShiftOnServer.employee_name;
              if (!name || name === 'Thu ngân' || name === 'Thu ngân viên chính') {
                return loggedUserName || 'Nhân viên';
              }
              return name;
            })(),
            sync_status: 'synced',
          }).onConflictDoNothing();

          setIsSyncing(false);
          await navigateToTabs(branch.id);
        } else {
          // Chưa có ca mở -> Hiện modal nhập tiền đầu ca
          setIsSyncing(false);
          setOpeningCashInput('0');
          setShowShiftModal(true);
        }
      } else {
        // Không bật ca kíp -> Bỏ qua ca
        await AsyncStorage.removeItem('active_shift_id');
        setIsSyncing(false);
        await navigateToTabs(branch.id);
      }
    } catch (err: any) {
      console.error('Lỗi khi khởi chạy ca làm việc:', err);
      Alert.alert('Lỗi mở ca', `Không thể mở ca làm việc di động: ${err.message}`);
      setIsSyncing(false);
    }
  };

  const handleSkipShift = async () => {
    setShowShiftModal(false);
    await navigateToTabs(selectedBranchId);
  };

  const handleConfirmShift = async () => {
    const branch = branches.find(b => b.id === selectedBranchId);
    if (!branch) return;
    setIsShiftLoading(true);
    try {
      const currentUrl = await loadApiBaseUrl();
      const headers = await getApiHeaders();
      const userEmail = await AsyncStorage.getItem('saved_email') || 'mobile-app';
      const cash = parseInt(openingCashInput.replace(/\D/g, ''), 10) || 0;
      const nowStr = new Date().toISOString();

      let shiftId = `shift-${branch.id}-${Date.now()}`;
      let syncStatus = 'pending';

      // 1. Gửi POST lên server nếu có mạng
      try {
        const res = await fetch(`${currentUrl}/api/shops/${branch.id}/shifts`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            branch_id: branch.id,
            opening_cash: cash,
          }),
        });
        if (res.ok) {
          const resJson = await res.json();
          if (resJson.id) {
            shiftId = resJson.id;
            syncStatus = 'synced';
          }
        }
      } catch (err) {
        console.warn('Không thể gửi ca mở lên server, dùng SQLite offline:', err);
      }

      // 2. Lưu vào SQLite cục bộ
      const loggedUserName = await AsyncStorage.getItem('user_name');
      const employeeName = loggedUserName || userEmail.split('@')[0];

      await db.insert(schema.shop_shifts).values({
        id: shiftId,
        opened_at: nowStr,
        status: 'open',
        opening_cash: cash,
        actual_closing_cash: 0,
        employee_name: employeeName,
        sync_status: syncStatus,
      }).onConflictDoNothing();

      setShowShiftModal(false);
      await navigateToTabs(branch.id);
    } catch (err: any) {
      console.error('Lỗi khi mở ca làm việc:', err);
      Alert.alert('Lỗi', `Không thể mở ca làm việc: ${err.message || err}`);
    } finally {
      setIsShiftLoading(false);
    }
  };

 return (
 <SafeAreaView className="flex-1 bg-slate-50 justify-between px-6 py-8">
 
 {/* 1. HEADER SECTION */}
 <View className="mt-4">
 <View className="flex-row justify-between items-center mb-6">
 <TouchableOpacity 
 className="flex-row items-center"
 onPress={handleBackPress}
 >
 <Ionicons name="arrow-back" size={20} color="#64748b" />
 <Text className="text-slate-500 text-xs font-medium ml-1">Quay lại</Text>
 </TouchableOpacity>

 {/* Nút bật tắt cấu hình API thủ công */}
 <TouchableOpacity 
 className="bg-slate-100 p-2 rounded-xl border border-slate-200"
 onPress={() => setShowConfig(!showConfig)}
 >
 <Ionicons name="settings-outline" size={16} color="#fa5908" />
 </TouchableOpacity>
 </View>

  <Text className="text-xl font-medium text-slate-800">
    {isChoosingTenant
      ? 'Chọn gian hàng làm việc'
      : hasTenantMembership === false
        ? 'Tạo gian hàng đầu tiên'
        : 'Chọn chi nhánh làm việc'}
  </Text>
  <Text className="text-xs text-slate-450 mt-1 font-semibold leading-relaxed">
  {isChoosingTenant
    ? 'Tài khoản của bạn thuộc nhiều gian hàng. Hãy chọn gian hàng trước khi chọn chi nhánh.'
    : hasTenantMembership === false
      ? 'Bạn đã đăng nhập thành công. Chỉ còn vài bước để tạo gian hàng và bắt đầu sử dụng ONI.'
      : 'Vui lòng chọn cơ sở kinh doanh để hệ thống đồng bộ dữ liệu đầu ca làm việc.'}
  </Text>
  {isOffline && (
    <View className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 mt-3.5 flex-row items-center">
      <Ionicons name="cloud-offline" size={18} color="#d97706" />
      <Text className="text-xs font-semibold text-amber-800 ml-2 flex-1">
        Chế độ ngoại tuyến: Sử dụng dữ liệu chi nhánh đã lưu trước đó.
      </Text>
    </View>
  )}
  </View>

  {/* 2. API SERVER CONFIGURATION MODAL */}
  <Modal
    visible={showConfig}
    animationType="fade"
    transparent={true}
    onRequestClose={() => setShowConfig(false)}
  >
    <View style={{flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0, 0, 0, 0.6)', paddingHorizontal: 24}}>
      <Pressable style={{position: 'absolute', top: 0, left: 0, right: 0, bottom: 0}} onPress={() => setShowConfig(false)} />
      <View style={{backgroundColor: '#ffffff', borderRadius: 28, padding: 24, width: '100%', maxWidth: 360, shadowColor: '#000', shadowOffset: {width: 0, height: 10}, shadowOpacity: 0.1, shadowRadius: 20, elevation: 5}}>
        
        {/* Header Modal */}
        <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#f1f5f9', paddingBottom: 14, marginBottom: 16}}>
          <View style={{flexDirection: 'row', alignItems: 'center'}}>
            <Ionicons name="settings-outline" size={18} color="#fa5908" style={{marginRight: 8}} />
            <Text style={{fontSize: 16, fontWeight: '700', color: '#1e293b'}}>Cấu hình máy chủ</Text>
          </View>
          <TouchableOpacity onPress={() => setShowConfig(false)} style={{padding: 4}}>
            <Ionicons name="close" size={20} color="#64748b" />
          </TouchableOpacity>
        </View>

        {/* Thân Modal */}
        <View style={{marginBottom: 20}}>
          <Text style={{fontSize: 10, color: '#64748b', fontWeight: '700', letterSpacing: 0.5, marginBottom: 8}}>
            ĐỊA CHỈ SERVER API (HOST URL)
          </Text>
          <View style={{flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 12, backgroundColor: '#f8fafc', paddingHorizontal: 12, height: 50}}>
            <Ionicons name="link-outline" size={16} color="#fa5908" style={{marginRight: 8}} />
            <TextInput
              placeholder="https://oni.vn"
              placeholderTextColor="#cbd5e1"
              value={apiUrlInput}
              onChangeText={setApiUrlInput}
              autoCapitalize="none"
              keyboardType="url"
              style={Platform.OS === 'web' 
                ? ({flex: 1, fontSize: 14, fontWeight: '600', color: '#1e293b', outlineStyle: 'none', borderStyle: 'none', borderWidth: 0, padding: 0} as any)
                : {flex: 1, fontSize: 14, fontWeight: '600', color: '#1e293b', padding: 0}
              }
            />
            {apiUrlInput !== 'https://oni.vn' && (
              <TouchableOpacity 
                onPress={() => {
                  setApiUrlInput('https://oni.vn');
                }}
                style={{padding: 6, backgroundColor: '#f1f5f9', borderRadius: 8, marginLeft: 6}}
              >
                <Text style={{fontSize: 10, fontWeight: '700', color: '#fa5908'}}>Reset</Text>
              </TouchableOpacity>
            )}
          </View>
          <Text style={{fontSize: 11, color: '#94a3b8', fontWeight: '500', marginTop: 10, lineHeight: 16}}>
            Mặc định là https://oni.vn. Bạn có thể cấu hình tên miền đám mây hoặc máy chủ cục bộ riêng của doanh nghiệp.
          </Text>
        </View>

        {/* Nút hành động */}
        <View style={{flexDirection: 'row', gap: 10}}>
          <TouchableOpacity 
            onPress={() => setShowConfig(false)}
            style={{
              flex: 1,
              borderWidth: 1,
              borderColor: '#cbd5e1',
              height: 48,
              borderRadius: 14,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: '#ffffff'
            }}
          >
            <Text style={{color: '#64748b', fontWeight: '600', fontSize: 14}}>Hủy</Text>
          </TouchableOpacity>
          <TouchableOpacity 
            onPress={handleSaveApiUrl}
            style={{
              flex: 1,
              backgroundColor: '#fa5908', 
              height: 48, 
              borderRadius: 14, 
              alignItems: 'center', 
              justifyContent: 'center', 
              shadowColor: '#fa5908',
              shadowOffset: {width: 0, height: 4},
              shadowOpacity: 0.15,
              shadowRadius: 8,
              elevation: 2
            }}
          >
            <Text style={{color: '#ffffff', fontWeight: '600', fontSize: 14}}>Lưu & Thử lại</Text>
          </TouchableOpacity>
        </View>

      </View>
    </View>
  </Modal>

 {/* 3. BRANCH LIST OR LOADING CONTAINER */}
 {isLoading ? (
 <View className="flex-1 justify-center items-center">
 <ActivityIndicator size="large" color="#fa5908" />
 <Text className="text-xs text-slate-500 font-medium mt-3">Đang kết nối API tìm chi nhánh...</Text>
 </View>
 ) : isChoosingTenant ? (
 <ScrollView className="flex-1 my-5" showsVerticalScrollIndicator={false}>
   {signedInUser && (
     <View className="bg-white border border-slate-200 rounded-3xl p-4 mb-5 shadow-sm">
       <Text className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-3">Bạn đang đăng nhập với</Text>
       <View className="flex-row items-center">
         {signedInUser.avatarUrl ? (
           <Image source={{uri: signedInUser.avatarUrl}} className="w-12 h-12 rounded-full bg-slate-100" />
         ) : (
           <View className="w-12 h-12 rounded-full bg-orange-50 items-center justify-center">
             <Ionicons name="person" size={22} color="#fa5908" />
           </View>
         )}
         <View className="flex-1 ml-3">
           <Text className="text-sm font-bold text-slate-800">{signedInUser.name}</Text>
           <Text className="text-xs text-slate-500 mt-1" numberOfLines={1}>{signedInUser.email || 'Không có email'}</Text>
         </View>
         {signedInUser.provider === 'zalo' && (
           <View className="bg-blue-50 px-2 py-1 rounded-full">
             <Text className="text-[9px] font-bold text-blue-600">ZALO</Text>
           </View>
         )}
       </View>
     </View>
   )}

   {tenants.map((tenant) => (
     <TouchableOpacity
       key={tenant.id}
       className="bg-white border border-slate-200 rounded-3xl p-4 mb-3 flex-row items-center shadow-sm active:bg-orange-50"
       onPress={() => setSelectedTenantId(tenant.id)}
     >
       <View className="w-11 h-11 rounded-2xl bg-orange-50 items-center justify-center mr-3">
         <Ionicons name="business-outline" size={21} color="#fa5908" />
       </View>
       <View className="flex-1">
         <View className="flex-row items-center flex-wrap">
           <Text className="text-sm font-bold text-slate-800 mr-2">{tenant.name}</Text>
           {tenant.isDefault && (
             <View className="bg-emerald-50 px-2 py-0.5 rounded-full">
               <Text className="text-[9px] font-bold text-emerald-600">MẶC ĐỊNH</Text>
             </View>
           )}
         </View>
         {!!tenant.slug && <Text className="text-xs text-slate-400 mt-1">{tenant.slug}.oni.vn</Text>}
       </View>
       <Ionicons name="chevron-forward" size={18} color="#94a3b8" />
     </TouchableOpacity>
   ))}
   <TouchableOpacity
     disabled={tenantLimitReached}
     className={`mt-2 rounded-3xl border border-dashed p-4 flex-row items-center justify-center ${
       tenantLimitReached
         ? 'border-slate-200 bg-slate-100 opacity-60'
         : 'mb-4 border-orange-300 bg-orange-50 active:bg-orange-100'
     }`}
     onPress={() => router.push('/(auth)/create-store')}
   >
     <Ionicons
       name={tenantLimitReached ? 'lock-closed-outline' : 'add-circle-outline'}
       size={19}
       color={tenantLimitReached ? '#94a3b8' : '#fa5908'}
     />
     <Text className={`ml-2 text-sm font-bold ${tenantLimitReached ? 'text-slate-400' : 'text-orange-600'}`}>
       Tạo gian hàng mới
     </Text>
   </TouchableOpacity>
   {tenantLimitReached && (
     <View className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 flex-row items-start">
       <Ionicons name="information-circle-outline" size={17} color="#b45309" style={{marginRight: 7, marginTop: 1}} />
       <Text selectable className="flex-1 text-[12px] font-medium text-amber-800 leading-relaxed">
         {tenantCreationLimit.message
           || `Bạn đã đạt giới hạn ${tenantCreationLimit.maxPerAccount} gian hàng cho mỗi tài khoản. Vui lòng sử dụng tài khoản khác để tạo thêm gian hàng.`}
       </Text>
     </View>
   )}
 </ScrollView>
 ) : branches.length === 0 ? (
 <ScrollView className="flex-1" contentContainerStyle={{flexGrow: 1, justifyContent: 'center', paddingVertical: 24}} showsVerticalScrollIndicator={false}>
 <View className="items-center">
 <Ionicons name={loadError ? 'cloud-offline-outline' : 'alert-circle-outline'} size={56} color="#cbd5e1" />
 <Text className="text-[15px] text-slate-800 font-bold mt-4 text-center">
   {loadError ? 'Không thể tải danh sách gian hàng' : hasTenantMembership === false ? 'Tài khoản chưa có gian hàng' : 'Gian hàng chưa có chi nhánh'}
 </Text>
 <Text className="text-[13px] text-slate-500 font-medium mt-2 text-center leading-relaxed px-4">
   {loadError
     ? loadError
     : hasTenantMembership === false
       ? 'Tài khoản của bạn chưa có gian hàng. Tạo gian hàng đầu tiên ngay trên ứng dụng để bắt đầu bán hàng và quản lý vận hành.'
       : 'Tenant của bạn hiện chưa có chi nhánh hoạt động.'}
 </Text>

 {signedInUser && (
   <View className="w-full bg-white border border-slate-200 rounded-3xl p-4 mt-6 shadow-sm">
     <Text className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-3">Bạn đang đăng nhập với</Text>
     <View className="flex-row items-center">
       {signedInUser.avatarUrl ? (
         <Image source={{uri: signedInUser.avatarUrl}} className="w-12 h-12 rounded-full bg-slate-100" />
       ) : (
         <View className="w-12 h-12 rounded-full bg-orange-50 items-center justify-center">
           <Ionicons name="person" size={22} color="#fa5908" />
         </View>
       )}
       <View className="flex-1 ml-3">
         <View className="flex-row items-center flex-wrap">
           <Text className="text-sm font-bold text-slate-800 mr-2">{signedInUser.name}</Text>
           {signedInUser.provider === 'zalo' && (
             <View className="bg-blue-50 px-2 py-0.5 rounded-full">
               <Text className="text-[9px] font-bold text-blue-600">ZALO</Text>
             </View>
           )}
         </View>
         <Text className="text-xs text-slate-500 mt-1" numberOfLines={1}>{signedInUser.email || 'Không có email'}</Text>
       </View>
     </View>
   </View>
 )}

 {hasTenantMembership === false && !loadError && (
   <>
     <TouchableOpacity
       disabled={tenantLimitReached}
       className={`mt-5 px-7 py-3.5 rounded-2xl flex-row items-center shadow-sm ${
         tenantLimitReached ? 'bg-slate-300 opacity-60' : 'bg-orange-500 active:bg-orange-600'
       }`}
       onPress={() => router.push('/(auth)/create-store')}
     >
       <Ionicons
         name={tenantLimitReached ? 'lock-closed-outline' : 'add-circle-outline'}
         size={19}
         color="white"
         style={{marginRight: 7}}
       />
       <Text className="text-white text-sm font-semibold">Tạo gian hàng ngay</Text>
     </TouchableOpacity>
     {tenantLimitReached && (
       <Text selectable className="mt-3 px-4 text-center text-[12px] font-medium text-amber-700 leading-relaxed">
         {tenantCreationLimit.message
           || `Bạn đã đạt giới hạn ${tenantCreationLimit.maxPerAccount} gian hàng cho mỗi tài khoản. Vui lòng sử dụng tài khoản khác để tạo thêm gian hàng.`}
       </Text>
     )}
   </>
 )}

 {loadError && (
   <TouchableOpacity
     className="mt-5 bg-orange-500 active:bg-orange-600 px-7 py-3 rounded-2xl flex-row items-center"
     onPress={() => setRefreshTrigger(prev => prev + 1)}
   >
     <Ionicons name="refresh" size={17} color="white" style={{marginRight: 6}} />
     <Text className="text-white text-sm font-semibold">Thử lại</Text>
   </TouchableOpacity>
 )}
 <TouchableOpacity 
 className="mt-5 bg-slate-800 active:bg-slate-700 px-8 py-3.5 rounded-2xl flex-row items-center shadow-sm"
 onPress={async () => {
    try {
      await supabase.auth.signOut();
      await AsyncStorage.removeItem('active_tenant_code');
      await AsyncStorage.removeItem('active_tenant_id');
      await AsyncStorage.removeItem('active_shop_id');
      await AsyncStorage.removeItem('active_shop_name');
      router.replace('/(auth)/login');
    } catch (e) {
      router.replace('/(auth)/login');
    }
 }}
 >
 <Ionicons name="log-out-outline" size={18} color="white" style={{marginRight: 6}} />
 <Text className="text-white text-sm font-semibold">Đăng xuất</Text>
 </TouchableOpacity>
 </View>
 </ScrollView>
 ) : (
 <ScrollView className="flex-1 my-6" showsVerticalScrollIndicator={false}>
 {branches.map(branch => {
 const isSelected = selectedBranchId === branch.id;
 const isActive = branch.isActive;

 return (
 <TouchableOpacity
 key={branch.id}
  className={`mb-4 p-4 rounded-3xl border-2 shadow-sm ${
  !isActive 
  ? 'bg-[#f1f5f9] border-slate-200 opacity-60'
  : (isSelected 
  ? 'bg-[#fff7ed] border-orange-500' 
  : 'bg-white border-slate-200')
 }`}
 onPress={() => isActive && setSelectedBranchId(branch.id)}
 disabled={isSyncing}
 >
  <View className="flex-row justify-between items-start">
  <View className="flex-row items-center flex-1 mr-4">
  <View className={`p-2 rounded-xl mr-3 ${
  isSelected ? 'bg-orange-100' : 'bg-slate-100'
  }`}>
  <Ionicons 
  name="storefront" 
  size={18} 
  color={isSelected ? '#fa5908' : '#64748b'} 
  />
  </View>
   <View className="flex-1">
   <View className="flex-row items-center flex-wrap">
     <Text className={`text-xs font-medium ${
     isSelected ? 'text-orange-500' : 'text-slate-800'
     }`}>
     {branch.name}
     </Text>
     {unreadCounts[branch.id] > 0 && (
       <View className="bg-red-500 px-1.5 py-0.5 rounded-full ml-1.5 justify-center items-center">
         <Text className="text-white text-[9px] font-black">{unreadCounts[branch.id]}</Text>
       </View>
     )}
   </View>
   <Text className="text-xs text-slate-455 mt-0.5">
   {branch.address}
   </Text>
   </View>
  </View>

  {isActive ? (
  isSelected && (
  <View className="bg-orange-500 w-5 h-5 rounded-full items-center justify-center">
  <Ionicons name="checkmark" size={12} color="white" />
  </View>
  )
  ) : (
  <View className="bg-slate-200 px-2 py-0.5 rounded-lg">
  <Text className="text-xxs font-medium text-slate-500">TẠM KHÓA</Text>
  </View>
  )}
  </View>
 </TouchableOpacity>
 );
})}
 </ScrollView>
 )}

 {/* 4. FOOTER ACTIONS & SYNC PROGRESS BAR */}
 <View className="w-full" style={{alignSelf: 'stretch'}}>
 {isSyncing ? (
 <View className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm mb-2 items-center w-full" style={{alignSelf: 'stretch'}}>
 <ActivityIndicator size="small" color="#fa5908" className="mb-2" />
 <Text className="text-slate-700 font-medium text-xs">Đang nạp dữ liệu hệ thống: {Math.round(syncProgress * 100)}%</Text>
 <View style={{alignSelf: 'stretch', height: 6, backgroundColor: '#f1f5f9', borderRadius: 3, overflow: 'hidden', marginTop: 8}}>
 <View style={{height: '100%', backgroundColor: '#fa5908', width: `${Math.min(100, Math.max(0, syncProgress * 100))}%`}} />
 </View>
 </View>
 ) : branches.length > 0 ? (
 <TouchableOpacity 
 className="bg-orange-500 active:bg-orange-600 py-4 rounded-2xl items-center shadow-lg shadow-orange-500/20 flex-row justify-center w-full"
 style={{alignSelf: 'stretch'}}
 onPress={handleStartSession}
 disabled={isLoading}
 >
 <Text className="text-white font-medium text-sm mr-1.5">Bắt đầu ca làm việc</Text>
 <Ionicons name="play" size={16} color="white" />
 </TouchableOpacity>
 ) : null}
 </View>

 <Modal
    visible={showShiftModal}
    animationType="fade"
    transparent={true}
    onRequestClose={() => setShowShiftModal(false)}
  >
    <View className="flex-1 justify-center items-center px-6">
      <Pressable
        className="absolute inset-0 bg-black/60"
        onPress={() => setShowShiftModal(false)}
      />
      <View className="bg-white w-full rounded-3xl p-6 shadow-2xl border border-slate-100 relative">
        <View className="items-center mb-4">
          <View className="bg-orange-50 p-3 rounded-full mb-3 border border-orange-100">
            <Ionicons name="wallet-outline" size={24} color="#fa5908" />
          </View>
          <Text className="text-base font-bold text-slate-800 text-center">Mở ca làm việc POS</Text>
          <Text className="text-xxs text-slate-400 text-center mt-1 leading-relaxed">
            Hệ thống đang bật chế độ Quản lý ca. Bạn cần khai báo số tiền mặt hiện có trong két trước khi tiếp tục.
          </Text>
        </View>

        <View className="mb-6">
          <Text className="text-xxs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
            Số tiền mặt đầu ca
          </Text>
          <View className="relative flex-row items-center bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5">
            <TextInput
              value={openingCashInput}
              onChangeText={(val) => {
                const num = val.replace(/\D/g, '');
                setOpeningCashInput(num ? Number(num).toLocaleString('vi-VN') : '0');
              }}
              keyboardType="numeric"
              className="flex-1 text-center text-lg font-bold text-slate-800"
              placeholder="0"
              style={{
                paddingVertical: 0,
                textAlignVertical: 'center',
                lineHeight: undefined,
                ...(Platform.OS === 'web' ? { outlineStyle: 'none' } as any : {})
              }}
            />
            <Text className="text-sm font-semibold text-slate-400 ml-2">đ</Text>
          </View>
        </View>

        <View className="flex-row gap-3">
          <TouchableOpacity
            className="flex-1 py-3 rounded-xl border border-slate-200 bg-slate-50 items-center"
            onPress={handleSkipShift}
            disabled={isShiftLoading}
          >
            <Text className="text-slate-500 font-semibold text-xs">Bỏ qua</Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="flex-1 py-3 rounded-xl bg-orange-500 items-center justify-center flex-row"
            onPress={handleConfirmShift}
            disabled={isShiftLoading}
          >
            {isShiftLoading ? (
              <ActivityIndicator size="small" color="white" />
            ) : (
              <Text className="text-white font-semibold text-xs">Xác nhận</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </View>
  </Modal>

 </SafeAreaView>
 );
}
