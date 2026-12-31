// Couple-only Memory Capsule — low-friction capture hub for 2026 & 2027 Wrapped.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { EverglowBackground, type RadialGlow } from '../../shared/widgets/EverglowBackground';
import { Icon } from '../../shared/widgets/Icon';
import { loadCapsuleYear } from './capsuleService';
import { ChatImportTab } from './CapsuleChatImportTab';
import { YearInMemoriesTab } from './CapsuleMemoriesTab';
import { SundayRecapTab } from './CapsuleRecapTab';
import { MonthlyPicksTab, QuarterlyQaTab } from './CapsuleTabs';
import {
  CAPSULE_YEARS,
  isoWeeksInYear,
  resolveCapsuleYear,
  type CapsuleYear,
  type CapsuleYearBundle,
} from './capsuleTypes';

type CapsuleTab = 'recap' | 'monthly' | 'qa' | 'chat' | 'memories';

const CAPSULE_GLOWS: RadialGlow[] = [
  { color: AppColors.deepRose, alignment: [-0.7, -0.8], size: 0.9, opacity: 0.2 },
  { color: AppColors.auroraGold, alignment: [0.8, 0.75], size: 0.8, opacity: 0.14 },
  { color: AppColors.softLavender, alignment: [0.1, 0.35], size: 0.7, opacity: 0.1 },
];

const TABS: ReadonlyArray<{ id: CapsuleTab; label: string; icon: string }> = [
  { id: 'recap', label: 'Sunday Recap', icon: 'wb_twilight' },
  { id: 'monthly', label: 'Monthly Picks', icon: 'calendar_month' },
  { id: 'qa', label: 'Motchi Q&A', icon: 'pets' },
  { id: 'chat', label: 'Chat Import', icon: 'chat_bubble' },
  { id: 'memories', label: 'Year in Memories', icon: 'auto_stories' },
];

