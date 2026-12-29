export type PermissionKey =
  | 'dashboard.view'
  | 'live.view'
  | 'detections.view'
  | 'detections.review'
  | 'detections.export_zip'
  | 'detections.delete'
  | 'analytics.view'
  | 'cameras.view'
  | 'cameras.manage'
  | 'cameras.delete'
  | 'branches.view'
  | 'branches.manage'
  | 'ai_services.view'
  | 'ai_services.manage'
  | 'training.view'
  | 'training.run'
  | 'training.rollback'
  | 'users.view'
  | 'users.manage'
  | 'company.manage'
  | 'server.manage';

export interface PermissionDef {
  key: PermissionKey;
  label: string;
  description: string;
}

export interface PermissionGroup {
  id: string;
  title: string;
  permissions: PermissionDef[];
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    id: 'operations',
    title: 'لوحة العمليات والبث المباشر',
    permissions: [
      { key: 'dashboard.view', label: 'عرض لوحة العمليات', description: 'الدخول للصفحة الرئيسية والإحصائيات العامة' },
      { key: 'live.view', label: 'مشاهدة البث المباشر', description: 'فتح شاشة البث المباشر للكاميرات' },
      { key: 'analytics.view', label: 'عرض التحليلات والتقارير', description: 'الدخول لصفحة معدلات الامتثال والإحصائيات' },
    ],
  },
  {
    id: 'detections',
    title: 'سجل المخالفات والأحداث',
    permissions: [
      { key: 'detections.view', label: 'عرض سجل المخالفات', description: 'مشاهدة صور وتفاصيل حالات الرصد' },
      { key: 'detections.review', label: 'مراجعة واعتماد الرصد', description: 'تأكيد المخالفة أو تصنيفها كإنذار خاطئ أو تثبيتها' },
      { key: 'detections.export_zip', label: 'تنزيل صور الرصد (ZIP)', description: 'تصدير صور الرصد كملف مضغوط مقسم حسب المودل' },
      { key: 'detections.delete', label: 'حذف المخالفات', description: 'حذف مخالفة واحدة أو مسح سجل المخالفات' },
    ],
  },
  {
    id: 'cameras',
    title: 'الكاميرات والفروع',
    permissions: [
      { key: 'cameras.view', label: 'عرض الكاميرات', description: 'مشاهدة قائمة الكاميرات وحالة الاتصال' },
      { key: 'cameras.manage', label: 'إدارة الكاميرات و DVR', description: 'إضافة كاميرا، ربط DVR، وتعديل الاسم أو الفرع' },
      { key: 'cameras.delete', label: 'حذف الكاميرات', description: 'حذف كاميرا أو مسح الكاميرات' },
      { key: 'branches.view', label: 'عرض الفروع والمناطق', description: 'مشاهدة الفروع والمناطق المسجلة' },
      { key: 'branches.manage', label: 'إدارة الفروع والمناطق', description: 'إضافة أو حذف الفروع والمناطق' },
    ],
  },
  {
    id: 'ai_training',
    title: 'الذكاء الاصطناعي ومختبر التدريب',
    permissions: [
      { key: 'ai_services.view', label: 'عرض نماذج AI', description: 'مشاهدة النماذج النشطة وإعداداتها' },
      { key: 'ai_services.manage', label: 'تفعيل/إيقاف نماذج AI', description: 'تشغيل أو تعطيل خدمات الذكاء الاصطناعي' },
      { key: 'training.view', label: 'عرض مختبر التدريب', description: 'مشاهدة حالة النماذج وسجل مهام التدريب' },
      { key: 'training.run', label: 'تشغيل التدريب والاختبار', description: 'بدء تدريب جديد أو تدريب من الرصد أو إلغاء/إعادة مهمة' },
      { key: 'training.rollback', label: 'استرجاع إصدار سابق (Rollback)', description: 'إرجاع النموذج لنسخة احتياطية سابقة' },
    ],
  },
  {
    id: 'admin',
    title: 'الإدارة والمشرفين',
    permissions: [
      { key: 'users.view', label: 'عرض قائمة المشرفين', description: 'مشاهدة حسابات المشرفين وصلاحياتهم' },
      { key: 'users.manage', label: 'إدارة المشرفين والصلاحيات', description: 'إضافة وتعديل وتعطيل وحذف المشرفين وتحديد صلاحياتهم' },
      { key: 'company.manage', label: 'إعدادات الشركة', description: 'تعديل بيانات وإعدادات الشركة العامة' },
      { key: 'server.manage', label: 'إدارة ومراقبة السيرفر (PM2)', description: 'متابعة حالة السيرفر واللوجات وإعادة تشغيل الخدمات' },
    ],
  },
];

export const ALL_PERMISSION_KEYS: PermissionKey[] = PERMISSION_GROUPS.flatMap((g) =>
  g.permissions.map((p) => p.key)
);

export interface PermissionPreset {
  id: string;
  label: string;
  description: string;
  permissions: PermissionKey[];
}

export const PERMISSION_PRESETS: PermissionPreset[] = [
  {
    id: 'viewer',
    label: 'مشاهد فقط',
    description: 'متابعة البث والمخالفات والتحليلات بدون تعديل',
    permissions: ['dashboard.view', 'live.view', 'detections.view', 'analytics.view'],
  },
  {
    id: 'operator',
    label: 'مشرف تشغيل ومراجعة',
    description: 'متابعة البث ومراجعة المخالفات وتنزيل صور الرصد',
    permissions: [
      'dashboard.view',
      'live.view',
      'detections.view',
      'detections.review',
      'detections.export_zip',
      'analytics.view',
      'cameras.view',
      'branches.view',
    ],
  },
  {
    id: 'technical',
    label: 'مهندس كاميرات و AI',
    description: 'إدارة الكاميرات والفروع وتدريب نماذج الذكاء الاصطناعي',
    permissions: [
      'dashboard.view',
      'live.view',
      'detections.view',
      'detections.review',
      'detections.export_zip',
      'analytics.view',
      'cameras.view',
      'cameras.manage',
      'branches.view',
      'branches.manage',
      'ai_services.view',
      'ai_services.manage',
      'training.view',
      'training.run',
      'training.rollback',
    ],
  },
  {
    id: 'full_supervisor',
    label: 'كل الصلاحيات',
    description: 'منح جميع صلاحيات الداش بورد',
    permissions: ALL_PERMISSION_KEYS,
  },
];

export interface AuthUser {
  id: string;
  company_id: string;
  name: string;
  email: string;
  role: string;
  permissions: Record<string, boolean>;
  allowed_branch_ids: string[];
  is_active: boolean;
}

export function normalizeUserPermissions(raw: any): {
  permissions: Record<string, boolean>;
  allowed_branch_ids: string[];
} {
  let obj: Record<string, any> = {};
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw || '{}');
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object') {
    obj = raw;
  }

  const permissions: Record<string, boolean> = {};
  let allowed_branch_ids: string[] = [];

  for (const [k, v] of Object.entries(obj)) {
    if (k === '_allowed_branch_ids' && Array.isArray(v)) {
      allowed_branch_ids = v.filter((x): x is string => typeof x === 'string');
    } else if (typeof v === 'boolean') {
      permissions[k] = v;
    }
  }

  return { permissions, allowed_branch_ids };
}

export function hasPermission(user: AuthUser | null, key: PermissionKey): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return Boolean(user.permissions && user.permissions[key]);
}

export function hasAnyPermission(user: AuthUser | null, keys: PermissionKey[]): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return keys.some((k) => Boolean(user.permissions && user.permissions[k]));
}
