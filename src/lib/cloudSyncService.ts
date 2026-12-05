import {
  AutoReportSnapshot,
  CloudSyncSettings,
  Customer,
  Invoice,
  LiveDueEntryType,
  LiveSyncDueRecord,
  LiveSyncQueueItem,
  LiveSyncRecord,
  LiveSyncSaleRecord,
  Role,
  Transaction,
} from '../types';

const CLOUD_SYNC_SETTINGS_KEY = 'thai_pos_cloud_sync_settings_v1';
const AUTO_SNAPSHOTS_KEY = 'thai_pos_auto_snapshots_v1';
const LIVE_SYNC_OUTBOX_KEY = 'thai_pos_live_sync_outbox_v1';

export const DEFAULT_APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbzv5LDH4lTRBte24pBLJw9DgO7Q1CKt9n5OQz07SYFFMNqP6aCYwcBx0HP4y1r1U7ZX/exec';

export const SNAPSHOTS_UPDATED_EVENT = 'thai-pos-snapshots-updated';
export const LIVE_QUEUE_UPDATED_EVENT = 'thai-pos-live-queue-updated';

const inFlightSyncIds = new Set<string>();
let isFlushingLiveQueue = false;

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

function notifyLiveQueueUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(LIVE_QUEUE_UPDATED_EVENT));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getLoggedInUsername(fallback = ''): string {
  try {
    const raw = localStorage.getItem('thai_pos_user');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.username === 'string' && parsed.username.trim()) {
        return parsed.username.trim();
      }
    }
  } catch {
    // ignore parse errors
  }
  return fallback;
}

/**
 * Format date as YYYY-MM-DD and time as 24-hour HH:mm in device local time
 */
export function formatLocalDateAndTime(isoOrDate?: string | Date): { date: string; time: string } {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  const valid = isNaN(d.getTime()) ? new Date() : d;
  const year = valid.getFullYear();
  const month = String(valid.getMonth() + 1).padStart(2, '0');
  const day = String(valid.getDate()).padStart(2, '0');
  const hours = String(valid.getHours()).padStart(2, '0');
  const minutes = String(valid.getMinutes()).padStart(2, '0');
  return {
    date: `${year}-${month}-${day}`,
    time: `${hours}:${minutes}`,
  };
}

function formatPaymentMethodLabel(method?: string): string {
  if (!method) return 'Cash';
  const normalized = method.trim().toLowerCase();
  if (normalized === 'cash') return 'Cash';
  if (normalized === 'bkash') return 'bKash';
  if (normalized === 'nagad') return 'Nagad';
  if (normalized === 'bank') return 'Bank';
  return method;
}

function formatCustomerTypeLabel(type?: string): string {
  if (!type) return 'খুচরা';
  const normalized = type.trim().toLowerCase();
  if (normalized === 'dealer') return 'ডিলার';
  if (normalized === 'retail') return 'খুচরা';
  return type;
}

function formatSaleStatusLabel(paymentStatus?: string, cancelled = false): string {
  if (cancelled) return 'বাতিল (Cancelled)';
  if (paymentStatus === 'paid') return 'পরিশোধিত';
  if (paymentStatus === 'partial') return 'আংশিক বাকি';
  if (paymentStatus === 'due') return 'সম্পূর্ণ বাকি';
  return paymentStatus || 'পরিশোধিত';
}

export function buildSaleRecord(
  invoice: Invoice,
  options?: { cancelled?: boolean; soldBy?: string; note?: string }
): LiveSyncSaleRecord {
  const { date, time } = formatLocalDateAndTime(invoice.createdAt);
  const soldBy = options?.soldBy || getLoggedInUsername(invoice.createdByName || '');

  return {
    type: 'sale',
    invoiceNo: invoice.invoiceNo,
    date,
    time,
    customerName: invoice.customerName?.trim() || 'খুচরা ক্রেতা',
    phone: invoice.customerMobile || '',
    customerType: formatCustomerTypeLabel(invoice.customerType),
    items: (invoice.items || []).map((item) => ({
      name: item.productNameBn || item.productNameEn || '',
      qty: item.unit === 'sqft' ? Number(item.sqft || item.qty) || 0 : Number(item.qty) || 0,
      unit: item.unit || '',
      price: Number(item.rate) || 0,
      total: Number(item.total) || 0,
    })),
    subtotal: Number(invoice.subtotal) || 0,
    discount: Number(invoice.discount) || 0,
    total: Number(invoice.grandTotal) || 0,
    paid: Number(invoice.paidAmount) || 0,
    due: Number(invoice.dueAmount) || 0,
    paymentMethod: formatPaymentMethodLabel(invoice.paymentMethod),
    status: formatSaleStatusLabel(invoice.paymentStatus, Boolean(options?.cancelled)),
    soldBy,
    note: options?.note ?? (invoice.customerAddress || ''),
  };
}

