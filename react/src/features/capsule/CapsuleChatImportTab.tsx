// Client-side external chat stats importer tab for the couple-only Memory Capsule.
import { useMemo, useRef, useState } from 'react';
import { Logger } from '../../core/system/logger';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { saveChatImportSummary } from './capsuleService';
import type { CapsuleYearBundle, ChatPlatform } from './capsuleTypes';
import {
  aggregateChatExport,
  inspectChatExport,
  type ChatExportAggregate,
  type ChatExportInspection,
} from './chatExportParser';

const inputStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  padding: '10px 12px',
  borderRadius: AppRadius.md,
  background: withAlpha(AppColors.inkDeep, 0.72),
  border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
  color: AppColors.petalWhite,
  fontFamily: Fonts.body,
  fontSize: 13.5,
  outline: 'none',
};

const cardStyle = (accent: string) => ({
  padding: '16px',
  borderRadius: AppRadius.xl,
  background: linear([withAlpha(AppColors.plum, 0.56), withAlpha(AppColors.inkDeep, 0.84)], {
    begin: Align.topLeft,
    end: Align.bottomRight,
  }),
  ...insetBorder(withAlpha(accent, 0.34), 1),
});

const primaryBtnStyle = (disabled: boolean) => ({
  width: '100%',
  padding: '11px 16px',
  borderRadius: AppRadius.lg,
  background: linear([AppColors.deepRose, AppColors.auroraRose], {
    begin: Align.centerLeft,
    end: Align.centerRight,
  }),
  ...insetBorder(withAlpha(AppColors.blushGold, 0.48), 1),
  color: AppColors.petalWhite,
  fontFamily: Fonts.body,
  fontSize: 13.5,
  fontWeight: 700,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.6 : 1,
});

function FieldLabel({ children }: { children: string }) {
  return (
    <div
      style={{
        fontFamily: Fonts.body,
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: 0.7,
        textTransform: 'uppercase',
        color: AppColors.blushGold,
        marginBottom: 6,
      }}
    >
      {children}
    </div>
  );
}

