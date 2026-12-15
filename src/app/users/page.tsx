// src/app/users/page.tsx
'use client';

import { useState, useEffect } from 'react';
import { useAuth, UserProfile, UserRole, UserStatus } from '../../context/AuthContext';
import { canManageUsers } from '../../lib/permissions';
import { supabase } from '../../lib/supabase';
import { logAudit, describeChanges } from '../../lib/audit';

const roleLabels: Record<UserRole, string> = {
  admin: 'ผู้ดูแลระบบสูงสุด',
  owner: 'เจ้าของหอพัก',
  staff: 'พนักงาน',
  viewer: 'ผู้เข้าชมข้อมูล',
};

const statusLabels: Record<UserStatus, string> = {
  pending: 'รออนุมัติ',
  active: 'ปกติ',
  disabled: 'ระงับการใช้งาน',
};

const pageList = [
  { key: 'dashboard', name: 'Dashboard' },
  { key: 'rooms', name: 'ผังห้องพัก' },
  { key: 'available_rooms', name: 'ห้องว่างพร้อมจอง' },
  { key: 'waitlists', name: 'จองไม่ระบุห้อง' },
  { key: 'bookings', name: 'การจองระบุห้อง' },
  { key: 'renewal_check', name: 'สอบถามต่อสัญญา' },
];

const buildPagePermission = (pageKey: string, mode: 'view' | 'edit' | 'delete') => `${pageKey}:${mode}`;

const hasPagePermission = (perms: string[] = [], pageKey: string, mode: 'view' | 'edit' | 'delete') => {
  if (mode === 'view') {
    return (
      perms.includes(pageKey) ||
      perms.includes(buildPagePermission(pageKey, 'view')) ||
      perms.includes(buildPagePermission(pageKey, 'edit'))
    );
  }
  if (mode === 'edit') {
    return perms.includes(buildPagePermission(pageKey, 'edit'));
  }
  // delete
  if (mode === 'delete') {
    return perms.includes(buildPagePermission(pageKey, 'delete'));
  }
  return false;
};

