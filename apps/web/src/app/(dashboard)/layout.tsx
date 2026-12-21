'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sidebar } from '@/components/layout/sidebar';
import { Header } from '@/components/layout/header';
import { PermissionProvider } from '@/components/auth/permission-context';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('rased_token');
    if (!token || token.length < 20 || token === 'mock_jwt_token_for_demo') {
      router.replace('/login');
      return;
    }
    setAuthChecked(true);
  }, [router]);

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[#080c14] flex items-center justify-center text-slate-400 text-sm">
        جاري التحقق من الجلسة...
      </div>
    );
  }

  return (
    <PermissionProvider>
      <div className="min-h-screen bg-[#080c14] text-slate-100 flex flex-col antialiased selection:bg-sky-500/20 selection:text-sky-200">
        {/* Mobile Backdrop Overlay */}
        {mobileNavOpen && (
          <div
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 z-40 bg-black/80 backdrop-blur-xs lg:hidden transition-opacity"
          />
        )}

        {/* Responsive Sidebar (Off-canvas on mobile, fixed on desktop) */}
        <Sidebar
          isOpen={mobileNavOpen}
          onClose={() => setMobileNavOpen(false)}
        />

        {/* Main Content Area */}
        <div className="flex min-h-screen flex-col lg:mr-64 min-w-0 transition-all">
          <Header onToggleMobileNav={() => setMobileNavOpen((prev) => !prev)} />
          <main className="flex-1 p-4 sm:p-6 lg:p-8 min-w-0 max-w-[1600px] w-full mx-auto">
            {children}
          </main>
        </div>
      </div>
    </PermissionProvider>
  );
}
