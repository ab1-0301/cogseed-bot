import { useEffect, useState } from 'react';
import '../../../renderer/avatar.css';
import '../../../renderer/modules/avatar.js';
import { LegacyIcon } from './LegacyIcon';

type Identity = { agent_id: string; icon?: string; color?: string };

declare global {
  interface Window {
    cogseedAvatarRenderer: {
      initAvatarCatalog(): Promise<boolean>;
      renderAvatarHtml(icon: string | undefined, color: string | undefined, options: {
        size: number;
        seed: string;
        resolveImage: (asset: string) => string;
      }): string;
    };
  }
}

const resources = import.meta.glob<string>([
  '../../../resources/avatars/**/*.webp',
  '../../../resources/icons/logo.png',
], { eager: true, query: '?url', import: 'default' });

export const brandAvatar = resources['../../../resources/icons/logo.png'];

export function useAvatarCatalog() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let current = true;
    void window.cogseedAvatarRenderer.initAvatarCatalog().then(ready => {
      if (current) setLoaded(ready);
    });
    return () => { current = false; };
  }, []);
  return loaded;
}

export function Avatar({ identity, size, catalogLoaded }: {
  identity: Identity;
  size: number;
  catalogLoaded: boolean;
}) {
  const html = catalogLoaded ? window.cogseedAvatarRenderer.renderAvatarHtml(identity.icon, identity.color, {
    size, seed: identity.agent_id, resolveImage: asset => resources[`../../${asset}`] || '',
  }) : '';
  return html
    ? <span className="candidate-avatar" aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />
    : <span className="candidate-avatar candidate-avatar--fallback" aria-hidden="true" style={{ width: size, height: size }}><LegacyIcon name="bot" /></span>;
}
