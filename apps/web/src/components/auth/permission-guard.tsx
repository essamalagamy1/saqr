'use client';

import React from 'react';
import Link from 'next/link';
import { ShieldAlert, ArrowRight } from 'lucide-react';
import { PermissionKey } from '@/lib/permissions';
import { usePermissions } from './permission-context';

interface PermissionGuardProps {
  permission: PermissionKey;
  children: React.ReactNode;
}

export function PermissionGuard({ permission, children }: PermissionGuardProps) {
  const { loading, can } = usePermissions();

  if (loading) {
    return (
      <div className="flex min-h-[45vh] items-center justify-center text-xs text-slate-400">
        جاري التحقق من الصلاحيات...
      </div>
    );
  }

  if (!can(permission)) {
    return (
      <div className="flex min-h-[55vh] items-center justify-center p-4">
        <div className="w-full max-w-md rounded-xl border border-red-500/20 bg-[#0d131f] p-6 text-center shadow-xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-red-500/30 bg-red-500/10 text-red-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h2 className="text-base font-bold text-white">غير مصرح لك بالوصول</h2>
          <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">
            لا يملك حسابك الصلاحية المطلوبة لفتح هذه الصفحة. يمكنك التواصل مع مدير النظام لتعديل صلاحياتك.
          </p>
          <div className="mt-5 flex justify-center">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            >
              <ArrowRight className="h-3.5 w-3.5" />
              <span>العودة للوحة الرئيسية</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
