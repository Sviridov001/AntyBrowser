import React, { useState, useEffect } from 'react';
import {
  X,
  Download,
  Upload,
  FileArchive,
  FileJson,
  Lock,
  Unlock,
  Check,
  AlertCircle,
  Eye,
  EyeOff,
  FolderOpen,
  Shield,
} from 'lucide-react';
import {
  Profile,
  ProfileExportFormat,
  ProfileExportResult,
  ProfileImportInspectResult,
  ProfileImportResult,
} from '../types';

interface ProfileTransferModalProps {
  isOpen: boolean;
  initialMode: 'export' | 'import';
  initialProfileIds: string[];
  allProfiles: Profile[];
  onClose: () => void;
  onImported: () => void;
  onShowToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export const ProfileTransferModal: React.FC<ProfileTransferModalProps> = ({
  isOpen,
  initialMode,
  initialProfileIds,
  allProfiles,
  onClose,
  onImported,
  onShowToast,
}) => {
  const [mode, setMode] = useState<'export' | 'import'>(initialMode);

  // Export state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exportFormat, setExportFormat] = useState<ProfileExportFormat>('zip');
  const [includeCache, setIncludeCache] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [exportPassword, setExportPassword] = useState('');
  const [showExportPass, setShowExportPass] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ProfileExportResult | null>(null);

  // Import state
  const [inspectInfo, setInspectInfo] = useState<ProfileImportInspectResult | null>(null);
  const [importPassword, setImportPassword] = useState('');
  const [showImportPass, setShowImportPass] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ProfileImportResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setSelectedIds(
        initialProfileIds.length > 0
          ? initialProfileIds
          : allProfiles.map((p) => p.id)
      );
      setExportFormat('zip');
      setIncludeCache(false);
      setUsePassword(false);
      setExportPassword('');
      setExportResult(null);

      setInspectInfo(null);
      setImportPassword('');
      setImportError(null);
      setImportResult(null);
    }
  }, [isOpen, initialMode, initialProfileIds, allProfiles]);

  if (!isOpen) return null;

  const toggleProfileSelection = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleExport = async () => {
    if (selectedIds.length === 0) {
      onShowToast('Выберите хотя бы один профиль для экспорта', 'error');
      return;
    }
    if (usePassword && !exportPassword.trim()) {
      onShowToast('Введите пароль для шифрования или отключите защиту паролем', 'error');
      return;
    }

    setExporting(true);
    setExportResult(null);
    try {
      const res = await window.antyApi.exportProfilesDialog({
        profileIds: selectedIds,
        format: exportFormat,
        password: usePassword ? exportPassword.trim() : undefined,
        includeCache: exportFormat === 'zip' ? includeCache : false,
      });

      if (res.canceled) {
        return;
      }

      if (res.success) {
        setExportResult(res);
        onShowToast(
          `Экспортировано профилей: ${res.exportedCount} (${formatBytes(res.sizeBytes)})`,
          'success'
        );
      } else {
        onShowToast(res.error || 'Ошибка экспорта', 'error');
      }
    } catch (err: any) {
      onShowToast('Ошибка экспорта: ' + err.message, 'error');
    } finally {
      setExporting(false);
    }
  };

  const handlePickImportFile = async () => {
    setImportError(null);
    setImportResult(null);
    setImportPassword('');
    try {
      const info = await window.antyApi.pickImportProfileFile();
      if (info.canceled) return;

      setInspectInfo(info);
      if (!info.valid) {
        setImportError(info.error || 'Неподдерживаемый или повреждённый файл.');
      }
    } catch (err: any) {
      setImportError('Не удалось открыть файл: ' + err.message);
    }
  };

  const handleImport = async () => {
    if (!inspectInfo?.filePath || !inspectInfo.valid) return;
    if (inspectInfo.encrypted && !importPassword.trim()) {
      setImportError('Этот файл защищён паролем. Введите пароль для расшифровки.');
      return;
    }

    setImporting(true);
    setImportError(null);
    try {
      const res = await window.antyApi.importProfileFile(
        inspectInfo.filePath,
        inspectInfo.encrypted ? importPassword.trim() : undefined
      );

      if (res.success) {
        setImportResult(res);
        onImported();
        onShowToast(`Импортировано профилей: ${res.importedCount}`, 'success');
      } else {
        setImportError(
          res.errors && res.errors.length > 0
            ? res.errors.join('; ')
            : 'Не удалось импортировать профили.'
        );
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.includes('PASSWORD_REQUIRED')) {
        setImportError('Требуется пароль для расшифровки файла.');
      } else {
        setImportError(msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, ''));
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fadeIn">
      <div className="w-full max-w-2xl bg-[#111827] border border-[#24304f] rounded-xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="h-14 px-6 border-b border-[#24304f] flex items-center justify-between bg-[#0e1526]">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-blue-600/20 text-blue-400 flex items-center justify-center">
              {mode === 'export' ? <Download size={16} /> : <Upload size={16} />}
            </div>
            <h3 className="font-semibold text-white text-base">
              {mode === 'export' ? 'Экспорт профилей' : 'Импорт профилей'}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-white p-1 rounded-md transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center border-b border-[#24304f] px-6 bg-[#0e1526]/50">
          <button
            type="button"
            onClick={() => setMode('export')}
            className={`py-3 px-4 text-xs font-semibold border-b-2 flex items-center gap-2 transition-colors ${
              mode === 'export'
                ? 'border-blue-500 text-blue-400'
                : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            <Download size={14} />
            <span>Экспорт в файл</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('import')}
            className={`py-3 px-4 text-xs font-semibold border-b-2 flex items-center gap-2 transition-colors ${
              mode === 'import'
                ? 'border-blue-500 text-blue-400'
                : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            <Upload size={14} />
            <span>Импорт из файла</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {mode === 'export' ? (
            <>
              {/* Profile selection */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-medium text-gray-300">
                    Профили для экспорта ({selectedIds.length} из {allProfiles.length})
                  </label>
                  <div className="flex items-center gap-3 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedIds(allProfiles.map((p) => p.id))}
                      className="text-blue-400 hover:text-blue-300"
                    >
                      Выбрать все
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="text-gray-400 hover:text-gray-300"
                    >
                      Снять выбор
                    </button>
                  </div>
                </div>

                <div className="max-h-36 overflow-y-auto bg-[#0e1526] border border-[#24304f] rounded-lg divide-y divide-[#1f2937]">
                  {allProfiles.length === 0 ? (
                    <div className="p-4 text-center text-xs text-gray-500">
                      Нет доступных профилей для экспорта
                    </div>
                  ) : (
                    allProfiles.map((p) => {
                      const checked = selectedIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className="flex items-center justify-between px-3 py-2 text-xs hover:bg-[#151d30] cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleProfileSelection(p.id)}
                              className="rounded bg-[#1b253d] border-gray-700 text-blue-600 focus:ring-0"
                            />
                            <span className="text-white font-medium">{p.name}</span>
                            <span className="text-[10px] text-gray-400">
                              {p.browser_type === 'firefox' ? '🦊 Firefox' : '🌐 Chrome'}
                            </span>
                          </div>
                          {p.group_name && (
                            <span className="text-[10px] text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded">
                              {p.group_name}
                            </span>
                          )}
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Format selection */}
              <div>
                <label className="block text-xs font-medium text-gray-300 mb-2">
                  Формат экспорта
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setExportFormat('zip')}
                    className={`p-3.5 rounded-xl border text-left transition-all space-y-1.5 ${
                      exportFormat === 'zip'
                        ? 'bg-blue-600/15 border-blue-500 text-white shadow-sm'
                        : 'bg-[#151d30] border-[#24304f] text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold text-xs text-white">
                      <FileArchive size={16} className="text-blue-400" />
                      <span>Полный ZIP-архив</span>
                    </div>
                    <p className="text-[11px] text-gray-400 leading-relaxed">
                      Отпечаток, прокси, cookies, вкладки + папка профиля (LocalStorage, IndexedDB, сессия Firefox).
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setExportFormat('json')}
                    className={`p-3.5 rounded-xl border text-left transition-all space-y-1.5 ${
                      exportFormat === 'json'
                        ? 'bg-blue-600/15 border-blue-500 text-white shadow-sm'
                        : 'bg-[#151d30] border-[#24304f] text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold text-xs text-white">
                      <FileJson size={16} className="text-emerald-400" />
                      <span>Лёгкий JSON</span>
                    </div>
                    <p className="text-[11px] text-gray-400 leading-relaxed">
                      Конфигурация, отпечаток, привязанный прокси, cookies.json и вкладки без файлов браузера.
                    </p>
                  </button>
                </div>

                {exportFormat === 'zip' && (
                  <label className="mt-2.5 flex items-center gap-2 text-xs text-gray-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeCache}
                      onChange={(e) => setIncludeCache(e.target.checked)}
                      className="rounded bg-[#1b253d] border-gray-700 text-blue-600 focus:ring-0"
                    />
                    <span>Включать временный кэш браузера (увеличивает размер архива)</span>
                  </label>
                )}
              </div>

              {/* Optional Encryption */}
              <div className="p-4 rounded-xl bg-[#0e1526] border border-[#24304f] space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Shield size={16} className={usePassword ? 'text-amber-400' : 'text-gray-400'} />
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Защита файла паролем (AES-256)
                      </div>
                      <div className="text-[11px] text-gray-400">
                        Надёжно шифрует cookies, пароли прокси и данные сессии в контейнер <code className="text-blue-300">.anty</code>
                      </div>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={usePassword}
                      onChange={(e) => setUsePassword(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-10 h-5 bg-gray-700 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-500"></div>
                  </label>
                </div>

                {usePassword && (
                  <div className="relative">
                    <Lock size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-400" />
                    <input
                      type={showExportPass ? 'text' : 'password'}
                      value={exportPassword}
                      onChange={(e) => setExportPassword(e.target.value)}
                      placeholder="Введите пароль для шифрования..."
                      className="anty-input w-full pl-9 pr-10 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowExportPass((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white"
                    >
                      {showExportPass ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                )}
              </div>

              {exportResult?.success && (
                <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-start gap-2.5">
                  <Check size={16} className="shrink-0 mt-0.5" />
                  <div className="space-y-0.5 break-all">
                    <div className="font-semibold">
                      Успешно экспортировано профилей: {exportResult.exportedCount} ({formatBytes(exportResult.sizeBytes)})
                    </div>
                    <div className="text-[11px] text-emerald-200/80 font-mono">
                      {exportResult.filePath}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Import File Picker */}
              <div className="p-5 rounded-xl border-2 border-dashed border-[#24304f] bg-[#0e1526]/70 flex flex-col items-center justify-center text-center space-y-3">
                <div className="w-11 h-11 rounded-full bg-blue-600/20 text-blue-400 flex items-center justify-center">
                  <FolderOpen size={22} />
                </div>
                <div>
                  <p className="text-xs font-semibold text-white">
                    Выберите файл экспорта AntyBrowser
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    Поддерживаются форматы <code className="text-blue-300">.zip</code>,{' '}
                    <code className="text-emerald-300">.json</code> и зашифрованные контейнеры{' '}
                    <code className="text-amber-300">.anty</code>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handlePickImportFile}
                  className="anty-btn-secondary text-xs px-4 py-2"
                >
                  <Upload size={14} />
                  <span>{inspectInfo?.filePath ? 'Выбрать другой файл...' : 'Выбрать файл...'}</span>
                </button>
              </div>

              {/* Inspected File Info */}
              {inspectInfo && inspectInfo.valid && (
                <div className="p-4 rounded-xl bg-[#151d30] border border-[#24304f] space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {inspectInfo.encrypted ? (
                        <Lock size={15} className="text-amber-400" />
                      ) : (
                        <Unlock size={15} className="text-emerald-400" />
                      )}
                      <span className="text-xs font-semibold text-white font-mono">
                        {inspectInfo.fileName}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30">
                        {inspectInfo.innerFormat === 'zip' ? 'ZIP-архив' : 'JSON'}
                      </span>
                      {inspectInfo.encrypted && (
                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          Зашифрован
                        </span>
                      )}
                    </div>
                  </div>

                  {!inspectInfo.encrypted && inspectInfo.profileNames && (
                    <div className="text-xs text-gray-300 space-y-1.5">
                      <div>
                        Найдено профилей: <strong className="text-white">{inspectInfo.profileCount}</strong>
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {inspectInfo.profileNames.map((n, idx) => (
                          <span
                            key={idx}
                            className="text-[11px] bg-[#0e1526] border border-[#24304f] px-2 py-0.5 rounded text-gray-200"
                          >
                            {n}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {inspectInfo.encrypted && (
                    <div className="space-y-2 pt-1">
                      <label className="block text-xs font-medium text-amber-300">
                        Файл зашифрован. Введите пароль для импорта:
                      </label>
                      <div className="relative">
                        <Lock size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-400" />
                        <input
                          type={showImportPass ? 'text' : 'password'}
                          value={importPassword}
                          onChange={(e) => setImportPassword(e.target.value)}
                          placeholder="Пароль..."
                          className="anty-input w-full pl-9 pr-10 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setShowImportPass((v) => !v)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white"
                        >
                          {showImportPass ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="text-[11px] text-gray-400 bg-[#0e1526]/70 p-2.5 rounded border border-[#1f2937]">
                    Профили будут добавлены с новыми ID. Привязанные прокси автоматически сопоставятся или добавятся в менеджер прокси.
                  </div>
                </div>
              )}

              {importError && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-start gap-2">
                  <AlertCircle size={15} className="shrink-0 mt-0.5" />
                  <span>{importError}</span>
                </div>
              )}

              {importResult?.success && (
                <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 space-y-1">
                  <div className="flex items-center gap-2 font-semibold">
                    <Check size={16} />
                    <span>Импорт успешно завершён!</span>
                  </div>
                  <div className="text-[11px] text-emerald-200/90 pl-6">
                    Добавлено профилей: <strong>{importResult.importedCount}</strong> • Новых прокси:{' '}
                    <strong>{importResult.createdProxiesCount}</strong> • Совпавших прокси:{' '}
                    <strong>{importResult.reusedProxiesCount}</strong>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="h-14 px-6 border-t border-[#24304f] bg-[#0e1526] flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="anty-btn-secondary text-xs px-4 py-2"
          >
            Закрыть
          </button>

          {mode === 'export' ? (
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting || selectedIds.length === 0}
              className="anty-btn-primary text-xs px-5 py-2 shadow-lg shadow-blue-600/30 disabled:opacity-50"
            >
              <Download size={14} />
              <span>{exporting ? 'Экспорт...' : `Экспортировать (${selectedIds.length})`}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleImport}
              disabled={importing || !inspectInfo?.valid}
              className="anty-btn-primary text-xs px-5 py-2 shadow-lg shadow-blue-600/30 disabled:opacity-50"
            >
              <Upload size={14} />
              <span>{importing ? 'Импорт...' : 'Импортировать'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
