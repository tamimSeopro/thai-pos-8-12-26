import { AutoReportSnapshot } from '../types';
import { api } from './api';
import { cloudSyncService } from './cloudSyncService';

const AUTO_SNAPSHOTS_KEY = 'thai_pos_auto_snapshots_v1';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const inFlightAutoSnapshots = new Map<string, Promise<AutoReportSnapshot | null>>();

function createUniqueSnapshotId(): string {
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `snap_${Date.now()}_${randomSuffix}`;
}

function deduplicateSnapshots(list: AutoReportSnapshot[]): AutoReportSnapshot[] {
  const seenIds = new Set<string>();
  const unique: AutoReportSnapshot[] = [];
  for (const snap of list) {
    if (!snap || !snap.id || seenIds.has(snap.id)) continue;
    seenIds.add(snap.id);
    unique.push(snap);
  }
  return unique.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

function escapeHtmlCell(value: string | number): string {
  let str = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNum(num: number): string {
  return (Number(num) || 0).toLocaleString('en-BD');
}

function triggerExcelDownload(htmlTableDocument: string, filename: string): void {
  const blob = new Blob(['\uFEFF', htmlTableDocument], {
    type: 'application/vnd.ms-excel;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename.endsWith('.xls') ? filename : `${filename}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const autoReportService = {
  /**
   * Get all stored snapshots from LocalStorage (deduplicated & sorted newest-first)
   */
  getSnapshots(storeId?: string): AutoReportSnapshot[] {
    try {
      const raw = localStorage.getItem(AUTO_SNAPSHOTS_KEY);
      if (!raw) return [];
      const parsed: AutoReportSnapshot[] = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      // Silently mark legacy snapshots (without syncStatus) as "synced" so old snapshots are never auto-sent
      let migrated = false;
      const normalized = parsed.map((snap) => {
        if (snap && snap.id && !snap.syncStatus) {
          migrated = true;
          return { ...snap, syncStatus: 'synced' as const };
        }
        return snap;
      });

      const deduplicated = deduplicateSnapshots(normalized);
      if (migrated || deduplicated.length !== parsed.length) {
        localStorage.setItem(AUTO_SNAPSHOTS_KEY, JSON.stringify(deduplicated));
      }

      if (storeId) {
        return deduplicated.filter((s) => s.storeId === storeId);
      }
      return deduplicated;
    } catch (e) {
      console.error('Failed to parse auto report snapshots:', e);
      return [];
    }
  },

  /**
   * Generate a new 24-hour financial report snapshot for a specific store
   */
  async generateSnapshot(storeId: string, storeName: string): Promise<AutoReportSnapshot> {
    const now = new Date();
    const twentyFourHoursAgo = new Date(now.getTime() - TWENTY_FOUR_HOURS_MS);

    // Fetch invoices, expenses, and transactions
    const invoices = await api.getInvoices(storeId);
    const expenses = await api.getExpenses(storeId);
    const transactions = await api.getTransactions(storeId);

    // Filter for the last 24-hour window
    const recentInvoices = invoices.filter((inv) => new Date(inv.createdAt) >= twentyFourHoursAgo);
    const recentExpenses = expenses.filter((exp) => new Date(exp.date) >= twentyFourHoursAgo);
    const recentTransactions = transactions.filter((tx) => new Date(tx.date) >= twentyFourHoursAgo);

    let totalRevenue = 0;
    let totalCost = 0;
    let newDueAmount = 0;

    recentInvoices.forEach((inv) => {
      totalRevenue += inv.paidAmount || 0;
      newDueAmount += inv.dueAmount || 0;

      // Calculate estimated cost of items
      if (inv.items && Array.isArray(inv.items)) {
        inv.items.forEach((item) => {
          const qty = item.unit === 'sqft' ? (item.sqft || item.qty) : item.qty;
          totalCost += Math.round(item.rate * 0.7 * (qty || 1));
        });
      }
    });

    const totalExpenses = recentExpenses.reduce((sum, exp) => sum + (exp.amount || 0), 0);
    const dueCollected = recentTransactions
      .filter((tx) => tx.type === 'due_collection')
      .reduce((sum, tx) => sum + (tx.amount || 0), 0);

    const grossProfit = totalRevenue - totalCost;
    const netProfit = grossProfit - totalExpenses + dueCollected;

    const formattedTime = now.toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
    const formattedDate = now.toLocaleDateString('bn-BD', { year: 'numeric', month: 'short', day: 'numeric' });

    const snapshot: AutoReportSnapshot = {
      id: createUniqueSnapshotId(),
      storeId,
      storeName,
      periodLabel: `২৪-ঘণ্টার ব্যাকআপ (${formattedDate} ${formattedTime})`,
      timestamp: now.toISOString(),
      startTime: twentyFourHoursAgo.toISOString(),
      endTime: now.toISOString(),
      totalSalesCount: recentInvoices.length,
      totalRevenue,
      totalCost,
      netProfit,
      totalExpenses,
      dueCollected,
      newDueAmount,
      newInvoicesCount: recentInvoices.length,
      newExpensesCount: recentExpenses.length,
      summaryText: `মেমো: ${recentInvoices.length} টি, ক্যাশ ইন: ৳${totalRevenue.toLocaleString('en-BD')}, বাকি: ৳${newDueAmount.toLocaleString('en-BD')}, খরচ: ৳${totalExpenses.toLocaleString('en-BD')}, নিট লাভ: ৳${netProfit.toLocaleString('en-BD')}`,
      syncStatus: 'pending',
    };

    // Save to LocalStorage (deduplicated)
    const existing = this.getSnapshots();
    const updated = deduplicateSnapshots([snapshot, ...existing]);
    localStorage.setItem(AUTO_SNAPSHOTS_KEY, JSON.stringify(updated));

    // Trigger Cloud Sync right AFTER the snapshot is created and saved
    const syncResult = await cloudSyncService.syncSnapshot(snapshot, { force: false });
    if (syncResult.success) {
      snapshot.syncStatus = 'synced';
      snapshot.syncedAt = new Date().toISOString();
    }

    return snapshot;
  },

  /**
   * Check if 24 hours have passed since last snapshot for this store.
   * Deduplicates concurrent calls per store to prevent duplicate auto-snapshots.
   */
  async checkAndRunAutoSnapshot(storeId: string, storeName: string): Promise<AutoReportSnapshot | null> {
    const existingTask = inFlightAutoSnapshots.get(storeId);
    if (existingTask) {
      return existingTask;
    }

    const task = (async () => {
      const snapshots = this.getSnapshots(storeId);
      const latest = snapshots[0];

      const now = Date.now();
      if (!latest || now - new Date(latest.timestamp).getTime() >= TWENTY_FOUR_HOURS_MS) {
        return await this.generateSnapshot(storeId, storeName);
      }

      return null;
    })();

    inFlightAutoSnapshots.set(storeId, task);
    try {
      return await task;
    } finally {
      inFlightAutoSnapshots.delete(storeId);
    }
  },

  /**
   * Export a single 24-hour snapshot as a structured Excel (.xls) table
   */
  exportToExcel(snapshot: AutoReportSnapshot): void {
    const startStr = new Date(snapshot.startTime).toLocaleString('en-GB');
    const endStr = new Date(snapshot.endTime || snapshot.timestamp).toLocaleString('en-GB');
    const grossProfit = (snapshot.totalRevenue || 0) - (snapshot.totalCost || 0);

    const rows: Array<[string, string, string]> = [
      ['1', 'নতুন বিক্রয় মেমো (New Invoices)', `${snapshot.newInvoicesCount} টি`],
      ['2', 'নতুন খরচের এন্ট্রি (Expense Entries)', `${snapshot.newExpensesCount} টি`],
      ['3', 'মোট ক্যাশ কালেকশন (Cash Received from Sales)', `৳ ${formatNum(snapshot.totalRevenue)}`],
      ['4', 'নতুন বকেয়া (New Customer Due)', `৳ ${formatNum(snapshot.newDueAmount)}`],
      ['5', 'পূর্বের বকেয়া আদায় (Due Collected)', `৳ ${formatNum(snapshot.dueCollected)}`],
      ['6', 'পণ্যের আনুমানিক ক্রয়মূল্য (COGS)', `৳ ${formatNum(snapshot.totalCost)}`],
      ['7', 'মোট স্থূল লাভ (Gross Profit)', `৳ ${formatNum(grossProfit)}`],
      ['8', 'পরিচালন খরচ (Total Operating Expenses)', `৳ ${formatNum(snapshot.totalExpenses)}`],
      ['9', 'নিট আনুমানিক লাভ (Net Estimated Profit)', `৳ ${formatNum(snapshot.netProfit)}`],
    ];

    const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: Arial, 'Hind Siliguri', sans-serif; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; font-size: 12px; }
    .title { background: #0f172a; color: #ffffff; font-size: 15px; font-weight: bold; text-align: center; }
    .meta-label { background: #f1f5f9; font-weight: bold; color: #334155; }
    .header { background: #065f46; color: #ffffff; font-weight: bold; text-align: left; }
    .num { text-align: right; font-weight: bold; }
    .total-row { background: #ecfdf5; font-weight: bold; }
  </style>
</head>
<body>
  <table>
    <tr><td colspan="3" class="title">Thai Glass POS — ২৪-ঘণ্টা অটো-ব্যাকআপ রিপোর্ট (24-Hour Auto Report)</td></tr>
    <tr><td class="meta-label">শপের নাম (Store)</td><td colspan="2">${escapeHtmlCell(snapshot.storeName)}</td></tr>
    <tr><td class="meta-label">স্ন্যাপশট শিরোনাম (Period)</td><td colspan="2">${escapeHtmlCell(snapshot.periodLabel)}</td></tr>
    <tr><td class="meta-label">সময়সীমা (24-Hour Window)</td><td colspan="2">${escapeHtmlCell(`${startStr} → ${endStr}`)}</td></tr>
    <tr><td colspan="3" style="border:none;height:10px;"></td></tr>
    <tr>
      <th class="header" style="width:60px;text-align:center;">ক্রমিক</th>
      <th class="header">বিবরণ (Financial Metric)</th>
      <th class="header" style="text-align:right;">পরিমাণ (Value / BDT)</th>
    </tr>
    ${rows
      .map(
        ([sl, label, val], idx) => `
      <tr class="${idx === rows.length - 1 ? 'total-row' : ''}">
        <td style="text-align:center;">${escapeHtmlCell(sl)}</td>
        <td>${escapeHtmlCell(label)}</td>
        <td class="num">${escapeHtmlCell(val)}</td>
      </tr>`
      )
      .join('')}
  </table>
</body>
</html>`;

    const safeStore = snapshot.storeName.replace(/[^\w\u0980-\u09FF]+/g, '_');
    const dateStamp = new Date(snapshot.timestamp).toISOString().split('T')[0];
    triggerExcelDownload(html, `24hr_report_${safeStore}_${dateStamp}.xls`);
  },

  /**
   * Export the entire 24-hour Auto Report Snapshots archive as a multi-row Excel (.xls) table
   */
  exportAllToExcel(snapshots: AutoReportSnapshot[], storeName: string): void {
    if (!snapshots || snapshots.length === 0) return;

    const totals = snapshots.reduce(
      (acc, s) => ({
        invoices: acc.invoices + (s.newInvoicesCount || 0),
        expensesCount: acc.expensesCount + (s.newExpensesCount || 0),
        revenue: acc.revenue + (s.totalRevenue || 0),
        newDue: acc.newDue + (s.newDueAmount || 0),
        dueCollected: acc.dueCollected + (s.dueCollected || 0),
        cost: acc.cost + (s.totalCost || 0),
        expenses: acc.expenses + (s.totalExpenses || 0),
        netProfit: acc.netProfit + (s.netProfit || 0),
      }),
      {
        invoices: 0,
        expensesCount: 0,
        revenue: 0,
        newDue: 0,
        dueCollected: 0,
        cost: 0,
        expenses: 0,
        netProfit: 0,
      }
    );

    const bodyRows = snapshots
      .map((snap, index) => {
        const createdAt = new Date(snap.timestamp).toLocaleString('en-GB');
        const startStr = new Date(snap.startTime).toLocaleDateString('en-GB');
        const endStr = new Date(snap.endTime || snap.timestamp).toLocaleDateString('en-GB');
        return `
      <tr>
        <td style="text-align:center;">${index + 1}</td>
        <td>${escapeHtmlCell(snap.periodLabel)}</td>
        <td>${escapeHtmlCell(createdAt)}</td>
        <td>${escapeHtmlCell(`${startStr} → ${endStr}`)}</td>
        <td style="text-align:center;">${snap.newInvoicesCount || 0}</td>
        <td style="text-align:center;">${snap.newExpensesCount || 0}</td>
        <td class="num">${snap.totalRevenue || 0}</td>
        <td class="num">${snap.newDueAmount || 0}</td>
        <td class="num">${snap.dueCollected || 0}</td>
        <td class="num">${snap.totalCost || 0}</td>
        <td class="num">${snap.totalExpenses || 0}</td>
        <td class="num" style="font-weight:bold;color:${(snap.netProfit || 0) >= 0 ? '#065f46' : '#be123c'};">${snap.netProfit || 0}</td>
      </tr>`;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: Arial, 'Hind Siliguri', sans-serif; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 9px; font-size: 12px; white-space: nowrap; }
    .title { background: #0f172a; color: #ffffff; font-size: 15px; font-weight: bold; text-align: center; }
    .sub { background: #f1f5f9; color: #334155; font-size: 12px; text-align: center; }
    .header { background: #065f46; color: #ffffff; font-weight: bold; text-align: center; }
    .num { text-align: right; mso-number-format:"#,##0"; }
    .total-row { background: #ecfdf5; font-weight: bold; }
  </style>
</head>
<body>
  <table>
    <tr><td colspan="12" class="title">Thai Glass POS — ২৪-ঘণ্টা অটো-ব্যাকআপ রিপোর্ট আর্কাইভ (Full Archive Table)</td></tr>
    <tr><td colspan="12" class="sub">শপ: ${escapeHtmlCell(storeName)} | মোট স্ন্যাপশট: ${snapshots.length} টি | এক্সপোর্ট তারিখ: ${escapeHtmlCell(new Date().toLocaleString('en-GB'))}</td></tr>
    <tr>
      <th class="header">ক্রমিক</th>
      <th class="header">রিপোর্ট শিরোনাম</th>
      <th class="header">সেভ সময়</th>
      <th class="header">২৪-ঘণ্টা সময়সীমা</th>
      <th class="header">নতুন মেমো</th>
      <th class="header">খরচ এন্ট্রি</th>
      <th class="header">ক্যাশ কালেকশন (৳)</th>
      <th class="header">নতুন বাকি (৳)</th>
      <th class="header">বাকি আদায় (৳)</th>
      <th class="header">ক্রয়মূল্য / COGS (৳)</th>
      <th class="header">মোট খরচ (৳)</th>
      <th class="header">নিট লাভ (৳)</th>
    </tr>
    ${bodyRows}
    <tr class="total-row">
      <td colspan="4" style="text-align:right;">সর্বমোট (Grand Total):</td>
      <td style="text-align:center;">${totals.invoices}</td>
      <td style="text-align:center;">${totals.expensesCount}</td>
      <td class="num">${totals.revenue}</td>
      <td class="num">${totals.newDue}</td>
      <td class="num">${totals.dueCollected}</td>
      <td class="num">${totals.cost}</td>
      <td class="num">${totals.expenses}</td>
      <td class="num">${totals.netProfit}</td>
    </tr>
  </table>
</body>
</html>`;

    const safeStore = (storeName || 'Thai_Glass_POS').replace(/[^\w\u0980-\u09FF]+/g, '_');
    const dateStamp = new Date().toISOString().split('T')[0];
    triggerExcelDownload(html, `24hr_archive_table_${safeStore}_${dateStamp}.xls`);
  },

  /**
   * Backward-compatible alias that exports a formatted Excel table
   */
  exportToCSV(snapshot: AutoReportSnapshot): void {
    this.exportToExcel(snapshot);
  },

  /**
   * Delete a snapshot from archive
   */
  deleteSnapshot(snapshotId: string): void {
    const existing = this.getSnapshots();
    const filtered = existing.filter((s) => s.id !== snapshotId);
    localStorage.setItem(AUTO_SNAPSHOTS_KEY, JSON.stringify(filtered));
  },
};
