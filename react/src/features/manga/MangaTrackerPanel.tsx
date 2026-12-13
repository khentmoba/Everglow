import type { Dispatch, SetStateAction } from 'react';
import { Logger } from '../../core/system/logger';
import { withAlpha } from '../../core/theme/colors';
import { Icon } from '../../shared/widgets/Icon';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import {
  formatKatanaTime,
  pushKatanaTrackerProgress,
  saveKatanaTrackerData,
  saveKatanaTrackerTokens,
  type KatanaBookmark,
  type KatanaManga,
  type KatanaTrackerTokens,
} from './katanaService';
import { KatanaColors, KatanaFonts as Fonts, KatanaType } from './katanaTokens';
import { extractTrackerId, trackerFieldStyle } from './MangaSheetDialog';
import { KatanaButton } from './MangaUi';

export interface MangaTrackerPanelProps {
  detail: KatanaManga;
  detailBm: KatanaBookmark | undefined;
  userName: string;
  tablet: boolean;
  readCount: number;
  trackerSyncing: boolean;
  trackerTokensOpen: boolean;
  setTrackerTokensOpen: Dispatch<SetStateAction<boolean>>;
  trackerTokens: KatanaTrackerTokens;
  setTrackerTokens: Dispatch<SetStateAction<KatanaTrackerTokens>>;
  trackerAnilistDraft: string;
  setTrackerAnilistDraft: Dispatch<SetStateAction<string>>;
  trackerMalDraft: string;
  setTrackerMalDraft: Dispatch<SetStateAction<string>>;
  trackerKitsuDraft: string;
  setTrackerKitsuDraft: Dispatch<SetStateAction<string>>;
  trackerNoteDraft: string;
  setTrackerNoteDraft: Dispatch<SetStateAction<string>>;
  onAutoMatchAllTrackers: (manga: KatanaManga) => Promise<void>;
  onSyncAniList: (manga: KatanaManga, idOverride?: string) => Promise<void>;
  onSyncMal: (manga: KatanaManga, idOverride?: string) => Promise<void>;
  onSyncKitsu: (manga: KatanaManga, idOverride?: string) => Promise<void>;
  onPushAllLinkedTrackers: (manga: KatanaManga) => Promise<void>;
}

