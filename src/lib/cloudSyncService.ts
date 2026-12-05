import { AutoReportSnapshot, CloudSyncSettings, Role } from '../types';

const CLOUD_SYNC_SETTINGS_KEY = 'thai_pos_cloud_sync_settings_v1';
const AUTO_SNAPSHOTS_KEY = 'thai_pos_auto_snapshots_v1';

export const DEFAULT_APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbzv5LDH4lTRBte24pBLJw9DgO7Q1CKt9n5OQz07SYFFMNqP6aCYwcBx0HP4y1r1U7ZX/exec';

export const SNAPSHOTS_UPDATED_EVENT = 'thai-pos-snapshots-updated';

const inFlightSyncIds = new Set<string>();

export function isCloudSyncAdmin(role?: Role | null): boolean {
  return role === 'super_admin' || role === 'store_admin';
}

function isValidWebAppUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function notifySnapshotsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SNAPSHOTS_UPDATED_EVENT));
  }
}

function persistSnapshotSyncState(
  snapshotId: string,
  syncStatus: 'pending' | 'synced',
  syncedAt?: string
): void {
  try {
    const raw = localStorage.getItem(AUTO_SNAPSHOTS_KEY);
    if (!raw) return;
    const parsed: AutoReportSnapshot[] = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;

    let changed = false;
    const updated = parsed.map((snap) => {
      if (snap.id !== snapshotId) return snap;
      changed = true;
      return {
        ...snap,
        syncStatus,
        ...(syncedAt ? { syncedAt } : {}),
      };
    });

    if (changed) {
      localStorage.setItem(AUTO_SNAPSHOTS_KEY, JSON.stringify(updated));
      notifySnapshotsUpdated();
    }
  } catch (err) {
    console.error('Failed to persist snapshot sync state:', err);
  }
}

export interface SnapshotWebhookPayload {
  secret: string;
  id: string;
  dateTime: string;
  newMemos: number;
  cashIn: number;
  expense: number;
  netProfit: number;
  totalSales: number;
  dueCollected: number;
  note: string;
}

function buildSnapshotPayload(
  snapshot: AutoReportSnapshot,
  secretKey: string
): SnapshotWebhookPayload {
  const cashIn = Number(snapshot.totalRevenue) || 0;
  const newDue = Number(snapshot.newDueAmount) || 0;

  return {
    secret: secretKey,
    id: String(snapshot.id),
    dateTime: new Date(snapshot.timestamp).toLocaleString('en-GB'),
    newMemos: Number(snapshot.newInvoicesCount) || 0,
    cashIn,
    expense: Number(snapshot.totalExpenses) || 0,
    netProfit: Number(snapshot.netProfit) || 0,
    totalSales: cashIn + newDue,
    dueCollected: Number(snapshot.dueCollected) || 0,
    note: snapshot.summaryText || '',
  };
}

async function postToAppsScript(url: string, payload: SnapshotWebhookPayload): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Offline');
  }

  const trimmedUrl = url.trim();
  if (!isValidWebAppUrl(trimmedUrl)) {
    throw new Error('Invalid Web App URL');
  }

  // no-cors responses are opaque; resolving without throwing counts as sent
  await fetch(trimmedUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
}

