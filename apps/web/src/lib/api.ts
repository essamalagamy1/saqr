const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export function clearAuthSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem('rased_token');
    localStorage.removeItem('rased_access_token');
    localStorage.removeItem('rased_refresh_token');
    localStorage.removeItem('rased_user');
    localStorage.removeItem('rased_company_id');
  } catch {}
}

export function redirectToLogin(): void {
  if (typeof window === 'undefined') return;
  clearAuthSession();
  if (!window.location.pathname.startsWith('/login')) {
    window.location.replace('/login');
  }
}

export async function getValidToken(): Promise<string> {
  if (typeof window === 'undefined') return '';
  const token = localStorage.getItem('rased_token');
  if (!token || token.length < 20 || token === 'mock_jwt_token_for_demo') {
    return '';
  }
  return token;
}

export async function fetchApi<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const token = await getValidToken();

  let cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  if (cleanEndpoint.length > 1) {
    cleanEndpoint = cleanEndpoint.replace(/\/+$/, '');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${cleanEndpoint}`, {
    ...options,
    headers,
  });

  if (res.status === 401 && typeof window !== 'undefined') {
    redirectToLogin();
    throw new Error('انتهت صلاحية الجلسة. يرجى تسجيل الدخول.');
  }

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'حدث خطأ أثناء معالجة الطلب');
  }

  return data.data;
}

export const api = {
  get: <T>(endpoint: string) => fetchApi<T>(endpoint, { method: 'GET' }),
  post: <T>(endpoint: string, body: any) =>
    fetchApi<T>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
  put: <T>(endpoint: string, body: any) =>
    fetchApi<T>(endpoint, { method: 'PUT', body: JSON.stringify(body) }),
  patch: <T>(endpoint: string, body?: any) =>
    fetchApi<T>(endpoint, {
      method: 'PATCH',
      body: body ? JSON.stringify(body) : undefined,
    }),
  delete: <T>(endpoint: string) => fetchApi<T>(endpoint, { method: 'DELETE' }),
};
