import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores/toast-store';

export function useCopyFeedback(durationMs = 1500) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const copy = useCallback((text: string) => {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      if (!mounted.current) return;
      setCopied(true);
      toast.success(t('toast.copied'));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        if (!mounted.current) return;
        setCopied(false);
      }, durationMs);
    }, () => {
      toast.error(t('common.error'));
    });
  }, [durationMs, t]);

  return { copied, copy };
}
