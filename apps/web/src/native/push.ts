import { API_BASE } from '../lib/api';
import { isNativeApp } from './platform';

// Push notifications: the app asks for permission, gets a device token from Firebase, and tells the API which signed-in
// person it belongs to. The API sends through Firebase when a notification is written (see notifyUsers).

const TOKEN_KEY = 'chabuka:push-token';

async function call(path: string, accessToken: string, body: unknown): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Ask for permission (Android 13 and later), register with Firebase, and send the device token to the API. */
export async function registerPush(accessToken: string, onOpen: (link: string) => void): Promise<() => void> {
  if (!isNativeApp()) return () => undefined;
  const { PushNotifications } = await import('@capacitor/push-notifications');
  const handles = [
    await PushNotifications.addListener('registration', async (t) => {
      localStorage.setItem(TOKEN_KEY, t.value);
      await call('/api/devices/register', accessToken, { token: t.value, platform: 'android', appVersion: null });
    }),
    await PushNotifications.addListener('registrationError', () => undefined),
    // A tap on a notification (app closed or in the background) carries the page to open.
    await PushNotifications.addListener('pushNotificationActionPerformed', (a) => {
      const link = (a.notification.data as { link?: string } | undefined)?.link;
      if (link) onOpen(link);
    }),
  ];
  try {
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') perm = await PushNotifications.requestPermissions();
    if (perm.receive === 'granted') await PushNotifications.register();
  } catch {
    // Permission or Firebase not available: the bell list still works.
  }
  return () => handles.forEach((h) => void h.remove());
}

/** Tell the API this device no longer belongs to the person signing out. */
export async function unregisterPush(accessToken: string | undefined): Promise<void> {
  if (!isNativeApp() || !accessToken) return;
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return;
  await call('/api/devices/unregister', accessToken, { token });
  localStorage.removeItem(TOKEN_KEY);
}

export async function fetchPushState(accessToken: string): Promise<{ enabled: boolean; devices: number } | null> {
  try {
    const res = await fetch(`${API_BASE}/api/devices/state`, { headers: { authorization: `Bearer ${accessToken}` } });
    return res.ok ? ((await res.json()) as { enabled: boolean; devices: number }) : null;
  } catch {
    return null;
  }
}

export const savePushEnabled = (accessToken: string, enabled: boolean): Promise<boolean> => call('/api/devices/push', accessToken, { enabled });