export function CapsulePage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialYear: CapsuleYear = resolveCapsuleYear(searchParams.get('year'));
  const initialTab = (searchParams.get('tab') as CapsuleTab | null) ?? 'recap';

  const [year, setYear] = useState<CapsuleYear>(initialYear);
  const [tab, setTab] = useState<CapsuleTab>(TABS.some((t) => t.id === initialTab) ? initialTab : 'recap');
  const [bundle, setBundle] = useState<CapsuleYearBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (auth.isReady && !auth.isCoupleUser) {
      void navigate('/cinema', { replace: true });
    }
  }, [auth.isReady, auth.isCoupleUser, navigate]);

  const refresh = useCallback(() => setReloadTick((t) => t + 1), []);

  useEffect(() => {
    if (!auth.isReady || !auth.isCoupleUser) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void loadCapsuleYear(year)
      .then((res) => {
        if (!alive) return;
        setBundle(res);
      })
      .catch((e) => {
        if (!alive) return;
        Logger.e('[CapsulePage] failed to load capsule', e);
        setError('Could not load your Memory Capsule right now.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [auth.isReady, auth.isCoupleUser, year, reloadTick]);

  const selectYear = (next: CapsuleYear) => {
    setYear(next);
    const params = new URLSearchParams(searchParams);
    params.set('year', String(next));
    setSearchParams(params, { replace: true });
  };

  const selectTab = (next: CapsuleTab) => {
    setTab(next);
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  if (auth.isReady && !auth.isCoupleUser) return null;

  const displayedBundle = bundle && bundle.year === year ? bundle : null;
  const uniqueWeeks = displayedBundle ? new Set(displayedBundle.recaps.map((r) => r.weekKey)).size : 0;
  const uniqueMonths = displayedBundle ? new Set(displayedBundle.monthlyPicks.map((m) => m.month)).size : 0;
  const uniqueQuarters = displayedBundle ? new Set(displayedBundle.quarterlyQa.map((q) => q.quarter)).size : 0;
  const chatImportsCount = displayedBundle ? displayedBundle.chatImports.length : 0;

  return (
    <div style={{ position: 'relative', minHeight: '100dvh', background: AppColors.inkDeep }}>
      <EverglowBackground baseColor={AppColors.inkDeep} glows={CAPSULE_GLOWS} />

      <div
        style={{
          position: 'relative',
          zIndex: 1,
          maxWidth: 680,
          margin: '0 auto',
          paddingTop: 'calc(var(--safe-top, env(safe-area-inset-top, 0px)) + 14px)',
          paddingBottom: 'calc(var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 32px)',
          paddingLeft: 16,
          paddingRight: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <button
            type="button"
            className="bare-button"
            aria-label="Back to dashboard"
            onClick={() => navigate('/dashboard')}
            style={{
              width: 38,
              height: 38,
              borderRadius: '50%',
              background: withAlpha(AppColors.moonlight, 0.1),
              ...insetBorder(withAlpha(AppColors.moonlight, 0.16), 1),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="arrow_back" size={19} color={AppColors.petalWhite} />
          </button>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: Fonts.display, fontSize: 26, fontWeight: 700, lineHeight: 1.05, color: AppColors.petalWhite }}>
              Memory Capsule
            </div>
            <div style={{ fontFamily: Fonts.body, fontSize: 12, color: Derived.textMedium }}>
              Little moments worth keeping, just for you two
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              padding: 3,
              borderRadius: AppRadius.full,
              background: withAlpha(AppColors.inkDeep, 0.72),
              ...insetBorder(withAlpha(AppColors.blushGold, 0.32), 1),
            }}
          >
            {CAPSULE_YEARS.map((y) => {
              const active = year === y;
              return (
                <button
                  key={y}
                  type="button"
                  className="bare-button"
                  aria-pressed={active}
                  onClick={() => selectYear(y)}
                  style={{
                    padding: '6px 11px',
                    borderRadius: AppRadius.full,
                    background: active
                      ? linear([AppColors.deepRose, AppColors.auroraRose], { begin: Align.centerLeft, end: Align.centerRight })
                      : 'transparent',
                    fontFamily: Fonts.body,
                    fontSize: 12,
                    fontWeight: 700,
                    color: active ? AppColors.petalWhite : Derived.textMuted,
                    cursor: 'pointer',
                  }}
                >
                  {y}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
          {[
            { label: 'Weeks', value: `${uniqueWeeks}/${isoWeeksInYear(year)}`, color: AppColors.auroraRose },
            { label: 'Months', value: `${uniqueMonths}/12`, color: AppColors.auroraGold },
            { label: 'Q&As', value: `${uniqueQuarters}/4`, color: AppColors.softLavender },
            { label: 'Chats', value: `${chatImportsCount}`, color: AppColors.auroraTeal },
          ].map((stat) => (
            <div
              key={stat.label}
              style={{
                padding: '10px 8px',
                borderRadius: AppRadius.lg,
                background: withAlpha(AppColors.plum, 0.45),
                ...insetBorder(withAlpha(stat.color, 0.3), 1),
                textAlign: 'center',
              }}
            >
              <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: stat.color, lineHeight: 1.05 }}>
                {stat.value}
              </div>
              <div style={{ fontFamily: Fonts.body, fontSize: 11, color: Derived.textMedium, marginTop: 2 }}>
                {stat.label}
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }} role="tablist">
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                className="bare-button"
                onClick={() => selectTab(t.id)}
                style={{
                  gridColumn: t.id === 'memories' ? '1 / -1' : undefined,
                  padding: '10px 12px',
                  borderRadius: AppRadius.lg,
                  background: active ? withAlpha(AppColors.auroraRose, 0.22) : withAlpha(AppColors.inkDeep, 0.65),
                  ...insetBorder(active ? AppColors.auroraRose : withAlpha(AppColors.moonlight, 0.14), 1),
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 7,
                  fontFamily: Fonts.body,
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: active ? AppColors.petalWhite : Derived.textMedium,
                  cursor: 'pointer',
                }}
              >
                <Icon name={t.icon} size={16} color={active ? AppColors.auroraRose : Derived.textMuted} />
                {t.label}
              </button>
            );
          })}
        </div>

        {error ? (
          <div style={{ textAlign: 'center', padding: 28, color: Derived.textMedium, fontFamily: Fonts.body, fontSize: 13.5 }}>
            {error}
          </div>
        ) : loading && !displayedBundle ? (
          <div style={{ padding: 40, display: 'flex', justifyContent: 'center' }}>
            <CircularProgress size={26} strokeWidth={2.2} color={AppColors.auroraRose} />
          </div>
        ) : displayedBundle ? (
          <>
            {tab === 'recap' && (
              <SundayRecapTab
                bundle={displayedBundle}
                currentUser={auth.currentUser ?? 'khentsgdz'}
                onSaved={refresh}
              />
            )}
            {tab === 'monthly' && (
              <MonthlyPicksTab
                bundle={displayedBundle}
                currentUser={auth.currentUser ?? 'khentsgdz'}
                onSaved={refresh}
              />
            )}
            {tab === 'qa' && (
              <QuarterlyQaTab
                bundle={displayedBundle}
                currentUser={auth.currentUser ?? 'khentsgdz'}
                onSaved={refresh}
              />
            )}
            {tab === 'chat' && (
              <ChatImportTab
                bundle={displayedBundle}
                currentUser={auth.currentUser ?? 'khentsgdz'}
                onSaved={refresh}
              />
            )}
            {tab === 'memories' && <YearInMemoriesTab bundle={displayedBundle} onOpenTab={selectTab} />}
          </>
        ) : null}
      </div>
    </div>
  );
}
