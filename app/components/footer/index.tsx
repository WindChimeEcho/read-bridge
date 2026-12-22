'use client';

import { Button, ColorPicker, Popover, Segmented, Slider, Tooltip, theme } from 'antd';
import {
  AimOutlined,
  CaretRightOutlined,
  CloseOutlined,
  CustomerServiceOutlined,
  HistoryOutlined,
  LoadingOutlined,
  PauseOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
} from '@ant-design/icons';
import { usePathname } from 'next/navigation';
import { useStyleStore, FontSize } from '@/store/useStyleStore';
import { useReaderSessionStore } from '@/store/useReaderSessionStore';
import { useReaderTTSBridgeStore } from '@/store/useReaderTTSBridgeStore';
import { useSiderStore } from '@/store/useSiderStore';
import { useEffect, useState } from 'react';
import { useTranslation } from '@/i18n/useTranslation';
import { getEffectiveTextColor } from '@/config/theme';

const SPEED_PRESETS = [0.8, 1.0, 1.25, 1.5, 1.75];

export default function Footer() {
  const { token } = theme.useToken();
  const { t } = useTranslation();
  const pathname = usePathname();
  const readingId = useSiderStore(state => state.readingId);
  const activeBookId = useReaderSessionStore(state => state.activeBookId);
  const openReadingLog = useReaderSessionStore(state => state.openReadingLog);
  const ttsBridge = useReaderTTSBridgeStore();
  const {
    readingTheme,
    useCustomTextColor,
    lightModeTextColor,
    darkModeTextColor,
    setLightModeTextColor,
    setDarkModeTextColor,
    resetTextColors,
    fontSize,
    setFontSize,
  } = useStyleStore();
  const [mounted, setMounted] = useState(false);
  const [tempColor, setTempColor] = useState('');

  const effectiveTextColor = getEffectiveTextColor(
    readingTheme,
    lightModeTextColor,
    darkModeTextColor,
    useCustomTextColor
  );

  useEffect(() => {
    setMounted(true);
    setTempColor(effectiveTextColor);
  }, [effectiveTextColor]);

  if (!mounted) return null;

  const handleConfirm = () => {
    if (readingTheme === 'dark') {
      setDarkModeTextColor(tempColor);
    } else {
      setLightModeTextColor(tempColor);
    }
  };

  const isReadRoute = pathname === '/read' || Boolean(pathname?.startsWith('/read/'));
  const showReadControls = Boolean(isReadRoute && readingId && activeBookId === readingId);
  const showTTSControls = Boolean(showReadControls && ttsBridge.mounted && ttsBridge.hasUnits && ttsBridge.actions);
  const isTTSActive = showTTSControls && ttsBridge.status !== 'idle';

  const speedPopover = ttsBridge.actions ? (
    <div className="w-48 p-1 space-y-2">
      <div className="flex items-center justify-between text-xs text-[var(--rb-text-secondary)]">
        <span>{t('settings.ttsSpeed')}</span>
        <span className="font-semibold text-[var(--rb-accent)] tabular-nums">
          {ttsBridge.speedRatio.toFixed(2).replace(/\.00$/, '.0')}x
        </span>
      </div>
      <Slider
        min={0.75}
        max={2.0}
        step={0.05}
        value={ttsBridge.speedRatio}
        onChange={val => ttsBridge.actions?.setSpeed(val)}
        tooltip={{ formatter: val => `${val}x` }}
      />
      <div className="flex items-center justify-between gap-1">
        {SPEED_PRESETS.map(preset => (
          <button
            key={preset}
            type="button"
            onClick={() => ttsBridge.actions?.setSpeed(preset)}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
              Math.abs(ttsBridge.speedRatio - preset) < 0.02
                ? 'bg-[var(--rb-accent)] text-[var(--rb-accent-contrast)]'
                : 'bg-[var(--rb-bg-muted)] text-[var(--rb-text-secondary)] hover:text-[var(--rb-text-primary)]'
            }`}
          >
            {preset}x
          </button>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div
      className="w-full h-full flex justify-between items-center border-t pl-4 pr-3 gap-3 overflow-hidden"
      style={{
        borderColor: token.colorBorder,
        backgroundColor: token.colorBgContainer,
      }}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <ColorPicker
          value={tempColor}
          size="small"
          onChange={(color) => {
            setTempColor(color.toHexString());
          }}
          panelRender={(panel) => (
            <div className="flex flex-col gap-2">
              {panel}
              <div className="flex gap-2">
                <Button type="text" className="flex-1" onClick={handleConfirm}>
                  {t('theme.changeTextColor')}
                </Button>
                {useCustomTextColor && (
                  <Button type="text" onClick={resetTextColors}>
                    {t('theme.resetTextColor')}
                  </Button>
                )}
              </div>
            </div>
          )}
        />
        <Segmented
          options={[
            { label: t('fontSize.small'), value: 'small' as FontSize },
            { label: t('fontSize.medium'), value: 'medium' as FontSize },
            { label: t('fontSize.large'), value: 'large' as FontSize },
          ]}
          value={fontSize}
          onChange={setFontSize}
          size="small"
        />
      </div>

      {showReadControls && (
        <div className="flex items-center gap-0.5 shrink-0">
          {showTTSControls && !isTTSActive && (
            <Tooltip title={t('readerTts.listen')}>
              <Button
                type="text"
                size="small"
                icon={<CustomerServiceOutlined />}
                onClick={() => ttsBridge.actions?.togglePlayPause()}
                aria-label={t('readerTts.listen')}
                className="!h-[22px] !w-[24px] !p-0 !text-[var(--rb-text-secondary)] hover:!text-[var(--rb-accent)]"
              />
            </Tooltip>
          )}

          {isTTSActive && ttsBridge.actions && (
            <>
              <Tooltip title={t('readerTts.prevSentence')}>
                <Button
                  type="text"
                  size="small"
                  icon={<StepBackwardOutlined />}
                  disabled={ttsBridge.currentUnitIndex <= 0}
                  onClick={ttsBridge.actions.prevUnit}
                  aria-label={t('readerTts.prevSentence')}
                  className="!h-[22px] !w-[22px] !p-0 !text-[var(--rb-text-secondary)] hover:!text-[var(--rb-text-primary)]"
                />
              </Tooltip>

              <Tooltip
                title={
                  ttsBridge.status === 'playing' || ttsBridge.status === 'loading'
                    ? t('readerTts.pause')
                    : t('readerTts.play')
                }
              >
                <Button
                  type="text"
                  size="small"
                  icon={
                    ttsBridge.status === 'loading' ? (
                      <LoadingOutlined spin />
                    ) : ttsBridge.status === 'playing' ? (
                      <PauseOutlined />
                    ) : (
                      <CaretRightOutlined />
                    )
                  }
                  onClick={ttsBridge.actions.togglePlayPause}
                  aria-label={
                    ttsBridge.status === 'playing' || ttsBridge.status === 'loading'
                      ? t('readerTts.pause')
                      : t('readerTts.play')
                  }
                  className="!h-[22px] !w-[24px] !p-0 !text-[var(--rb-accent)] !bg-[var(--rb-tts-sentence-bg)]"
                />
              </Tooltip>

              <Tooltip title={t('readerTts.nextSentence')}>
                <Button
                  type="text"
                  size="small"
                  icon={<StepForwardOutlined />}
                  disabled={ttsBridge.currentUnitIndex >= ttsBridge.totalUnits - 1}
                  onClick={ttsBridge.actions.nextUnit}
                  aria-label={t('readerTts.nextSentence')}
                  className="!h-[22px] !w-[22px] !p-0 !text-[var(--rb-text-secondary)] hover:!text-[var(--rb-text-primary)]"
                />
              </Tooltip>

              <Popover content={speedPopover} trigger="click" placement="topRight">
                <Button
                  type="text"
                  size="small"
                  className="!h-[22px] !px-1.5 !text-[11px] tabular-nums !text-[var(--rb-text-primary)]"
                >
                  {ttsBridge.speedRatio.toFixed(2).replace(/\.00$/, '.0')}x
                </Button>
              </Popover>

              <Tooltip title={t('readerTts.autoScrollTooltip')}>
                <Button
                  type="text"
                  size="small"
                  icon={<AimOutlined />}
                  onClick={ttsBridge.actions.toggleAutoScrollFollow}
                  aria-label={t('readerTts.autoScroll')}
                  className={`!h-[22px] !w-[22px] !p-0 ${
                    ttsBridge.autoScrollFollow
                      ? '!text-[var(--rb-accent)]'
                      : '!text-[var(--rb-text-secondary)]'
                  }`}
                />
              </Tooltip>

              <Tooltip title={t('readerTts.stop')}>
                <Button
                  type="text"
                  size="small"
                  icon={<CloseOutlined />}
                  onClick={ttsBridge.actions.stop}
                  aria-label={t('readerTts.stop')}
                  className="!h-[22px] !w-[22px] !p-0 !text-[var(--rb-text-secondary)] hover:!text-[var(--rb-text-primary)]"
                />
              </Tooltip>

              <span className="w-px h-3 mx-1 bg-[var(--rb-border)]" />
            </>
          )}

          <Tooltip title={t('readingLog.buttonLabel')}>
            <Button
              type="text"
              size="small"
              icon={<HistoryOutlined />}
              onClick={openReadingLog}
              aria-label={t('readingLog.buttonLabel')}
              className="!h-[22px] !w-[24px] !p-0 !text-[var(--rb-text-secondary)] hover:!text-[var(--rb-text-primary)] shrink-0"
            />
          </Tooltip>
        </div>
      )}
    </div>
  );
}
