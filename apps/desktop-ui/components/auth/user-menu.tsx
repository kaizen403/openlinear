"use client";

import { LogOut } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

export function UserMenu() {
  const { user, isLoading, isAuthenticated, logout } = useAuth();

  if (isLoading) {
    return (
      <div className="w-8 h-8 rounded-full bg-linear-bg-tertiary animate-pulse" />
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-2">
        {user?.avatarUrl && (
          <img
            src={user.avatarUrl}
            alt={user.username}
            className="w-8 h-8 rounded-full object-cover ring-1 ring-linear-border"
          />
        )}
        <span className="text-sm font-medium">{user?.username}</span>
      </div>
      <button
        onClick={logout}
        className="p-2 rounded-sm hover:bg-linear-bg-tertiary transition-colors"
        title="Sign out"
      >
        <LogOut className="w-4 h-4 text-linear-text-secondary" />
      </button>
    </div>
  );
}