export function buildDueRecord(params: {
  entryId: string;
  timestamp?: string;
  customerName: string;
  phone: string;
  entryType: LiveDueEntryType;
  invoiceNo?: string;
  amount: number;
  method?: string;
  balanceAfter: number;
  note?: string;
  recordedBy?: string;
}): LiveSyncDueRecord {
  const { date, time } = formatLocalDateAndTime(params.timestamp);
  return {
    type: 'due',
    entryId: String(params.entryId),
    date,
    time,
    customerName: params.customerName?.trim() || 'খুচরা ক্রেতা',
    phone: params.phone || '',
    entryType: params.entryType,
    invoiceNo: params.invoiceNo || '',
    amount: Number(params.amount) || 0,
    method: params.method ? formatPaymentMethodLabel(params.method) : '',
    balanceAfter: Number(params.balanceAfter) || 0,
    note: params.note || '',
    recordedBy: params.recordedBy || getLoggedInUsername(''),
  };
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

/**
 * Shared POST sender reused across Snapshot Sync, Live Sale/Due Sync, and Batch Initial Upload.
 * no-cors responses are opaque; resolving without throwing counts as sent.
 */
async function postToAppsScript(url: string, payload: unknown): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Offline');
  }

  const trimmedUrl = url.trim();
  if (!isValidWebAppUrl(trimmedUrl)) {
    throw new Error('Invalid Web App URL');
  }

  await fetch(trimmedUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
}

function readLiveQueue(): LiveSyncQueueItem[] {
  try {
    const raw = localStorage.getItem(LIVE_SYNC_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LiveSyncQueueItem =>
        Boolean(item && typeof item.queueKey === 'string' && item.record && typeof item.record.type === 'string')
    );
  } catch {
    return [];
  }
}

function writeLiveQueue(items: LiveSyncQueueItem[]): void {
  try {
    localStorage.setItem(LIVE_SYNC_OUTBOX_KEY, JSON.stringify(items));
    notifyLiveQueueUpdated();
  } catch (err) {
    console.error('Failed to persist live sync outbox:', err);
  }
}