export function ChatImportTab({
  bundle,
  currentUser,
  onSaved,
}: {
  bundle: CapsuleYearBundle;
  currentUser: string;
  onSaved: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [inspection, setInspection] = useState<ChatExportInspection | null>(null);
  const [platform, setPlatform] = useState<ChatPlatform>('messenger');
  const [khentSender, setKhentSender] = useState('');
  const [clairSender, setClairSender] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const preview: ChatExportAggregate | null = useMemo(() => {
    if (!rawText || !inspection) return null;
    try {
      return aggregateChatExport(rawText, fileName, {
        year: bundle.year,
        khentSender,
        clairSender,
        platformOverride: platform,
      });
    } catch {
      return null;
    }
  }, [rawText, fileName, inspection, bundle.year, khentSender, clairSender, platform]);

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setParseError(null);
    try {
      const text = await file.text();
      const info = inspectChatExport(text, file.name);
      setRawText(text);
      setFileName(file.name);
      setInspection(info);
      setPlatform(info.platform);
      const autoKhent = info.senders.find((s) => /khent/i.test(s.name))?.name ?? info.senders[0]?.name ?? '';
      const autoClair = info.senders.find((s) => /clair/i.test(s.name))?.name ?? info.senders[1]?.name ?? '';
      setKhentSender(autoKhent);
      setClairSender(autoClair);
    } catch (e) {
      setInspection(null);
      setRawText('');
      setParseError(e instanceof Error ? e.message : 'Could not parse that chat export.');
    }
  };

  const handleSave = async () => {
    if (!preview || preview.totalMessages === 0 || saving) return;
    setSaving(true);
    try {
      await saveChatImportSummary({
        year: bundle.year,
        platform: preview.platform,
        totalMessages: preview.totalMessages,
        khentCount: preview.khentCount,
        clairCount: preview.clairCount,
        monthlyCounts: preview.monthlyCounts,
        hourCounts: preview.hourCounts,
        activeDays: preview.activeDays,
        activeDayKeys: preview.activeDayKeys,
        importedBy: currentUser,
      });
      showSnackBar(`Saved ${preview.totalMessages.toLocaleString()} ${preview.platform} stats for ${bundle.year} Wrapped!`);
      onSaved();
    } catch (e) {
      Logger.e('[Capsule] Chat import save failed', e);
      showSnackBar('Could not save chat stats.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={cardStyle(AppColors.auroraTeal)}>
        <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
          External Chat Stats Import
        </div>
        <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMedium, marginTop: 2, marginBottom: 14 }}>
          Parsed 100% locally in your browser. Only counts, peak hours, and monthly totals are saved — raw messages are never uploaded.
        </div>

        <input
          ref={fileRef}
          type="file"
          accept=".json,.txt"
          onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
          style={{ display: 'none' }}
        />

        <button
          type="button"
          className="bare-button"
          onClick={() => fileRef.current?.click()}
          style={{
            width: '100%',
            padding: '14px',
            borderRadius: AppRadius.lg,
            background: withAlpha(AppColors.auroraTeal, 0.14),
            ...insetBorder(withAlpha(AppColors.auroraTeal, 0.45), 1),
            color: AppColors.petalWhite,
            fontFamily: Fonts.body,
            fontSize: 13.5,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            cursor: 'pointer',
          }}
        >
          <Icon name="upload_file" size={18} color={AppColors.auroraTeal} />
          {fileName ? `Loaded: ${fileName}` : 'Choose Messenger / Discord JSON or WhatsApp .txt'}
        </button>

        {parseError && (
          <div style={{ marginTop: 10, fontFamily: Fonts.body, fontSize: 12.5, color: AppColors.auroraRose }}>
            {parseError}
          </div>
        )}

        {inspection && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 11, marginTop: 14 }}>
            <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: AppColors.auroraTeal, fontWeight: 700 }}>
              Detected {inspection.platform.toUpperCase()} · {inspection.totalParsed.toLocaleString()} total messages
            </div>

            <div>
              <FieldLabel>Chat platform (saved separately per app)</FieldLabel>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as ChatPlatform)}
                style={inputStyle}
              >
                <option value="messenger">Messenger</option>
                <option value="instagram">Instagram</option>
                <option value="discord">Discord</option>
                <option value="whatsapp">WhatsApp</option>
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <FieldLabel>Khent&apos;s name in chat</FieldLabel>
                <select value={khentSender} onChange={(e) => setKhentSender(e.target.value)} style={inputStyle}>
                  <option value="">Select…</option>
                  {inspection.senders.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name} ({s.count})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel>Clair&apos;s name in chat</FieldLabel>
                <select value={clairSender} onChange={(e) => setClairSender(e.target.value)} style={inputStyle}>
                  <option value="">Select…</option>
                  {inspection.senders.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name} ({s.count})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {preview && (
              <div
                style={{
                  padding: '12px',
                  borderRadius: AppRadius.md,
                  background: withAlpha(AppColors.inkDeep, 0.7),
                  ...insetBorder(withAlpha(AppColors.blushGold, 0.3), 1),
                  fontFamily: Fonts.body,
                  fontSize: 13,
                  color: AppColors.petalWhite,
                }}
              >
                <div style={{ fontWeight: 700, color: AppColors.blushGold, marginBottom: 4 }}>
                  {bundle.year} Preview
                </div>
                <div>
                  {preview.totalMessages.toLocaleString()} messages · {preview.activeDays} active days
                </div>
                <div style={{ fontSize: 12, color: Derived.textMedium, marginTop: 2 }}>
                  Khent: {preview.khentCount.toLocaleString()} · Clair: {preview.clairCount.toLocaleString()}
                </div>
              </div>
            )}

            <button
              type="button"
              className="bare-button"
              disabled={!preview || preview.totalMessages === 0 || saving}
              onClick={() => void handleSave()}
              style={primaryBtnStyle(!preview || preview.totalMessages === 0 || saving)}
            >
              {saving ? 'Saving stats…' : `Save ${bundle.year} Chat Stats`}
            </button>
          </div>
        )}
      </div>

      {bundle.chatImports.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <FieldLabel>{`Saved Chat Imports (${bundle.year})`}</FieldLabel>
          {bundle.chatImports.map((c) => (
            <div key={c.id} style={cardStyle(AppColors.blushGold)}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontFamily: Fonts.body, fontSize: 13, fontWeight: 700, color: AppColors.blushGold, textTransform: 'capitalize' }}>
                  {c.platform}
                </span>
                <span style={{ fontFamily: Fonts.body, fontSize: 12, color: Derived.textMedium }}>
                  {c.activeDays} active days
                </span>
              </div>
              <div style={{ fontFamily: Fonts.display, fontSize: 28, fontWeight: 700, color: AppColors.petalWhite, marginTop: 2 }}>
                {c.totalMessages.toLocaleString()} messages
              </div>
              <div style={{ fontFamily: Fonts.body, fontSize: 12, color: Derived.textMuted }}>
                Khent: {c.khentCount.toLocaleString()} · Clair: {c.clairCount.toLocaleString()}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
