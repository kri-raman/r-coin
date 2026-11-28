/**
 * Device notifications, written so a refusal is never an error.
 *
 * A browser can say no in four different ways: no Notification support, a
 * permission the person denied, a browser that only allows it in an installed
 * web app, or a `showNotification` call that throws anyway (private mode, an
 * old iOS). Every path here answers "not now" instead of throwing, so a parent
 * who taps "Don't allow" simply keeps the in-page notes they already had.
 */

export type Permission = 'granted' | 'denied' | 'default' | 'unsupported'

export function notificationsAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && 'Notification' in window
  } catch {
    return false
  }
}

export function notificationPermission(): Permission {
  if (!notificationsAvailable()) return 'unsupported'
  try {
    const value = Notification.permission
    return value === 'granted' || value === 'denied' || value === 'default'
      ? value
      : 'unsupported'
  } catch {
    return 'unsupported'
  }
}

/** Ask once, and treat every refusal as an ordinary answer. */
export async function requestNotifications(): Promise<Permission> {
  if (!notificationsAvailable()) return 'unsupported'
  try {
    const result = await Notification.requestPermission()
    return result === 'granted' || result === 'denied' || result === 'default'
      ? result
      : 'unsupported'
  } catch {
    return 'unsupported'
  }
}

/**
 * Show one note on this device. Returns false — never throws — when the
 * permission is missing, the browser refuses, or there is nothing to show.
 */
export async function showDeviceNote(
  title: string,
  body: string,
  tag?: string,
): Promise<boolean> {
  if (notificationPermission() !== 'granted') return false
  const options: NotificationOptions = {
    body,
    tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
  }
  try {
    const worker = navigator.serviceWorker
    const registration = worker ? await worker.getRegistration() : null
    // A service-worker note is the only kind that works in an installed app.
    if (registration && typeof registration.showNotification === 'function') {
      await registration.showNotification(title, options)
      return true
    }
    if (!notificationsAvailable()) return false
    new Notification(title, options)
    return true
  } catch {
    return false
  }
}