export function MangaTrackerPanel({
  detail,
  detailBm,
  userName,
  tablet,
  readCount,
  trackerSyncing,
  trackerTokensOpen,
  setTrackerTokensOpen,
  trackerTokens,
  setTrackerTokens,
  trackerAnilistDraft,
  setTrackerAnilistDraft,
  trackerMalDraft,
  setTrackerMalDraft,
  trackerKitsuDraft,
  setTrackerKitsuDraft,
  trackerNoteDraft,
  setTrackerNoteDraft,
  onAutoMatchAllTrackers,
  onSyncAniList,
  onSyncMal,
  onSyncKitsu,
  onPushAllLinkedTrackers,
}: MangaTrackerPanelProps) {
  return (
    <div
      style={{
        marginTop: 16,
        paddingTop: 14,
        borderTop: `1px solid ${KatanaColors.border}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Icon name="star" size={18} color={KatanaColors.accent} />
            <span style={{ ...KatanaType.title, fontSize: 14.5 }}>Personal Tracker & External IDs</span>
          </div>
          <span style={{ ...KatanaType.small, fontSize: 12 }}>
            Saved across your Everglow devices · Progress, status & rating sync with AniList, MyAnimeList & Kitsu via Everglow server proxy.
          </span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span style={KatanaType.small}>Rereads:</span>
          <button
            type="button"
            className="bare-button"
            aria-label="Decrease reread count"
            onClick={() => {
              const next = Math.max(0, (detailBm?.rereadCount ?? 0) - 1);
              void saveKatanaTrackerData(detail, userName, { rereadCount: next });
            }}
            style={{ width: 40, height: 40, borderRadius: 8, background: KatanaColors.surfaceAlt, border: `1px solid ${KatanaColors.border}`, display: 'grid', placeItems: 'center' }}
          >
            <Icon name="remove" size={16} color={KatanaColors.textMuted} />
          </button>
          <span style={{ ...KatanaType.small, color: KatanaColors.text, fontWeight: 700, minWidth: 16, textAlign: 'center' }}>
            {detailBm?.rereadCount ?? 0}
          </span>
          <button
            type="button"
            className="bare-button"
            aria-label="Increase reread count"
            onClick={() => {
              const next = (detailBm?.rereadCount ?? 0) + 1;
              void saveKatanaTrackerData(detail, userName, { rereadCount: next });
            }}
            style={{ width: 40, height: 40, borderRadius: 8, background: KatanaColors.surfaceAlt, border: `1px solid ${KatanaColors.border}`, display: 'grid', placeItems: 'center' }}
          >
            <Icon name="add" size={16} color={KatanaColors.textMuted} />
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <span style={{ ...KatanaType.small, marginRight: 4 }}>Score:</span>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => {
          const active = detailBm?.userScore === n;
          return (
            <button
              key={n}
              type="button"
              className="bare-button"
              onClick={() => {
                const nextScore = active ? null : n;
                void saveKatanaTrackerData(detail, userName, { userScore: nextScore })
                  .then(() => {
                    if ((detailBm?.anilistId || detailBm?.malId || detailBm?.kitsuId) && trackerTokens.autoPushTrackers !== false) {
                      void pushKatanaTrackerProgress(detail, userName, { userScore: nextScore });
                    }
                  })
                  .catch((e) => Logger.e('Manga: tracker score save failed', e));
              }}
              style={{
                minWidth: 40,
                height: 40,
                borderRadius: 8,
                background: active ? KatanaColors.accent : KatanaColors.surfaceAlt,
                border: `1px solid ${active ? KatanaColors.accent : KatanaColors.border}`,
                fontFamily: Fonts.body,
                fontSize: 13,
                fontWeight: 700,
                color: active ? KatanaColors.accentInk : KatanaColors.textMuted,
              }}
            >
              {n}
            </button>
          );
        })}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: tablet ? '1fr 1fr' : '1fr', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            value={trackerAnilistDraft}
            onChange={(e) => setTrackerAnilistDraft(e.target.value)}
            placeholder="AniList ID or link (e.g. 105398)"
            aria-label="AniList ID or link"
            style={trackerFieldStyle({ flex: 1, minWidth: 0, height: 40 })}
          />
          {detailBm?.anilistId && (
            <a
              href={`https://anilist.co/manga/${encodeURIComponent(detailBm.anilistId)}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open on AniList"
              title="Open on AniList"
              style={{
                height: 40,
                padding: '0 10px',
                borderRadius: 8,
                background: KatanaColors.surfaceAlt,
                border: `1px solid ${KatanaColors.borderStrong}`,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontFamily: Fonts.body,
                fontSize: 11.5,
                fontWeight: 700,
                color: KatanaColors.link,
                textDecoration: 'none',
                flexShrink: 0,
              }}
            >
              <span>AniList</span>
              <Icon name="open_in_new" size={13} color={KatanaColors.link} />
            </a>
          )}
        </div>
        <input
          value={trackerMalDraft}
          onChange={(e) => setTrackerMalDraft(e.target.value)}
          placeholder="MyAnimeList ID or URL (auto-syncs)"
          aria-label="MyAnimeList ID or URL"
          style={trackerFieldStyle()}
        />
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            value={trackerKitsuDraft}
            onChange={(e) => setTrackerKitsuDraft(e.target.value)}
            placeholder="Kitsu ID or URL (auto-syncs)"
            aria-label="Kitsu ID or URL"
            style={trackerFieldStyle({ flex: 1 })}
          />
          {detailBm?.kitsuId && (
            <a
              href={`https://kitsu.app/manga/${encodeURIComponent(detailBm.kitsuId)}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open on Kitsu"
              style={{
                height: 36,
                padding: '0 10px',
                borderRadius: 8,
                background: KatanaColors.surfaceAlt,
                border: `1px solid ${KatanaColors.borderStrong}`,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontFamily: Fonts.body,
                fontSize: 11.5,
                fontWeight: 700,
                color: KatanaColors.accentSoft,
                textDecoration: 'none',
                flexShrink: 0,
              }}
            >
              <span>Kitsu</span>
              <Icon name="open_in_new" size={13} color={KatanaColors.accentSoft} />
            </a>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <KatanaButton
            label={trackerSyncing ? 'Matching…' : 'Auto-Match All 7 Trackers'}
            icon="auto_fix_high"
            size="sm"
            color={KatanaColors.accent}
            disabled={trackerSyncing}
            onClick={() => void onAutoMatchAllTrackers(detail)}
          />
          <KatanaButton
            label={trackerSyncing ? 'Syncing…' : detailBm?.anilistId ? 'Sync AniList' : 'Link & Sync AniList'}
            icon="sync"
            size="sm"
            filled={false}
            color={KatanaColors.link}
            disabled={trackerSyncing}
            onClick={() => void onSyncAniList(detail, extractTrackerId(trackerAnilistDraft, 'anilist') || detailBm?.anilistId)}
          />
          <KatanaButton
            label={trackerSyncing ? 'Syncing…' : detailBm?.malId ? 'Sync MAL' : 'Link & Sync MAL'}
            icon="sync"
            size="sm"
            filled={false}
            color={KatanaColors.link}
            disabled={trackerSyncing}
            onClick={() => void onSyncMal(detail, extractTrackerId(trackerMalDraft, 'mal') || detailBm?.malId)}
          />
          <KatanaButton
            label={trackerSyncing ? 'Syncing…' : detailBm?.kitsuId ? 'Sync Kitsu' : 'Link & Sync Kitsu'}
            icon="sync"
            size="sm"
            filled={false}
            color={KatanaColors.accentSoft}
            disabled={trackerSyncing}
            onClick={() => void onSyncKitsu(detail, extractTrackerId(trackerKitsuDraft, 'kitsu') || detailBm?.kitsuId)}
          />
          {(detailBm?.anilistId || detailBm?.malId || detailBm?.kitsuId || detailBm?.mangaUpdatesId || detailBm?.shikimoriId || detailBm?.bangumiId || detailBm?.comickId) && (
            <KatanaButton
              label={trackerSyncing ? 'Pushing…' : 'Push Progress Now'}
              icon="cloud_upload"
              size="sm"
              filled={false}
              color={KatanaColors.green}
              disabled={trackerSyncing}
              onClick={() => void onPushAllLinkedTrackers(detail)}
            />
          )}
          <button
            type="button"
            className="bare-button"
            aria-pressed={Boolean(detailBm?.ignoreUpdates)}
            onClick={() => {
              const nextIgnore = !detailBm?.ignoreUpdates;
              void saveKatanaTrackerData(detail, userName, { ignoreUpdates: nextIgnore });
              showSnackBar(
                nextIgnore
                  ? `Automatic update checks paused for ${detail.title}`
                  : `Automatic update checks resumed for ${detail.title}`,
              );
            }}
            style={{
              minHeight: 36,
              padding: '4px 10px',
              borderRadius: 99,
              background: detailBm?.ignoreUpdates ? withAlpha(KatanaColors.orange, 0.16) : KatanaColors.surfaceAlt,
              border: `1px solid ${detailBm?.ignoreUpdates ? KatanaColors.orange : KatanaColors.border}`,
              fontFamily: Fonts.body,
              fontSize: 11.5,
              fontWeight: 700,
              color: detailBm?.ignoreUpdates ? KatanaColors.orange : KatanaColors.textMuted,
            }}
          >
            {detailBm?.ignoreUpdates ? 'Updates Paused' : 'Auto-Updates On'}
          </button>
          <button
            type="button"
            className="bare-button"
            onClick={() => setTrackerTokensOpen((v) => !v)}
            style={{
              minHeight: 34,
              padding: '0 10px',
              borderRadius: 8,
              background: trackerTokensOpen ? KatanaColors.chipSelectedBg : KatanaColors.surfaceAlt,
              border: `1px solid ${trackerTokensOpen ? KatanaColors.chipSelectedBorder : KatanaColors.border}`,
              fontFamily: Fonts.body,
              fontSize: 11.5,
              fontWeight: 600,
              color: KatanaColors.textMuted,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Icon name="key" size={13} color={KatanaColors.accent} />
            <span>Tracker OAuth Tokens</span>
          </button>
          {detailBm?.anilistScore != null && (
            <span style={{ ...KatanaType.small, color: KatanaColors.text, fontWeight: 700 }}>
              AniList {detailBm.anilistScore}%
            </span>
          )}
          {detailBm?.malScore != null && (
            <span style={{ ...KatanaType.small, color: KatanaColors.text, fontWeight: 700 }}>
              MAL ★ {detailBm.malScore.toFixed(2)}
              {detailBm.malRank ? ` · #${detailBm.malRank}` : ''}
              {detailBm.malTotalChapters ? ` · ${detailBm.malTotalChapters} ch` : ''}
            </span>
          )}
          {detailBm?.kitsuScore != null && (
            <span style={{ ...KatanaType.small, color: KatanaColors.text, fontWeight: 700 }}>
              Kitsu {detailBm.kitsuScore.toFixed(1)}%
            </span>
          )}
        </div>
        {detailBm?.lastSyncedAt && (
          <span style={{ ...KatanaType.small, fontSize: 12, color: KatanaColors.green }}>
            Synced {formatKatanaTime(detailBm.lastSyncedAt)}
            {detailBm.lastPushedChapter != null
              ? ` · Pushed Ch. ${detailBm.lastPushedChapter}`
              : detailBm.malTotalChapters != null && readCount > 0
                ? ` · Local ${readCount}/${detailBm.malTotalChapters} ch`
                : ''}
          </span>
        )}
      </div>

      {trackerTokensOpen && (
        <div
          style={{
            padding: 10,
            borderRadius: 10,
            background: KatanaColors.surfaceAlt,
            border: `1px solid ${KatanaColors.borderStrong}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ ...KatanaType.small, fontWeight: 700, color: KatanaColors.text }}>
              Bidirectional Tracker Push (via Server Proxy)
            </span>
            <button
              type="button"
              className="bare-button"
              role="switch"
              aria-checked={trackerTokens.autoPushTrackers !== false}
              onClick={() => {
                const next = saveKatanaTrackerTokens(userName, {
                  autoPushTrackers: trackerTokens.autoPushTrackers === false,
                });
                setTrackerTokens(next);
              }}
              style={{
                padding: '3px 9px',
                borderRadius: 99,
                background: trackerTokens.autoPushTrackers !== false ? KatanaColors.chipSelectedBg : KatanaColors.background,
                border: `1px solid ${trackerTokens.autoPushTrackers !== false ? KatanaColors.chipSelectedBorder : KatanaColors.border}`,
                fontFamily: Fonts.body,
                fontSize: 11.5,
                fontWeight: 700,
                color: trackerTokens.autoPushTrackers !== false ? KatanaColors.chipSelectedText : KatanaColors.textMuted,
              }}
            >
              Auto-push on chapter/status/score change: {trackerTokens.autoPushTrackers !== false ? 'On' : 'Off'}
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: tablet ? 'repeat(3, 1fr)' : '1fr', gap: 6 }}>
            {(
              [
                ['anilistToken', 'AniList OAuth token (optional)', 'AniList OAuth token'],
                ['malToken', 'MyAnimeList OAuth token (optional)', 'MyAnimeList OAuth token'],
                ['kitsuToken', 'Kitsu OAuth token (optional)', 'Kitsu OAuth token'],
              ] as const
            ).map(([key, placeholder, ariaLabel]) => (
              <input
                key={key}
                type="password"
                value={trackerTokens[key] ?? ''}
                onChange={(e) => setTrackerTokens(saveKatanaTrackerTokens(userName, { [key]: e.target.value }))}
                placeholder={placeholder}
                aria-label={ariaLabel}
                style={trackerFieldStyle({ fontSize: 12 })}
              />
            ))}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          value={trackerNoteDraft}
          onChange={(e) => setTrackerNoteDraft(e.target.value)}
          placeholder="Personal note (e.g. Great arc starts at Ch. 24)..."
          aria-label="Personal tracker note"
          style={trackerFieldStyle({ flex: 1, minWidth: 200 })}
        />
        <KatanaButton
          label="Save Tracker"
          icon="check"
          size="sm"
          onClick={() => {
            const al = extractTrackerId(trackerAnilistDraft, 'anilist');
            const kt = extractTrackerId(trackerKitsuDraft, 'kitsu');
            const mal = extractTrackerId(trackerMalDraft, 'mal');
            void saveKatanaTrackerData(detail, userName, {
              anilistId: al || null,
              kitsuId: kt || null,
              malId: mal || null,
              trackerNote: trackerNoteDraft.trim() || null,
              lastSyncedAt: new Date(),
            });
            showSnackBar('Tracker saved');
          }}
        />
      </div>
    </div>
  );
}
