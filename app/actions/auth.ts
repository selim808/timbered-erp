'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { OWNER_COOKIE, createOwnerToken, ownerCookieOptions } from '@/lib/ownerSession';

export async function ownerLogin(formData: FormData) {
  const pin = formData.get('pin') as string;

  if (!process.env.OWNER_PIN || pin !== process.env.OWNER_PIN) {
    return { error: 'Incorrect PIN' };
  }

  // "Remember this device": 180 days, renewed while used; otherwise 12 hours.
  const remember = formData.get('remember') !== '0';
  const cookieStore = await cookies();
  cookieStore.set(OWNER_COOKIE, await createOwnerToken(remember), ownerCookieOptions(remember));

  redirect('/owner/dashboard');
}

export async function ownerLogout() {
  const cookieStore = await cookies();
  cookieStore.delete(OWNER_COOKIE);
  redirect('/login');
}
