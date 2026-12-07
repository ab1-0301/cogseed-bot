import { create } from 'zustand';

type ToastTone = 'success' | 'info' | 'error';

interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

interface ToastState {
  items: ToastItem[];
  push: (message: string, tone?: ToastTone) => void;
  dismiss: (id: string) => void;
  clearAll: () => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToastStore = create<ToastState>((set) => ({
  items: [],
  push: (message, tone = 'success') => {
    const id = crypto.randomUUID();
    set((s) => {
      const evicted = s.items.length >= 4 ? s.items.slice(0, s.items.length - 3) : [];
      for (const old of evicted) {
        const oldTimer = timers.get(old.id);
        if (oldTimer) {
          clearTimeout(oldTimer);
          timers.delete(old.id);
        }
      }
      return { items: [...s.items.slice(-3), { id, message, tone }] };
    });
    const timer = setTimeout(() => {
      timers.delete(id);
      set((s) => ({ items: s.items.filter((item) => item.id !== id) }));
    }, 2800);
    timers.set(id, timer);
  },
  dismiss: (id) => {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
    set((s) => ({ items: s.items.filter((item) => item.id !== id) }));
  },
  clearAll: () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    set({ items: [] });
  },
}));

export const toast = {
  success: (message: string) => useToastStore.getState().push(message, 'success'),
  info: (message: string) => useToastStore.getState().push(message, 'info'),
  error: (message: string) => useToastStore.getState().push(message, 'error'),
};
