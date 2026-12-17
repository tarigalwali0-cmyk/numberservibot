import React, { useState } from 'react';
import { Download, Upload, Database, FileText } from 'lucide-react';
import { api } from '../api';
import type { NotifyFn } from '../utils/toastQueue';
import ConfirmModal from './ConfirmModal';

interface Props {
  onRefreshParent: () => Promise<void>;
  onNotify: NotifyFn;
}

export default function BackupManagerSection({ onRefreshParent, onNotify }: Props) {
  const [importText, setImportText] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [pendingBackup, setPendingBackup] = useState<Record<string, unknown> | null>(null);

  const handleExport = async () => {
    try {
      setIsExporting(true);
      const backup = await api.exportBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute('href', blobUrl);
      downloadAnchor.setAttribute('download', `bot-workspace-backup-${new Date().toISOString().slice(0, 10)}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
      URL.revokeObjectURL(blobUrl);
      onNotify('تم تصدير وتنزيل النسخة الاحتياطية بنجاح.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل تصدير النسخة الاحتياطية.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content === 'string') {
        setImportText(content);
      }
    };
    reader.readAsText(file);
  };

  const handleImport = () => {
    if (!importText.trim()) {
      onNotify('يرجى اختيار ملف النسخة الاحتياطية أو لصق بيانات JSON أولاً.', 'error');
      return;
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(importText) as Record<string, unknown>;
    } catch {
      onNotify('ملف JSON غير صالح أو تالف. يرجى التحقق من الصيغة.', 'error');
      return;
    }

    if (!parsed || !Array.isArray(parsed.categories) || !Array.isArray(parsed.services)) {
      onNotify('ملف النسخة الاحتياطية لا يحتوي على الهيكل المطلوب (categories, services).', 'error');
      return;
    }

    setPendingBackup(parsed);
  };

  const confirmImportBackup = async () => {
    if (!pendingBackup) return;
    const backupPayload = pendingBackup;
    setPendingBackup(null);

    try {
      setIsImporting(true);
      const res = await api.importBackup(backupPayload);
      onNotify(res.message || 'تمت استعادة النسخة الاحتياطية بنجاح.', 'success');
      setImportText('');
      setFileName(null);
      await onRefreshParent();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل استعادة النسخة الاحتياطية.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in zoom-in-95 duration-300">
      {/* Header Banner */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-400/10 text-amber-400 animate-pulse">
            <Database className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">إدارة النسخ الاحتياطي والاستعادة</h2>
            <p className="text-sm text-slate-400">
              قم بتصدير إعدادات البوت والخدمات والأزرار كملف نسخ احتياطي آمن، أو استيادة البيانات في أي وقت.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Export Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-xl flex flex-col justify-between transition-all hover:border-amber-500/50">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-emerald-400">
              <Download className="h-5 w-5" />
              <h3 className="font-bold text-white">تصدير نسخة احتياطية</h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              تصدير ملف JSON شامل يتضمن جميع الأقسام، الخدمات، أزرار البوت، الأوامر المخصصة، إعدادات الدفع، والعملات النشطة لضمان عدم ضياع أي تعديلات.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExport}
            disabled={isExporting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50 shadow-lg shadow-emerald-500/20"
          >
            <Download className="h-4 w-4" />
            {isExporting ? 'جاري التصدير...' : 'تصدير وتنزيل ملف النسخة الاحتياطية (JSON)'}
          </button>
        </div>

        {/* Import Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-xl flex flex-col justify-between transition-all hover:border-amber-500/50">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-amber-400">
              <Upload className="h-5 w-5" />
              <h3 className="font-bold text-white">استعادة نسخة احتياطية</h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              قم برفع ملف النسخة الاحتياطية سابق التصدير أو لصق محتوى JSON لاستعادة كافة الأزرار والهيكلة فوراً.
            </p>

            <div className="space-y-2">
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-950/50 px-4 py-3 text-xs font-medium text-slate-300 hover:border-amber-400 transition">
                <FileText className="h-4 w-4 text-amber-400" />
                <span>{fileName ? `تم اختيار الملف: ${fileName}` : 'اختر ملف JSON من جهازك...'}</span>
                <input type="file" accept=".json,application/json" onChange={handleFileChange} className="hidden" />
              </label>

              <textarea
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="أو الصق محتوى ملف النسخة الاحتياطية JSON هنا مباشرة..."
                rows={4}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleImport}
            disabled={isImporting || !importText.trim()}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-xs font-bold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50 shadow-lg shadow-amber-400/20"
          >
            <Upload className="h-4 w-4" />
            {isImporting ? 'جاري الاستعادة...' : 'استعادة وتطبيق النسخة الاحتياطية'}
          </button>
        </div>
      </div>

      <ConfirmModal
        isOpen={pendingBackup !== null}
        title="تأكيد استعادة النسخة الاحتياطية"
        message="تحذير: استعادة النسخة الاحتياطية ستؤدي إلى تحديث أزرار البوت، الأقسام، الخدمات، وأوامر التحكم لتطابق الملف المرفق. هل أنت متأكد من المتابعة؟"
        confirmText="تأكيد الاستعادة"
        cancelText="إلغاء"
        isDangerous={false}
        onConfirm={confirmImportBackup}
        onCancel={() => setPendingBackup(null)}
      />
    </div>
  );
}
