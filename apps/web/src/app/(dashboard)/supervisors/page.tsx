'use client';

import React, { useEffect, useState, useMemo } from 'react';
import {
  UserCog,
  Plus,
  Edit3,
  Trash2,
  Shield,
  ShieldCheck,
  Building2,
  CheckCircle2,
  XCircle,
  Eye,
  EyeOff,
  Loader2,
  X,
  RefreshCw,
  Search,
  Lock,
} from 'lucide-react';
import { api } from '@/lib/api';
import { PermissionGuard } from '@/components/auth/permission-guard';
import { usePermissions } from '@/components/auth/permission-context';
import {
  ALL_PERMISSION_KEYS,
  PERMISSION_GROUPS,
  PERMISSION_PRESETS,
  PermissionKey,
} from '@/lib/permissions';

interface SupervisorItem {
  id: string;
  company_id: string;
  name: string;
  email: string;
  role: string;
  permissions: Record<string, boolean>;
  allowed_branch_ids: string[];
  is_active: boolean;
  created_at: string;
}

interface BranchItem {
  id: string;
  name: string;
  city?: string;
}

function SupervisorsContent() {
  const { user: currentUser, isAdmin, can, refreshUser } = usePermissions();
  const canManage = can('users.manage');

  const [supervisors, setSupervisors] = useState<SupervisorItem[]>([]);
  const [branches, setBranches] = useState<BranchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingUser, setEditingUser] = useState<SupervisorItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Form fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'supervisor' | 'admin'>('supervisor');
  const [isActive, setIsActive] = useState(true);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [branchScopeMode, setBranchScopeMode] = useState<'all' | 'selected'>('all');
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);

  const fetchData = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [usersData, branchesData] = await Promise.all([
        api.get<SupervisorItem[]>('/users/'),
        api.get<BranchItem[]>('/branches/').catch(() => []),
      ]);
      setSupervisors(Array.isArray(usersData) ? usersData : []);
      setBranches(Array.isArray(branchesData) ? branchesData : []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر تحميل قائمة المشرفين.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const branchNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const b of branches) {
      map[b.id] = b.name;
    }
    return map;
  }, [branches]);

  const filteredSupervisors = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return supervisors;
    return supervisors.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.role === 'admin' ? 'مدير' : 'مشرف').includes(q)
    );
  }, [supervisors, search]);

  const openCreateModal = () => {
    setEditingUser(null);
    setName('');
    setEmail('');
    setPassword('');
    setRole('supervisor');
    setIsActive(true);
    setPermissions({
      'dashboard.view': true,
      'live.view': true,
      'detections.view': true,
    });
    setBranchScopeMode('all');
    setSelectedBranches([]);
    setShowPassword(false);
    setModalError('');
    setShowModal(true);
  };

  const openEditModal = (u: SupervisorItem) => {
    setEditingUser(u);
    setName(u.name);
    setEmail(u.email);
    setPassword('');
    setRole(u.role === 'admin' ? 'admin' : 'supervisor');
    setIsActive(u.is_active);
    setPermissions({ ...(u.permissions || {}) });
    const allowed = Array.isArray(u.allowed_branch_ids) ? u.allowed_branch_ids : [];
    setBranchScopeMode(allowed.length > 0 ? 'selected' : 'all');
    setSelectedBranches(allowed);
    setShowPassword(false);
    setModalError('');
    setShowModal(true);
  };

  const applyPreset = (keys: PermissionKey[]) => {
    const next: Record<string, boolean> = {};
    for (const k of ALL_PERMISSION_KEYS) {
      next[k] = keys.includes(k);
    }
    setPermissions(next);
  };

  const clearAllPermissions = () => {
    setPermissions({});
  };

  const togglePermission = (key: PermissionKey) => {
    setPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleGroup = (keys: PermissionKey[], enable: boolean) => {
    setPermissions((prev) => {
      const next = { ...prev };
      for (const k of keys) {
        next[k] = enable;
      }
      return next;
    });
  };

  const toggleBranch = (branchId: string) => {
    setSelectedBranches((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setModalError('');

    if (!name.trim() || !email.trim()) {
      setModalError('الاسم والبريد الإلكتروني مطلوبان.');
      return;
    }
    if (!editingUser && password.trim().length < 6) {
      setModalError('كلمة المرور يجب أن تكون 6 أحرف على الأقل.');
      return;
    }
    if (editingUser && password.trim().length > 0 && password.trim().length < 6) {
      setModalError('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.');
      return;
    }
    if (role !== 'admin' && branchScopeMode === 'selected' && selectedBranches.length === 0) {
      setModalError('يرجى اختيار فرع واحد على الأقل أو التبديل إلى "جميع الفروع".');
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, any> = {
        name: name.trim(),
        email: email.trim(),
        role,
        is_active: isActive,
        permissions: role === 'admin' ? {} : permissions,
        allowed_branch_ids:
          role === 'admin' || branchScopeMode === 'all' ? [] : selectedBranches,
      };
      if (password.trim()) {
        payload.password = password.trim();
      }

      if (editingUser) {
        await api.patch(`/users/${editingUser.id}`, payload);
      } else {
        await api.post('/users/', payload);
      }

      setShowModal(false);
      await fetchData();
      if (editingUser && editingUser.id === currentUser?.id) {
        await refreshUser();
      }
    } catch (err: any) {
      setModalError(err?.message || 'حدث خطأ أثناء حفظ بيانات المشرف.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (u: SupervisorItem) => {
    if (!canManage) return;
    try {
      await api.patch(`/users/${u.id}/status`, { is_active: !u.is_active });
      await fetchData();
    } catch (err: any) {
      alert(err?.message || 'تعذر تحديث حالة الحساب.');
    }
  };

  const handleDelete = async (u: SupervisorItem) => {
    if (!canManage) return;
    if (!confirm(`هل أنت متأكد من حذف حساب "${u.name}" (${u.email}) نهائياً؟`)) return;
    try {
      await api.delete(`/users/${u.id}`);
      await fetchData();
    } catch (err: any) {
      alert(err?.message || 'تعذر حذف المشرف.');
    }
  };

  const countEnabledPerms = (perms?: Record<string, boolean>) => {
    if (!perms) return 0;
    return ALL_PERMISSION_KEYS.filter((k) => Boolean(perms[k])).length;
  };

  const stats = useMemo(() => {
    const total = supervisors.length;
    const active = supervisors.filter((u) => u.is_active).length;
    const admins = supervisors.filter((u) => u.role === 'admin').length;
    const branchRestricted = supervisors.filter(
      (u) => u.role !== 'admin' && Array.isArray(u.allowed_branch_ids) && u.allowed_branch_ids.length > 0
    ).length;
    return { total, active, admins, branchRestricted };
  }, [supervisors]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white">
              إدارة المشرفين والصلاحيات
            </h1>
            <span className="rounded-md border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-400">
              RBAC
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            إضافة مشرفين وتحديد صلاحياتهم الدقيقة ونطاق الفروع المسموح لهم بمتابعتها
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={fetchData}
            className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
          >
            <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
            <span>تحديث</span>
          </button>
          {canManage && (
            <button
              onClick={openCreateModal}
              className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>إضافة مشرف جديد</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4">
          <p className="text-[11px] text-slate-400">إجمالي الحسابات</p>
          <p className="mt-1 text-2xl font-bold text-white font-mono">{stats.total}</p>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4">
          <p className="text-[11px] text-slate-400">حسابات نشطة</p>
          <p className="mt-1 text-2xl font-bold text-emerald-400 font-mono">{stats.active}</p>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4">
          <p className="text-[11px] text-slate-400">مدراء النظام</p>
          <p className="mt-1 text-2xl font-bold text-amber-400 font-mono">{stats.admins}</p>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4">
          <p className="text-[11px] text-slate-400">مشرفين مقيدين بفروع</p>
          <p className="mt-1 text-2xl font-bold text-sky-400 font-mono">{stats.branchRestricted}</p>
        </div>
      </div>

      {/* Search Bar */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث بالاسم أو البريد الإلكتروني..."
            className="w-full rounded-md border border-slate-800 bg-[#0d131f] py-2 pr-9 pl-3 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
          />
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Supervisors Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0d131f]">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>جاري تحميل قائمة المشرفين...</span>
          </div>
        ) : filteredSupervisors.length === 0 ? (
          <div className="py-14 text-center text-xs text-slate-400">
            لا توجد حسابات مطابقة للبحث.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800/80 bg-slate-900/50 text-[11px] text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">المشرف</th>
                  <th className="px-4 py-3 font-medium">الدور</th>
                  <th className="px-4 py-3 font-medium">نطاق الفروع</th>
                  <th className="px-4 py-3 font-medium">الصلاحيات</th>
                  <th className="px-4 py-3 font-medium">الحالة</th>
                  {canManage && <th className="px-4 py-3 font-medium text-left">إجراءات</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredSupervisors.map((u) => {
                  const isSelf = u.id === currentUser?.id;
                  const isTargetAdmin = u.role === 'admin';
                  const allowed = Array.isArray(u.allowed_branch_ids) ? u.allowed_branch_ids : [];
                  const canEditTarget = canManage && (!isTargetAdmin || isAdmin);

                  return (
                    <tr key={u.id} className="hover:bg-slate-800/25 transition">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-xs font-bold ${
                              isTargetAdmin
                                ? 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                                : 'border-sky-500/30 bg-sky-500/10 text-sky-400'
                            }`}
                          >
                            {u.name?.slice(0, 1).toUpperCase() || 'U'}
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5 font-semibold text-white">
                              <span>{u.name}</span>
                              {isSelf && (
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                  أنت
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-400 font-mono" dir="ltr">
                              {u.email}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        {isTargetAdmin ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                            <ShieldCheck className="h-3 w-3" />
                            مدير النظام
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                            <Shield className="h-3 w-3" />
                            مشرف
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        {isTargetAdmin || allowed.length === 0 ? (
                          <span className="text-[11px] text-slate-300">جميع الفروع</span>
                        ) : (
                          <div className="flex flex-wrap gap-1 max-w-[220px]">
                            {allowed.map((bid) => (
                              <span
                                key={bid}
                                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                              >
                                <Building2 className="h-2.5 w-2.5 text-sky-400" />
                                {branchNameMap[bid] || 'فرع'}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        {isTargetAdmin ? (
                          <span className="text-[11px] font-medium text-emerald-400">
                            كافة الصلاحيات
                          </span>
                        ) : (
                          <span className="font-mono text-[11px] text-slate-300">
                            {countEnabledPerms(u.permissions)} / {ALL_PERMISSION_KEYS.length} صلاحية
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        {u.is_active ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" />
                            نشط
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400">
                            <XCircle className="h-3 w-3" />
                            معطل
                          </span>
                        )}
                      </td>

                      {canManage && (
                        <td className="px-4 py-3 text-left">
                          <div className="flex items-center justify-end gap-1.5">
                            {canEditTarget && (
                              <button
                                onClick={() => openEditModal(u)}
                                title="تعديل الصلاحيات والبيانات"
                                className="rounded border border-slate-700 bg-slate-800/70 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white transition"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {canEditTarget && !isSelf && (
                              <button
                                onClick={() => handleToggleActive(u)}
                                title={u.is_active ? 'تعطيل الحساب' : 'تفعيل الحساب'}
                                className={`rounded border p-1.5 transition ${
                                  u.is_active
                                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                }`}
                              >
                                {u.is_active ? (
                                  <Lock className="h-3.5 w-3.5" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                            {canEditTarget && !isSelf && (
                              <button
                                onClick={() => handleDelete(u)}
                                title="حذف المشرف"
                                className="rounded border border-red-500/30 bg-red-500/10 p-1.5 text-red-400 hover:bg-red-500/20 transition"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => !saving && setShowModal(false)}
        >
          <div
            className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#0d131f] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/20 bg-sky-500/10 text-sky-400">
                  <UserCog className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">
                    {editingUser ? `تعديل حساب: ${editingUser.name}` : 'إضافة مشرف جديد'}
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    حدد بيانات الدخول والفروع المسموحة والصلاحيات الدقيقة
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !saving && setShowModal(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Basic Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">الاسم الكامل</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="مثال: أحمد محمد"
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">البريد الإلكتروني</label>
                  <input
                    type="email"
                    required
                    dir="ltr"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="supervisor@smartoperation.tech"
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    {editingUser ? 'كلمة مرور جديدة (اختياري)' : 'كلمة المرور'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required={!editingUser}
                      minLength={editingUser ? 0 : 6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={editingUser ? 'اتركه فارغاً بدون تغيير' : '6 أحرف على الأقل'}
                      className="w-full rounded-md border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white focus:border-sky-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      className="absolute left-2.5 top-2 text-slate-400 hover:text-white"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="flex items-end gap-3">
                  {isAdmin && (
                    <div className="flex-1">
                      <label className="mb-1 block text-xs font-medium text-slate-300">نوع الحساب</label>
                      <select
                        value={role}
                        onChange={(e) => setRole(e.target.value as 'supervisor' | 'admin')}
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                      >
                        <option value="supervisor">مشرف بصلاحيات مخصصة</option>
                        <option value="admin">مدير نظام (كافة الصلاحيات)</option>
                      </select>
                    </div>
                  )}
                  <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200">
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="h-3.5 w-3.5 rounded accent-emerald-500"
                    />
                    <span>حساب نشط</span>
                  </label>
                </div>
              </div>

              {role === 'admin' ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                  حساب <strong>مدير النظام</strong> يملك جميع الصلاحيات تلقائياً على جميع الفروع بدون قيود.
                </div>
              ) : (
                <>
                  {/* Branch Scope Section */}
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Building2 className="h-4 w-4 text-sky-400" />
                        <h3 className="text-xs font-bold text-white">نطاق الفروع المسموح بها</h3>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setBranchScopeMode('all')}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium border transition ${
                            branchScopeMode === 'all'
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
                          }`}
                        >
                          جميع الفروع
                        </button>
                        <button
                          type="button"
                          onClick={() => setBranchScopeMode('selected')}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium border transition ${
                            branchScopeMode === 'selected'
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
                          }`}
                        >
                          فروع محددة فقط
                        </button>
                      </div>
                    </div>

                    {branchScopeMode === 'selected' && (
                      branches.length === 0 ? (
                        <p className="text-[11px] text-slate-400">لا توجد فروع مسجلة حالياً.</p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 pt-1">
                          {branches.map((b) => {
                            const checked = selectedBranches.includes(b.id);
                            return (
                              <label
                                key={b.id}
                                className={`flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition ${
                                  checked
                                    ? 'border-sky-500/50 bg-sky-500/10 text-white'
                                    : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleBranch(b.id)}
                                  className="h-3.5 w-3.5 rounded accent-sky-500"
                                />
                                <span className="truncate">{b.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      )
                    )}
                  </div>

                  {/* Quick Presets */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white">قوالب صلاحيات سريعة</span>
                      <button
                        type="button"
                        onClick={clearAllPermissions}
                        className="text-[11px] text-slate-400 hover:text-red-400 transition"
                      >
                        إلغاء جميع الصلاحيات
                      </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {PERMISSION_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyPreset(preset.permissions)}
                          className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-right hover:border-sky-500/50 hover:bg-sky-500/10 transition"
                        >
                          <div className="text-[11px] font-semibold text-white">{preset.label}</div>
                          <div className="mt-0.5 text-[10px] text-slate-400 line-clamp-2">
                            {preset.description}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Granular Permissions Matrix */}
                  <div className="space-y-3">
                    {PERMISSION_GROUPS.map((group) => {
                      const groupKeys = group.permissions.map((p) => p.key);
                      const allChecked = groupKeys.every((k) => Boolean(permissions[k]));
                      return (
                        <div
                          key={group.id}
                          className="rounded-lg border border-slate-800 bg-slate-950/50 p-3.5"
                        >
                          <div className="mb-2.5 flex items-center justify-between border-b border-slate-800/70 pb-2">
                            <h4 className="text-xs font-bold text-slate-200">{group.title}</h4>
                            <button
                              type="button"
                              onClick={() => toggleGroup(groupKeys, !allChecked)}
                              className="text-[11px] font-medium text-sky-400 hover:text-sky-300 transition"
                            >
                              {allChecked ? 'إلغاء القسم' : 'تحديد القسم بالكامل'}
                            </button>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {group.permissions.map((perm) => {
                              const checked = Boolean(permissions[perm.key]);
                              return (
                                <label
                                  key={perm.key}
                                  className={`flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition ${
                                    checked
                                      ? 'border-emerald-500/40 bg-emerald-500/10'
                                      : 'border-slate-800/80 bg-slate-900/40 hover:border-slate-700'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => togglePermission(perm.key)}
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded accent-emerald-500"
                                  />
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-white">{perm.label}</div>
                                    <div className="text-[10px] text-slate-400 leading-relaxed">
                                      {perm.description}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {modalError && (
                <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {modalError}
                </div>
              )}

              {/* Modal Footer */}
              <div className="flex items-center justify-end gap-2 border-t border-slate-800/80 pt-3">
                <button
                  type="button"
                  onClick={() => !saving && setShowModal(false)}
                  disabled={saving}
                  className="rounded-md border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 transition"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-60 transition"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{editingUser ? 'حفظ التعديلات' : 'إنشاء حساب المشرف'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SupervisorsPage() {
  return (
    <PermissionGuard permission="users.view">
      <SupervisorsContent />
    </PermissionGuard>
  );
}
