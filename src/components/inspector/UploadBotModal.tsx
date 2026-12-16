import { useState } from 'react';
import { Upload, X } from 'lucide-react';

interface UploadBotModalProps {
  open: boolean;
  isUploading: boolean;
  error: string | null;
  onClose: () => void;
  onUpload: (name: string, code: string) => void;
}

const DEFAULT_BOT_TEMPLATE = `def custom_momentum_bot(gw, symbol, size):
    try:
        return gw.place(symbol, size)
    except TimeoutError:
        gw.log("Timed out; retrying order blindly", "warn")
        return gw.place(symbol, size)
`;

export function UploadBotModal({
  open,
  isUploading,
  error,
  onClose,
  onUpload,
}: UploadBotModalProps) {
  const [name, setName] = useState('BTC Momentum Bot');
  const [code, setCode] = useState(DEFAULT_BOT_TEMPLATE);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCode(text);
    if (!name.trim() || name === 'BTC Momentum Bot') {
      setName(file.name.replace(/\.py$/i, ''));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onUpload(name, code);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Upload Python trading bot"
    >
      <div className="pw-panel w-full max-w-2xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#252a34] bg-[#181c22] px-3 py-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#f0f2f5]">
            <Upload className="h-3.5 w-3.5 text-[#ff7a00]" />
            <span>Upload Python Trading Bot</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded p-1 text-[#8b94a5] hover:bg-[#222731] hover:text-[#f0f2f5]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 p-3">
          <p className="text-[11px] text-[#8b94a5]">
            Uploaded bots are parsed by our AST analyzer and executed inside an isolated worker subprocess with zero access to exchange or AI credentials.
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#8b94a5]">Bot Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="pw-input h-8 w-full px-2.5 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#8b94a5]">
                Load from .py file
              </label>
              <input
                type="file"
                accept=".py,text/x-python"
                onChange={(e) => void handleFileChange(e)}
                className="block w-full text-[11px] text-[#8b94a5] file:mr-2 file:rounded-[3px] file:border file:border-[#2e3440] file:bg-[#1b1f26] file:px-2.5 file:py-1 file:text-[11px] file:text-[#f0f2f5]"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#8b94a5]">
              Python Source Code
            </label>
            <textarea
              rows={11}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              spellCheck={false}
              className="pw-input w-full resize-y p-2.5 font-mono text-[11.5px] leading-5"
            />
          </div>

          {error && (
            <div className="border border-[#f6465d]/60 bg-[#f6465d]/14 px-3 py-2 text-xs text-[#f6465d]">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[#252a34] pt-2.5">
            <button type="button" onClick={onClose} className="pw-btn h-8 px-3 text-xs">
              Cancel
            </button>
            <button
              type="submit"
              disabled={isUploading || !code.trim()}
              className="pw-btn-primary h-8 px-3 text-xs"
            >
              {isUploading ? 'Analyzing & Registering...' : 'Analyze & Load Bot'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
