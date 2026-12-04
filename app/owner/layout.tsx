import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { OWNER_COOKIE, readOwnerToken } from '@/lib/ownerSession';
import DashHeader from '@/components/owner/DashHeader';
import BottomNav from '@/components/owner/BottomNav';

export default async function OwnerLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const isOwner = !!(await readOwnerToken(cookieStore.get(OWNER_COOKIE)?.value));
  if (!isOwner) redirect('/login');

  return (
    <div className="min-h-screen bg-surface-2">
      <DashHeader />
      <main className="pb-16">{children}</main>
      <BottomNav />
    </div>
  );
}