function enqueueLiveRecord(record: LiveSyncRecord): void {
  const queueKey =
    record.type === 'sale' ? `sale:${record.invoiceNo}` : `due:${record.entryId}`;
  const current = readLiveQueue();

  // Deduplicate: for the same invoiceNo (or same entryId), keep only the latest state
  const existingIdx = current.findIndex((item) => item.queueKey === queueKey);
  const nextItem: LiveSyncQueueItem = {
    queueKey,
    queuedAt: new Date().toISOString(),
    record,
  };

  if (existingIdx !== -1) {
    current[existingIdx] = nextItem;
  } else {
    current.push(nextItem);
  }

  writeLiveQueue(current);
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
          syncSales: true,
          syncDue: true,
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
        syncSales: typeof parsed.syncSales === 'boolean' ? parsed.syncSales : true,
        syncDue: typeof parsed.syncDue === 'boolean' ? parsed.syncDue : true,
      };
    } catch {
      return {
        webAppUrl: DEFAULT_APPS_SCRIPT_URL,
        secretKey: '',
        enabled: true,
        syncSales: true,
        syncDue: true,
      };
    }
  },

  /**
   * Public settings safe for backup exports (NEVER includes secretKey)
   */
  getPublicSettingsForBackup(): {
    webAppUrl: string;
    enabled: boolean;
    syncSales: boolean;
    syncDue: boolean;
  } {
    const current = this.getSettings();
    return {
      webAppUrl: current.webAppUrl,
      enabled: current.enabled,
      syncSales: current.syncSales,
      syncDue: current.syncDue,
    };
  },

  /**
   * Restore Web App URL & toggle flags from backup without touching local secretKey
   */
  restorePublicSettingsFromBackup(backupSync: unknown): void {
    if (!backupSync || typeof backupSync !== 'object') return;
    const obj = backupSync as {
      webAppUrl?: unknown;
      enabled?: unknown;
      syncSales?: unknown;
      syncDue?: unknown;
    };
    const current = this.getSettings();
    const next: CloudSyncSettings = {
      webAppUrl:
        typeof obj.webAppUrl === 'string' && isValidWebAppUrl(obj.webAppUrl)
          ? obj.webAppUrl.trim()
          : current.webAppUrl,
      secretKey: current.secretKey,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : current.enabled,
      syncSales: typeof obj.syncSales === 'boolean' ? obj.syncSales : current.syncSales,
      syncDue: typeof obj.syncDue === 'boolean' ? obj.syncDue : current.syncDue,
    };
    localStorage.setItem(CLOUD_SYNC_SETTINGS_KEY, JSON.stringify(next));
  },

  /**
   * Pending Live Sale/Due queue safe for backup export (contains NO secret keys)
   */
  getLiveQueue(): LiveSyncQueueItem[] {
    return readLiveQueue();
  },

  getLiveQueueCount(): number {
    return readLiveQueue().length;
  },

  /**
   * Restore pending live sync queue from backup (backward-compatible with old backups)
   */
  restoreLiveQueueFromBackup(incomingQueue: unknown): void {
    if (!Array.isArray(incomingQueue)) return;
    const current = readLiveQueue();
    const map = new Map<string, LiveSyncQueueItem>();
    for (const item of current) {
      map.set(item.queueKey, item);
    }
    for (const rawItem of incomingQueue) {
      if (
        rawItem &&
        typeof rawItem === 'object' &&
        typeof (rawItem as any).queueKey === 'string' &&
        (rawItem as any).record &&
        ((rawItem as any).record.type === 'sale' || (rawItem as any).record.type === 'due')
      ) {
        // Strip any accidental secret field defensively
        const { secret: _ignored, ...cleanRecord } = (rawItem as any).record;
        map.set((rawItem as any).queueKey, {
          queueKey: (rawItem as any).queueKey,
          queuedAt:
            typeof (rawItem as any).queuedAt === 'string'
              ? (rawItem as any).queuedAt
              : new Date().toISOString(),
          record: cleanRecord as LiveSyncRecord,
        });
      }
    }
    writeLiveQueue(Array.from(map.values()));
  },

  /**
   * Save connection & live sync checkbox settings (enforces Super Admin / Store Admin role in code)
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
      syncSales: typeof partial.syncSales === 'boolean' ? partial.syncSales : current.syncSales,
      syncDue: typeof partial.syncDue === 'boolean' ? partial.syncDue : current.syncDue,
    };

    localStorage.setItem(CLOUD_SYNC_SETTINGS_KEY, JSON.stringify(next));
    return {
      success: true,
      settings: next,
      message: 'ক্লাউড সিঙ্ক সেটিংস সফলভাবে সংরক্ষিত হয়েছে!',
    };
  },

  /**
   * Enqueue a POS sale (created / edited / deleted-cancelled) right after local save.
   * Runs non-blocking in the background; works for both Admin and Staff.
   */
  enqueueSaleAfterSave(
    invoice: Invoice,
    options?: { cancelled?: boolean; note?: string }
  ): void {
    const settings = this.getSettings();
    if (!settings.syncSales) return;

    const record = buildSaleRecord(invoice, options);
    enqueueLiveRecord(record);

    // Non-blocking background send so billing is never slowed down
    setTimeout(() => {
      void this.flushLiveQueue();
    }, 0);
  },

  /**
   * Enqueue a Due Ledger entry right after local save.
   * Runs non-blocking in the background; works for both Admin and Staff.
   */
  enqueueDueAfterSave(params: {
    entryId: string;
    timestamp?: string;
    customerName: string;
    phone: string;
    entryType: LiveDueEntryType;
    invoiceNo?: string;
    amount: number;
    method?: string;
    balanceAfter: number;
    note?: string;
    recordedBy?: string;
  }): void {
    const settings = this.getSettings();
    if (!settings.syncDue) return;

    const record = buildDueRecord(params);
    enqueueLiveRecord(record);

    // Non-blocking background send so due ledger is never slowed down
    setTimeout(() => {
      void this.flushLiveQueue();
    }, 0);
  },

  /**
   * Flush pending Live Sale & Due outbox records one by one (oldest first, short delay between sends).
   * Removes each item only after send succeeds.
   */
  async flushLiveQueue(): Promise<{ sent: number; remaining: number }> {
    if (isFlushingLiveQueue) {
      return { sent: 0, remaining: readLiveQueue().length };
    }

    const settings = this.getSettings();
    if (!settings.enabled || !settings.secretKey.trim()) {
      return { sent: 0, remaining: readLiveQueue().length };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { sent: 0, remaining: readLiveQueue().length };
    }

    const snapshotQueue = readLiveQueue();
    if (snapshotQueue.length === 0) {
      return { sent: 0, remaining: 0 };
    }

    isFlushingLiveQueue = true;
    let sent = 0;

    try {
      // Oldest first
      const ordered = [...snapshotQueue].sort(
        (a, b) => new Date(a.queuedAt).getTime() - new Date(b.queuedAt).getTime()
      );

      for (let i = 0; i < ordered.length; i++) {
        const currentSettings = this.getSettings();
        if (!currentSettings.enabled || !currentSettings.secretKey.trim()) break;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;

        // Re-read latest version of this queueKey in case an edit/cancel updated it mid-flush
        const liveList = readLiveQueue();
        const latestItem = liveList.find((x) => x.queueKey === ordered[i].queueKey);
        if (!latestItem) continue;

        try {
          const payload = {
            secret: currentSettings.secretKey.trim(),
            ...latestItem.record,
          };
          await postToAppsScript(currentSettings.webAppUrl, payload);

          // Remove ONLY if this exact queuedAt version wasn't superseded by a newer edit while in flight
          const afterList = readLiveQueue();
          const remaining = afterList.filter(
            (x) => !(x.queueKey === latestItem.queueKey && x.queuedAt === latestItem.queuedAt)
          );
          writeLiveQueue(remaining);
          sent += 1;

          if (i < ordered.length - 1) {
            await sleep(350);
          }
        } catch {
          // Keep in outbox and stop current pass until next retry
          break;
        }
      }
    } finally {
      isFlushingLiveQueue = false;
    }

    return { sent, remaining: readLiveQueue().length };
  },

  /**
   * Manual "এখনই পাঠান" flush trigger (Super Admin / Store Admin enforced in code)
   */
  async flushLiveQueueManually(
    userRole?: Role | null
  ): Promise<{ success: boolean; sent: number; remaining: number; message: string }> {
    if (!isCloudSyncAdmin(userRole)) {
      return {
        success: false,
        sent: 0,
        remaining: readLiveQueue().length,
        message: 'শুধুমাত্র সুপার এডমিন ও শপ এডমিন কিউ পাঠাতে পারবেন।',
      };
    }

    const settings = this.getSettings();
    if (!settings.secretKey.trim()) {
      return {
        success: false,
        sent: 0,
        remaining: readLiveQueue().length,
        message: '⚠ সিক্রেট কী সেট করা হয়নি। আগে সিঙ্ক সেটিংস থেকে সিক্রেট কী সেট করুন।',
      };
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        sent: 0,
        remaining: readLiveQueue().length,
        message: 'আপনি বর্তমানে অফলাইনে আছেন। ইন্টারনেট সংযোগ চালু করে আবার চেষ্টা করুন।',
      };
    }

    const before = readLiveQueue().length;
    if (before === 0) {
      return {
        success: true,
        sent: 0,
        remaining: 0,
        message: 'পাঠানোর মতো কোনো বাকি বিল বা বকেয়া এন্ট্রি নেই।',
      };
    }

    const { sent, remaining } = await this.flushLiveQueue();
    if (remaining === 0) {
      return {
        success: true,
        sent,
        remaining: 0,
        message: `মোট ${sent} টি বিল/বকেয়া এন্ট্রি Google Sheet-এ পাঠানো হয়েছে!`,
      };
    }

    return {
      success: sent > 0,
      sent,
      remaining,
      message: `${sent} টি পাঠানো হয়েছে, আরও ${remaining} টি পাঠানো বাকি আছে।`,
    };
  },

  /**
   * One-time (idempotent) Initial Upload of all existing bills and due entries in groups of 20.
   * Strictly enforces Super Admin / Store Admin role in code.
   */
  async uploadInitialBatch(
    params: {
      invoices: Invoice[];
      customers: Customer[];
      transactions: Transaction[];
    },
    userRole?: Role | null,
    onProgress?: (progress: { sent: number; total: number; batchIndex: number; totalBatches: number }) => void
  ): Promise<{ success: boolean; totalSent: number; message: string }> {
    if (!isCloudSyncAdmin(userRole)) {
      return {
        success: false,
        totalSent: 0,
        message: 'শুধুমাত্র সুপার এডমিন ও শপ এডমিন Initial Upload চালাতে পারবেন।',
      };
    }

    const settings = this.getSettings();
    if (!settings.secretKey.trim()) {
      return {
        success: false,
        totalSent: 0,
        message: '⚠ সিক্রেট কী সেট করা হয়নি। আগে সিঙ্ক সেটিংস থেকে সিক্রেট কী সেট করুন।',
      };
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        totalSent: 0,
        message: 'অফলাইনে Initial Upload সম্ভব নয়। ইন্টারনেট সংযোগ পরীক্ষা করুন।',
      };
    }

    const customerById = new Map<string, Customer>();
    const customerByMobile = new Map<string, Customer>();
    for (const c of params.customers) {
      customerById.set(c.id, c);
      if (c.mobile) customerByMobile.set(c.mobile, c);
    }

    const records: LiveSyncRecord[] = [];

    // 1. All existing sales (chronological oldest-first)
    const sortedInvoices = [...params.invoices].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
    for (const inv of sortedInvoices) {
      records.push(
        buildSaleRecord(inv, {
          soldBy: inv.createdByName || getLoggedInUsername(''),
        })
      );

      // Corresponding "বাকি তৈরি" record for bills with due > 0
      if ((inv.dueAmount || 0) > 0) {
        const cust =
          (inv.customerId ? customerById.get(inv.customerId) : undefined) ||
          (inv.customerMobile ? customerByMobile.get(inv.customerMobile) : undefined);
        records.push(
          buildDueRecord({
            entryId: `due_sale_${inv.id}`,
            timestamp: inv.createdAt,
            customerName: inv.customerName,
            phone: inv.customerMobile || cust?.mobile || '',
            entryType: 'বাকি তৈরি',
            invoiceNo: inv.invoiceNo,
            amount: inv.dueAmount,
            method: '',
            balanceAfter: cust ? cust.totalDue : inv.dueAmount,
            note: `মেমো #${inv.invoiceNo} বকেয়া`,
            recordedBy: inv.createdByName || getLoggedInUsername(''),
          })
        );
      }
    }

    // 2. All existing due ledger payment / adjustment entries (chronological oldest-first)
    const sortedDueTxs = [...params.transactions]
      .filter((tx) => tx.type === 'due_collection' || tx.type === 'return_adjustment')
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    for (const tx of sortedDueTxs) {
      const cust = tx.customerId ? customerById.get(tx.customerId) : undefined;
      records.push(
        buildDueRecord({
          entryId: tx.id,
          timestamp: tx.date,
          customerName: tx.customerName || cust?.name || 'খুচরা ক্রেতা',
          phone: cust?.mobile || '',
          entryType: tx.type === 'due_collection' ? 'বাকি আদায়' : 'সংশোধন',
          invoiceNo: tx.invoiceNo || '',
          amount: tx.amount,
          method: tx.paymentMethod || '',
          balanceAfter: cust ? cust.totalDue : 0,
          note: tx.note || '',
          recordedBy: tx.createdBy || getLoggedInUsername(''),
        })
      );
    }

    if (records.length === 0) {
      return {
        success: true,
        totalSent: 0,
        message: 'আপলোড করার মতো কোনো পূর্বের বিল বা বকেয়া এন্ট্রি পাওয়া যায়নি।',
      };
    }

    const BATCH_SIZE = 20;
    const totalBatches = Math.ceil(records.length / BATCH_SIZE);
    let totalSent = 0;

    onProgress?.({ sent: 0, total: records.length, batchIndex: 0, totalBatches });

    try {
      for (let i = 0; i < totalBatches; i++) {
        const chunk = records.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE);
        await postToAppsScript(settings.webAppUrl, {
          secret: settings.secretKey.trim(),
          type: 'batch',
          records: chunk,
        });
        totalSent += chunk.length;
        onProgress?.({
          sent: totalSent,
          total: records.length,
          batchIndex: i + 1,
          totalBatches,
        });
        if (i < totalBatches - 1) {
          await sleep(400);
        }
      }

      return {
        success: true,
        totalSent,
        message: `সফলভাবে ${totalSent} টি বিল ও বকেয়া এন্ট্রি (${totalBatches} টি ব্যাচে) Google Sheet-এ পাঠানো হয়েছে!`,
      };
    } catch {
      return {
        success: false,
        totalSent,
        message: `${totalSent}/${records.length} টি পাঠানোর পর নেটওয়ার্ক ত্রুটি হয়েছে। পুনরায় চেষ্টা করতে পারবেন (ডুপ্লিকেট হবে না)।`,
      };
    }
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