export default function UsersManagementPage() {
  const { profile } = useAuth();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [selectedStaff, setSelectedStaff] = useState<UserProfile | null>(null);

  // ดึงข้อมูลผู้ใช้งานทั้งหมด
  const fetchUsers = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('user_profiles')
      .select('*')
      .order('created_at', { ascending: false });

    if (data) {
      // หากผู้ใช้ปัจจุบันเป็น owner ให้กรองไม่ให้เห็นผู้ใช้ที่เป็น admin
      if (profile?.role === 'owner') {
        setUsers((data as UserProfile[]).filter((u) => u.role !== 'admin'));
      } else {
        setUsers(data as UserProfile[]);
      }
    }
    setLoading(false);
  };

  useEffect(() => {
    if (profile && canManageUsers(profile.role)) {
      fetchUsers();
    }
  }, [profile]);

  // ป้องกันการเข้าถึงสำหรับผู้ไม่มีสิทธิ์
  if (!profile || !canManageUsers(profile.role)) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-11 h-11 rounded-xl bg-red-50 border border-red-200/70 text-red-600 flex items-center justify-center mb-4">
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
          </svg>
        </div>
        <h2 className="text-xl font-semibold text-[#0A2647] mb-1.5">ไม่มีสิทธิ์เข้าถึง</h2>
        <p className="text-sm text-slate-500 max-w-md">เฉพาะผู้ดูแลระบบหรือเจ้าของหอพักเท่านั้นที่สามารถจัดการข้อมูลผู้ใช้ได้</p>
      </div>
    );
  }

  // อัพเดทบทบาท (Role)
  const handleUpdateRole = async (userId: string, newRole: UserRole) => {
    setActionLoading(userId);
    let initialPerms: string[] = [];
    
    if (newRole === 'staff') {
      // Staff ได้สิทธิ์แก้ไขและดูทั้งหมด
      initialPerms = pageList.flatMap(page => [
        buildPagePermission(page.key, 'view'),
        buildPagePermission(page.key, 'edit'),
      ]);
    }
    // viewer ไม่มี page_permissions (ดูได้ทั้งหมดจากบทบาท แต่แก้ไขไม่ได้)
    
    const updatePayload = { role: newRole, page_permissions: initialPerms };
    const { error } = await supabase
      .from('user_profiles')
      .update(updatePayload)
      .eq('id', userId);

    if (!error) {
      await logAudit(profile, 'user_profiles', 'update', userId, 'อัปเดตบทบาทผู้ใช้', describeChanges(updatePayload));
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, role: newRole, page_permissions: initialPerms } : u))
      );
      // หากกำลังแก้ไข permission ของคนนี้อยู่ให้ปิดหรืออัพเดท
      if (selectedStaff?.id === userId) {
        setSelectedStaff(null);
      }
    }
    setActionLoading(null);
  };

  // อัพเดทสถานะ (Status)
  const handleUpdateStatus = async (userId: string, newStatus: UserStatus) => {
    setActionLoading(userId);
    const updatePayload = { status: newStatus };
    const { error } = await supabase
      .from('user_profiles')
      .update(updatePayload)
      .eq('id', userId);

    if (!error) {
      await logAudit(profile, 'user_profiles', 'update', userId, 'อัปเดตสถานะผู้ใช้', describeChanges(updatePayload));
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, status: newStatus } : u))
      );
    }
    setActionLoading(null);
  };

  // อัพเดทสิทธิ์หน้าของ Staff
  const handleTogglePermission = async (
    staffId: string,
    pageKey: string,
    mode: 'view' | 'edit' | 'delete',
    currentPerms: string[]
  ) => {
    let newPerms = [...currentPerms];
    const viewKey = buildPagePermission(pageKey, 'view');
    const editKey = buildPagePermission(pageKey, 'edit');
    const deleteKey = buildPagePermission(pageKey, 'delete');
    const hasView = hasPagePermission(newPerms, pageKey, 'view');
    const hasEdit = hasPagePermission(newPerms, pageKey, 'edit');

    if (mode === 'view') {
      if (hasView) {
        newPerms = newPerms.filter((p) => p !== pageKey && p !== viewKey && p !== editKey);
      } else {
        if (!newPerms.includes(viewKey)) newPerms.push(viewKey);
      }
    } else if (mode === 'edit') {
      if (hasEdit) {
        newPerms = newPerms.filter((p) => p !== editKey);
      } else {
        if (!newPerms.includes(viewKey)) newPerms.push(viewKey);
        if (!newPerms.includes(editKey)) newPerms.push(editKey);
      }
    } else if (mode === 'delete') {
      // toggle delete permission; ensure view exists when granting delete
      const hasDelete = hasPagePermission(newPerms, pageKey, 'delete');
      if (hasDelete) {
        newPerms = newPerms.filter((p) => p !== deleteKey);
      } else {
        if (!newPerms.includes(viewKey)) newPerms.push(viewKey);
        if (!newPerms.includes(deleteKey)) newPerms.push(deleteKey);
      }
    }

    const updatePayload = { page_permissions: newPerms };
    const { error } = await supabase
      .from('user_profiles')
      .update(updatePayload)
      .eq('id', staffId);

    if (!error) {
      await logAudit(profile, 'user_profiles', 'update', staffId, 'อัปเดตสิทธิ์การเข้าถึงของพนักงาน', describeChanges(updatePayload));
      setUsers((prev) =>
        prev.map((u) => (u.id === staffId ? { ...u, page_permissions: newPerms } : u))
      );
      if (selectedStaff?.id === staffId) {
        setSelectedStaff((prev) => (prev ? { ...prev, page_permissions: newPerms } : null));
      }
    }
  };

  const pendingCount = users.filter((u) => u.status === 'pending').length;

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0A2647] tracking-tight">จัดการสิทธิ์และผู้ใช้งาน</h1>
          <p className="text-sm text-slate-500 mt-1">
            อนุมัติผู้ใช้งานใหม่ กำหนดบทบาท และสิทธิ์การเข้าถึงแต่ละหน้า
            {!loading && (
              <span className="ml-2 text-slate-400 tabular-nums">
                · ทั้งหมด {users.length} บัญชี{pendingCount > 0 ? ` (รออนุมัติ ${pendingCount})` : ''}
              </span>
            )}
          </p>
        </div>
        <button
          onClick={fetchUsers}
          disabled={loading}
          className="self-start sm:self-auto px-3.5 py-2 bg-white border border-slate-200 text-slate-700 text-sm font-medium rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-[background-color,border-color,transform] duration-150 flex items-center gap-2 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
        >
          <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
          </svg>
          รีเฟรช
        </button>
      </div>

      {loading ? (
        <div className="min-h-[40vh] flex items-center justify-center">
          <div className="w-8 h-8 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* List Section */}
          <div className="lg:col-span-2">
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/80 border-b border-slate-200/70 text-slate-500 font-medium text-xs">
                      <th className="py-3.5 px-5">ผู้ใช้งาน</th>
                      <th className="py-3.5 px-5">บทบาท</th>
                      <th className="py-3.5 px-5">สถานะ</th>
                      <th className="py-3.5 px-5 text-right">การจัดการ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {users.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-12 text-center text-sm text-slate-400">
                          ไม่พบข้อมูลผู้ใช้งานในระบบ
                        </td>
                      </tr>
                    ) : (
                      users.map((user) => {
                        const isSelf = user.id === profile.id;
                        const isUserAdmin = user.role === 'admin';
                        const isPending = user.status === 'pending';
                        const avatarChar = (user.user_name || 'U').charAt(0).toUpperCase();
                        const isStaff = user.role === 'staff';
                        const isSelected = selectedStaff?.id === user.id;

                        return (
                          <tr
                            key={user.id}
                            className={`transition-colors duration-150 ${
                              isSelected ? 'bg-slate-50/90' : 'hover:bg-slate-50/60'
                            }`}
                          >
                            <td className="py-3.5 px-5">
                              <div className="flex items-center gap-3">
                                <div className="w-9 h-9 rounded-full bg-slate-100 border border-slate-200/70 text-[#0A2647] flex items-center justify-center text-sm font-semibold shrink-0">
                                  {avatarChar}
                                </div>
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-slate-800 truncate flex items-center gap-2">
                                    <span className="truncate">{user.user_name}</span>
                                    {isSelf && (
                                      <span className="text-xs bg-slate-100 text-slate-600 border border-slate-200/80 px-2 py-0.5 rounded-md font-medium shrink-0">
                                        คุณ
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-400 truncate mt-0.5">{user.email}</div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3.5 px-5">
                              {isSelf || (profile.role === 'owner' && isUserAdmin) ? (
                                <span className="text-sm text-slate-700 font-medium">{roleLabels[user.role]}</span>
                              ) : (
                                <select
                                  value={user.role}
                                  onChange={(e) => handleUpdateRole(user.id, e.target.value as UserRole)}
                                  disabled={actionLoading === user.id}
                                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 transition-colors focus:outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 disabled:opacity-50"
                                >
                                  <option value="owner">{roleLabels.owner}</option>
                                  <option value="staff">{roleLabels.staff}</option>
                                  <option value="viewer">{roleLabels.viewer}</option>
                                </select>
                              )}
                            </td>
                            <td className="py-3.5 px-5">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border ${
                                  user.status === 'active'
                                    ? 'bg-emerald-50/70 text-emerald-700 border-emerald-200/70'
                                    : user.status === 'pending'
                                    ? 'bg-amber-50/80 text-amber-700 border-amber-200/70'
                                    : 'bg-red-50/70 text-red-700 border-red-200/70'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    user.status === 'active'
                                      ? 'bg-emerald-500'
                                      : user.status === 'pending'
                                      ? 'bg-amber-500'
                                      : 'bg-red-500'
                                  }`}
                                  aria-hidden="true"
                                />
                                {statusLabels[user.status]}
                              </span>
                            </td>
                            <td className="py-3.5 px-5 text-right">
                              <div className="flex items-center justify-end gap-2">
                                {isStaff && (
                                  <button
                                    onClick={() => setSelectedStaff(user)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 inline-flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30 ${
                                      isSelected
                                        ? 'bg-[#0A2647] border-[#0A2647] text-white'
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 6h9.75M10.5 6a1.5 1.5 0 1 1-3 0m3 0a1.5 1.5 0 1 0-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-9.75 0h9.75" />
                                    </svg>
                                    สิทธิ์หน้า
                                  </button>
                                )}

                                {!isSelf && !(profile.role === 'owner' && isUserAdmin) && (
                                  <>
                                    {isPending ? (
                                      <button
                                        onClick={() => handleUpdateStatus(user.id, 'active')}
                                        disabled={actionLoading === user.id}
                                        className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg transition-colors duration-150 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
                                      >
                                        อนุมัติ
                                      </button>
                                    ) : user.status === 'active' ? (
                                      <button
                                        onClick={() => handleUpdateStatus(user.id, 'disabled')}
                                        disabled={actionLoading === user.id}
                                        className="px-3 py-1.5 bg-white border border-red-200 hover:bg-red-50 text-red-600 text-xs font-medium rounded-lg transition-colors duration-150 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/30"
                                      >
                                        ระงับการใช้งาน
                                      </button>
                                    ) : (
                                      <button
                                        onClick={() => handleUpdateStatus(user.id, 'active')}
                                        disabled={actionLoading === user.id}
                                        className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-lg transition-colors duration-150 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                                      >
                                        เปิดใช้งานใหม่
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Granular Permission Panel (for Selected Staff) */}
          <div className="lg:col-span-1">
            {selectedStaff ? (
              <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 space-y-4 sticky top-6">
                <div className="flex justify-between items-start gap-3 pb-3 border-b border-slate-100">
                  <div className="min-w-0">
                    <h3 className="font-semibold text-base text-[#0A2647]">สิทธิ์การเข้าถึงเมนู</h3>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      พนักงาน: <span className="font-medium text-slate-700">{selectedStaff.user_name}</span>
                    </p>
                  </div>
                  <button
                    onClick={() => setSelectedStaff(null)}
                    aria-label="ปิดแผงกำหนดสิทธิ์"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                <div className="space-y-2.5">
                  {pageList.map((page) => {
                    const canView = hasPagePermission(selectedStaff.page_permissions || [], page.key, 'view');
                    const canEdit = hasPagePermission(selectedStaff.page_permissions || [], page.key, 'edit');
                    const canDelete = hasPagePermission(selectedStaff.page_permissions || [], page.key, 'delete');

                    return (
                      <div
                        key={page.key}
                        className={`rounded-xl border px-3.5 py-3 transition-colors duration-150 ${
                          canView
                            ? 'bg-slate-50/80 border-slate-200'
                            : 'bg-white border-slate-200/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2.5">
                          <span className="text-sm font-medium text-slate-800">{page.name}</span>
                          <span className="text-xs text-slate-400">
                            {canEdit ? 'แก้ไขและดูได้' : canView ? 'ดูอย่างเดียว' : 'ไม่มีสิทธิ์'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer hover:border-slate-300 transition-colors">
                            <input
                              type="checkbox"
                              checked={canView}
                              onChange={() =>
                                handleTogglePermission(
                                  selectedStaff.id,
                                  page.key,
                                  'view',
                                  selectedStaff.page_permissions || []
                                )
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0A2647]"
                            />
                            ดูได้
                          </label>

                          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer hover:border-slate-300 transition-colors">
                            <input
                              type="checkbox"
                              checked={canEdit}
                              onChange={() =>
                                handleTogglePermission(
                                  selectedStaff.id,
                                  page.key,
                                  'edit',
                                  selectedStaff.page_permissions || []
                                )
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0A2647]"
                            />
                            แก้ไขได้
                          </label>

                          {(page.key === 'waitlists' || page.key === 'bookings') && (
                            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer hover:border-slate-300 transition-colors">
                              <input
                                type="checkbox"
                                checked={canDelete}
                                onChange={() =>
                                  handleTogglePermission(
                                    selectedStaff.id,
                                    page.key,
                                    'delete',
                                    selectedStaff.page_permissions || []
                                  )
                                }
                                className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0A2647]"
                              />
                              ลบได้
                            </label>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="bg-slate-50/70 rounded-2xl border border-dashed border-slate-200 p-8 text-center sticky top-6">
                <div className="w-10 h-10 rounded-xl bg-white border border-slate-200/80 text-slate-400 flex items-center justify-center mx-auto mb-3">
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 6h9.75M10.5 6a1.5 1.5 0 1 1-3 0m3 0a1.5 1.5 0 1 0-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-9.75 0h9.75" />
                  </svg>
                </div>
                <p className="text-sm font-medium text-slate-700">ยังไม่ได้เลือกพนักงาน</p>
                <p className="text-xs text-slate-400 mt-1">
                  กดปุ่ม &ldquo;สิทธิ์หน้า&rdquo; ในตารางเพื่อกำหนดสิทธิ์เข้าถึงแต่ละหน้า
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
