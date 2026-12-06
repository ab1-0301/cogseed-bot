import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ipcStream } from '@/api/bridge';
import type { StreamHandle } from '@/api/types';

export function useDashboardWatch(botId: string) {
  const client = useQueryClient();
  useEffect(() => {
    let watch: StreamHandle | undefined;
    let timer: number | undefined;
    function refresh() {
      timer = undefined;
      void client.invalidateQueries({ queryKey: ['thread-tasks', botId] });
      void client.invalidateQueries({ queryKey: ['task-evidence', botId] });
    }
    function dispose() {
      watch?.cancel();
      watch = undefined;
      window.clearTimeout(timer);
      timer = undefined;
    }
    function subscribe() {
      dispose();
      if (document.hidden || botId === 'commander') return;
      const stream = ipcStream('cogseed.dashboard.watch', {}, event => {
        if (watch === stream && event.type === 'change' && timer === undefined) {
          timer = window.setTimeout(refresh, 200);
        }
      });
      watch = stream;
      void stream.promise.catch(() => {
        if (watch === stream) refresh();
      });
    }
    function visibilityChanged() {
      subscribe();
      if (!document.hidden) refresh();
    }
    subscribe();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      dispose();
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [botId, client]);
}
