// src/lib/permissions.ts
import { UserRole, UserProfile } from '../context/AuthContext';

export function canEdit(role: UserRole | undefined | null): boolean {
  if (!role) return false;
  return role === 'admin' || role === 'owner' || role === 'staff';
}

export function canManageUsers(role: UserRole | undefined | null): boolean {
  if (!role) return false;
  return role === 'admin' || role === 'owner';
}

const ADMIN_ONLY_PAGES = ['users', 'activity'];

export function isAdmin(role: UserRole | undefined | null): boolean {
  return role === 'admin';
}

export const buildPagePermission = (pageKey: string, mode: 'view' | 'edit' | 'delete') => `${pageKey}:${mode}`;

export function hasPermissionInList(
  perms: string[] | undefined | null,
  pageKey: string,
  mode: 'view' | 'edit' | 'delete'
): boolean {
  const list = perms || [];

  if (mode === 'view') {
    return (
      list.includes(pageKey) ||
      list.includes(buildPagePermission(pageKey, 'view')) ||
      list.includes(buildPagePermission(pageKey, 'edit'))
    );
  }

  if (mode === 'edit') return list.includes(buildPagePermission(pageKey, 'edit'));

  if (mode === 'delete') return list.includes(buildPagePermission(pageKey, 'delete'));

  return false;
}

export function hasPagePermission(
  profile: UserProfile | undefined | null,
  pageKey: string,
  mode: 'view' | 'edit' | 'delete'
): boolean {
  if (!profile) return false;
  if (ADMIN_ONLY_PAGES.includes(pageKey)) {
    return profile.role === 'admin' || profile.role === 'owner';
  }
  if (profile.role === 'admin' || profile.role === 'owner') return true;
  if (mode === 'view' && profile.role === 'viewer') return true;

  return hasPermissionInList(profile.page_permissions, pageKey, mode);
}

export function canAccessPage(profile: UserProfile | undefined | null, pageKey: string): boolean {
  return hasPagePermission(profile, pageKey, 'view');
}

export function canEditPage(profile: UserProfile | undefined | null, pageKey: string): boolean {
  return hasPagePermission(profile, pageKey, 'edit');
}

export function canDeletePage(profile: UserProfile | undefined | null, pageKey: string): boolean {
  return hasPagePermission(profile, pageKey, 'delete');
}