export const cloudSyncService = {
  getSettings(): CloudSyncSettings {
    try {
      const raw = localStorage.getItem(CLOUD_SYNC_SETTINGS_KEY);
      if (!raw) {
        return {
          webAppUrl: DEFAULT_APPS_SCRIPT_URL,
          secretKey: '',
          enabled: true,
        };
      }
      const parsed = JSON.parse(raw);
      return {
        webAppUrl:
          typeof parsed.webAppUrl === 'string' && parsed.webAppUrl.trim()
            ? parsed.webAppUrl.trim()
            : DEFAULT_APPS_SCRIPT_URL,
        secretKey: typeof parsed.secretKey === 'string' ? parsed.secretKey : '',
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      };
    } catch {
      return {
        webAppUrl: DEFAULT_APPS_SCRIPT_URL,
        secretKey: '',
        enabled: true,
      };
    }
  },

  /**
   * Public settings safe for backup exports (NEVER includes secretKey)
   */
  getPublicSettingsForBackup(): { webAppUrl: string; enabled: boolean } {
    const current = this.getSettings();
    return {
      webAppUrl: current.webAppUrl,
      enabled: current.enabled,
    };
  },

  /**
   * Restore Web App URL / enabled flag from backup without touching local secretKey
   */
  restorePublicSettingsFromBackup(backupSync: unknown): void {
    if (!backupSync || typeof backupSync !== 'object') return;
    const obj = backupSync as { webAppUrl?: unknown; enabled?: unknown };
    const current = this.getSettings();
    const next: CloudSyncSettings = {
      webAppUrl:
        typeof obj.webAppUrl === 'string' && isValidWebAppUrl(obj.webAppUrl)
          ? obj.webAppUrl.trim()
          : current.webAppUrl,
      secretKey: current.secretKey,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : current.enabled,
    };
    localStorage.setItem(CLOUD_SYNC_SETTINGS_KEY, JSON.stringify(next));
  },

  /**
   * Save connection settings (enforces Super Admin / Store Admin role in code)
   */
  saveSettings(
    partial: Partial<CloudSyncSettings>,
    userRole?: Role | null
  ): { success: boolean; settings?: CloudSyncSettings; message: string } {
    if (!isCloudSyncAdmin(userRole)) {
      return {
        success: false,
        message: 'শুধুমাত্র সুপার এডমিন ও শপ এডমিন সিঙ্ক সেটিংস পরিবর্তন করতে পারবেন।',
      };
    }

    const current = this.getSettings();
    const nextUrl =
      typeof partial.webAppUrl === 'string'
        ? partial.webAppUrl.trim() || DEFAULT_APPS_SCRIPT_URL
        : current.webAppUrl;

    if (!isValidWebAppUrl(nextUrl)) {
      return {
        success: false,
        message: 'সঠিক Web App URL (https://...) দিন।',
      };
    }

    const next: CloudSyncSettings = {
      webAppUrl: nextUrl,
      secretKey:
        typeof partial.secretKey === 'string' ? partial.secretKey.trim() : current.secretKey,
      enabled: typeof partial.enabled === 'boolean' ? partial.enabled : current.enabled,
    };

    localStorage.setItem(CLOUD_SYNC_SETTINGS_KEY, JSON.stringify(next));
    return {
      success: true,
      settings: next,
      message: 'ক্লাউড সিঙ্ক সেটিংস সফলভাবে সংরক্ষিত হয়েছে!',
    };
  },

  /**
   * Send a single snapshot to Google Apps Script (Sheet + Gmail).
   * - Auto mode (force = false): sends only when enabled, secret key is set, and snapshot is not already synced.
   * - Manual Resend (force = true): requires Super Admin or Store Admin role.
   */
  async syncSnapshot(
    snapshot: AutoReportSnapshot,
    options?: { force?: boolean; userRole?: Role | null }
  ): Promise<{ success: boolean; status: 'synced' | 'pending'; message: string }> {
    const force = Boolean(options?.force);

    if (force && !isCloudSyncAdmin(options?.userRole)) {
      return {
        success: false,
        status: snapshot.syncStatus || 'pending',
        message: 'শুধুমাত্র সুপার এডমিন ও শপ এডমিন পুনরায় পাঠাতে পারবেন।',
      };
    }

    const settings = this.getSettings();

    if (!force) {
      if (snapshot.syncStatus === 'synced') {
        return { success: true, status: 'synced', message: 'ইতিমধ্যেই সিঙ্ক করা হয়েছে।' };
      }
      if (!settings.enabled) {
        persistSnapshotSyncState(snapshot.id, 'pending');
        return { success: false, status: 'pending', message: 'ক্লাউড সিঙ্ক বন্ধ আছে।' };
      }
    }

    if (!settings.secretKey.trim()) {
      if (!force) {
        persistSnapshotSyncState(snapshot.id, 'pending');
      }
      return {
        success: false,
        status: snapshot.syncStatus || 'pending',
        message: '⚠ সিক্রেট কী সেট করা হয়নি। আগে সিঙ্ক সেটিংস থেকে সিক্রেট কী সেট করুন।',
      };
    }

    if (inFlightSyncIds.has(snapshot.id)) {
      return {
        success: false,
        status: snapshot.syncStatus || 'pending',
        message: 'স্ন্যাপশট পাঠানো হচ্ছে, অনুগ্রহ করে অপেক্ষা করুন...',
      };
    }

    inFlightSyncIds.add(snapshot.id);
    try {
      const payload = buildSnapshotPayload(snapshot, settings.secretKey.trim());
      await postToAppsScript(settings.webAppUrl, payload);
      const syncedAt = new Date().toISOString();
      persistSnapshotSyncState(snapshot.id, 'synced', syncedAt);
      return {
        success: true,
        status: 'synced',
        message: 'স্ন্যাপশট সফলভাবে Google Sheet ও Gmail-এ পাঠানো হয়েছে!',
      };
    } catch {
      if (!force) {
        persistSnapshotSyncState(snapshot.id, 'pending');
      }
      return {
        success: false,
        status: force ? snapshot.syncStatus || 'pending' : 'pending',
        message: 'পাঠানো যায়নি (অফলাইন বা নেটওয়ার্ক ত্রুটি)। অনলাইন হলে পুনরায় চেষ্টা করা হবে।',
      };
    } finally {
      inFlightSyncIds.delete(snapshot.id);
    }
  },

  /**
   * Send a one-off test payload to verify Google Sheet & Gmail connectivity.
   * Strictly requires Super Admin or Store Admin role.
   */
  async sendTestPayload(
    userRole?: Role | null
  ): Promise<{ success: boolean; message: string }> {
    if (!isCloudSyncAdmin(userRole)) {
      return {
        success: false,
        message: 'শুধুমাত্র সুপার এডমিন ও শপ এডমিন টেস্ট পাঠাতে পারবেন।',
      };
    }

    const settings = this.getSettings();
    if (!settings.secretKey.trim()) {
      return {
        success: false,
        message: '⚠ সিক্রেট কী সেট করা হয়নি। আগে সিঙ্ক সেটিংস থেকে সিক্রেট কী সেট করুন।',
      };
    }

    try {
      const payload: SnapshotWebhookPayload = {
        secret: settings.secretKey.trim(),
        id: `TEST-${Date.now()}`,
        dateTime: new Date().toLocaleString('en-GB'),
        newMemos: 0,
        cashIn: 0,
        expense: 0,
        netProfit: 0,
        totalSales: 0,
        dueCollected: 0,
        note: 'Connection test',
      };

      await postToAppsScript(settings.webAppUrl, payload);
      return {
        success: true,
        message: 'টেস্ট পাঠানো হয়েছে, Google Sheet ও Gmail চেক করুন',
      };
    } catch {
      return {
        success: false,
        message: 'টেস্ট পাঠানো যায়নি। ইন্টারনেট সংযোগ ও Web App URL যাচাই করুন।',
      };
    }
  },

  /**
   * Retry all snapshots marked "pending".
   * Old snapshots without syncStatus are silently migrated to "synced" in autoReportService
   * so they are never auto-sent here.
   */
  async retryPendingSnapshots(): Promise<number> {
    const settings = this.getSettings();
    if (!settings.enabled || !settings.secretKey.trim()) return 0;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;

    try {
      const raw = localStorage.getItem(AUTO_SNAPSHOTS_KEY);
      if (!raw) return 0;
      const parsed: AutoReportSnapshot[] = JSON.parse(raw);
      if (!Array.isArray(parsed)) return 0;

      const pending = parsed.filter((s) => s && s.id && s.syncStatus === 'pending');
      let syncedCount = 0;

      for (const snap of pending) {
        const result = await this.syncSnapshot(snap, { force: false });
        if (result.success) {
          syncedCount += 1;
        }
      }

      return syncedCount;
    } catch (err) {
      console.error('Retry pending snapshots error:', err);
      return 0;
    }
  },
};
