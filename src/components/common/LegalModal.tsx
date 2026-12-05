import React from 'react';
import { X, ShieldCheck, FileText } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

export type LegalTab = 'privacy' | 'terms';

interface LegalModalProps {
  isOpen: boolean;
  initialTab: LegalTab;
  onClose: () => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({ isOpen, initialTab, onClose }) => {
  const { language } = useLanguage();
  const [activeTab, setActiveTab] = React.useState<LegalTab>(initialTab);

  React.useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, isOpen]);

  if (!isOpen) return null;

  const isBn = language === 'bn';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-2.5">
            {activeTab === 'privacy' ? (
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
            ) : (
              <FileText className="w-5 h-5 text-sky-400" />
            )}
            <h2 id="legal-modal-title" className="text-sm sm:text-base font-bold text-slate-100">
              {activeTab === 'privacy'
                ? isBn
                  ? 'গোপনীয়তা নীতি (Privacy Policy)'
                  : 'Privacy Policy'
                : isBn
                ? 'ব্যবহারের শর্তাবলী (Terms of Service)'
                : 'Terms of Service'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-800 bg-slate-950/40 px-5 pt-2 gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('privacy')}
            className={`px-3.5 py-2 text-xs font-bold border-b-2 transition ${
              activeTab === 'privacy'
                ? 'border-emerald-400 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            {isBn ? 'গোপনীয়তা নীতি' : 'Privacy Policy'}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('terms')}
            className={`px-3.5 py-2 text-xs font-bold border-b-2 transition ${
              activeTab === 'terms'
                ? 'border-sky-400 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            {isBn ? 'ব্যবহারের শর্তাবলী' : 'Terms of Service'}
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs sm:text-sm text-slate-300 leading-relaxed">
          {activeTab === 'privacy' ? (
            <>
              <p className="text-slate-400 text-xs">
                {isBn ? 'সর্বশেষ আপডেট: ২০২৬ | Thai Glass POS' : 'Last updated: 2026 | Thai Glass POS'}
              </p>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '১. আমরা যেসব তথ্য সংরক্ষণ করি' : '1. Information We Collect'}
                </h3>
                <p>
                  {isBn
                    ? 'Thai Glass POS শুধুমাত্র আপনার দোকানের ইনভেন্টরি, বিক্রয় মেমো, গ্রাহকের বকেয়া হিসাব, ক্রয় ও খরচ এবং স্টাফের উপস্থিতির রেকর্ড পরিচালনার জন্য প্রয়োজনীয় তথ্য সংরক্ষণ করে।'
                    : 'Thai Glass POS stores only the operational records required to run your business, including product inventory, sales invoices, customer due ledgers, purchases, operating expenses, and staff attendance logs.'}
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '২. ডেটা সংরক্ষণ ও শপ আইসোলেশন' : '2. Data Storage & Multi-Tenant Isolation'}
                </h3>
                <p>
                  {isBn
                    ? 'প্রতিটি দোকানের তথ্য আলাদা স্টোর আইডি (storeId) দ্বারা পৃথক রাখা হয়। ক্লাউড ডাটাবেস (Supabase) যুক্ত করা হলে Row Level Security (RLS) নীতির মাধ্যমে প্রতিটি শপের ডেটা সুরক্ষিত থাকে। কোনো তৃতীয় পক্ষের সাথে আপনার ব্যবসায়িক তথ্য বিক্রি বা শেয়ার করা হয় না।'
                    : 'Each shop workspace is strictly isolated by its unique store identifier (storeId). When connected to a Supabase database, Row Level Security (RLS) enforces store-level access isolation. We never sell or share your commercial or customer records with third parties.'}
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '৩. পাসওয়ার্ড ও অ্যাকাউন্ট নিরাপত্তা' : '3. Password & Account Security'}
                </h3>
                <p>
                  {isBn
                    ? 'সকল ইউজার পাসওয়ার্ড সল্টেড PBKDF2-SHA256 ক্রিপ্টোগ্রাফিক হ্যাশিং দ্বারা সুরক্ষিত। অতিরিক্ত নিরাপত্তার জন্য Google Authenticator (2FA) এবং বারবার ভুল লগইন চেষ্টায় অটো-লকআউট সুবিধা রয়েছে।'
                    : 'User passwords are never stored in plain text and are protected with salted PBKDF2-SHA256 key derivation. Optional Google Authenticator (TOTP 2FA) and automatic lockout protection guard accounts against unauthorized sign-in attempts.'}
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '৪. ব্যাকআপ, এক্সপোর্ট ও ডেটা মুছে ফেলার অধিকার' : '4. Backup, Export & Data Deletion Rights'}
                </h3>
                <p>
                  {isBn
                    ? 'শপ অ্যাডমিন যেকোনো সময় "ব্যাকআপ ও রিসেট" মেনু থেকে SHA-256 ভেরিফায়েড JSON ব্যাকআপ ডাউনলোড করতে বা শপের সমস্ত অপারেশনাল ডেটা সম্পূর্ণভাবে রিসেট করতে পারেন।'
                    : 'Store administrators can export a SHA-256 checksum-verified JSON backup or permanently wipe their store operational data at any time from the Backup & Reset screen.'}
                </p>
              </section>
            </>
          ) : (
            <>
              <p className="text-slate-400 text-xs">
                {isBn ? 'সর্বশেষ আপডেট: ২০২৬ | Thai Glass POS' : 'Last updated: 2026 | Thai Glass POS'}
              </p>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '১. সেবা ব্যবহারের শর্ত' : '1. Acceptance & Authorized Use'}
                </h3>
                <p>
                  {isBn
                    ? 'Thai Glass POS ব্যবহার করে আপনি সম্মত হচ্ছেন যে এই সফটওয়্যারটি কেবল বৈধ ব্যবসায়িক ইনভেন্টরি, বিলিং এবং হিসাবরক্ষণ কাজের জন্য ব্যবহার করা হবে।'
                    : 'By accessing or using Thai Glass POS, you agree to use the application solely for lawful retail billing, inventory tracking, customer ledger management, and business accounting.'}
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '২. অ্যাকাউন্ট ও পাসওয়ার্ডের দায়িত্ব' : '2. Account Responsibilities'}
                </h3>
                <p>
                  {isBn
                    ? 'অ্যাডমিন ও স্টাফ অ্যাকাউন্টের ইউজারনেম, পাসওয়ার্ড এবং ২-ফ্যাক্টর রিকভারি কোড গোপন রাখার সম্পূর্ণ দায়িত্ব ব্যবহারকারীর। প্রথম লগইনের পর ডিফল্ট পাসওয়ার্ড পরিবর্তন করার পরামর্শ দেওয়া হচ্ছে।'
                    : 'Store owners and administrators are responsible for safeguarding account credentials, staff permissions, and 2FA recovery codes. We strongly recommend replacing any initial default passwords before using the system in production.'}
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '৩. আর্থিক রেকর্ড ও ব্যাকআপ' : '3. Financial Records & Backups'}
                </h3>
                <p>
                  {isBn
                    ? 'ইনভয়েস, পেমেন্ট এবং লাভ-ক্ষতির হিসাব ব্যবহারকারীর এন্ট্রিকৃত তথ্যের ওপর ভিত্তি করে তৈরি হয়। নিয়মিত ব্যাকআপ ডাউনলোড ও সংরক্ষণ করার দায়িত্ব শপ অ্যাডমিনের।'
                    : 'Invoices, due balances, and profit-and-loss summaries are calculated from user-entered data. Store administrators are responsible for verifying tax/accounting accuracy and maintaining periodic offline backups.'}
                </p>
              </section>

              <section className="space-y-1.5">
                <h3 className="font-bold text-slate-100">
                  {isBn ? '৪. দায়বদ্ধতার সীমাবদ্ধতা' : '4. Limitation of Liability'}
                </h3>
                <p>
                  {isBn
                    ? 'সফটওয়্যারটি "যেমন আছে" (As-Is) ভিত্তিতে প্রদান করা হচ্ছে। ব্রাউজার ক্যাশ মুছে ফেলা, ডিভাইস ত্রুটি বা ভুল ডেটা এন্ট্রির কারণে সৃষ্ট কোনো আর্থিক ক্ষতির জন্য সফটওয়্যার প্রদানকারী দায়ী থাকবে না।'
                    : 'This software is provided on an "as-is" basis. The provider is not liable for indirect losses resulting from browser storage clearing, hardware failure, unauthorized credential sharing, or inaccurate manual entries.'}
                </p>
              </section>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition"
          >
            {isBn ? 'বন্ধ করুন' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
};
