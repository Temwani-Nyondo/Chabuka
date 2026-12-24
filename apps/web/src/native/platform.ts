import { Capacitor } from '@capacitor/core';

// True only inside the Chabuka Android app (a Capacitor shell that loads this site). On the normal website every
// native helper below does nothing, so the site behaves exactly as it always has.
export const isNativeApp = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};
