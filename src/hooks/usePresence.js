import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { touchLastSeen } from '../lib/actions.js';

const HEARTBEAT = 5 * 60 * 1000;

/**
 * Who's here right now, via Supabase Realtime presence.
 * Returns a Map of userId -> 'online' | 'away' (away = tab in the background).
 * Also records "last seen" for this user every few minutes.
 */
export function usePresence(meId) {
  const [presence, setPresence] = useState(() => new Map());

  useEffect(() => {
    if (!meId) return undefined;
    const channel = supabase.channel('presence-team', { config: { private: true, presence: { key: meId } } });
    const status = () => (document.hidden ? 'away' : 'online');

    channel.on('presence', { event: 'sync' }, () => {
      const state = channel.presenceState();
      const next = new Map();
      for (const [userId, metas] of Object.entries(state)) {
        // Online on any device beats away on another.
        next.set(userId, metas.some((m) => m.status === 'online') ? 'online' : 'away');
      }
      setPresence(next);
    });

    channel.subscribe((s) => {
      if (s === 'SUBSCRIBED') channel.track({ status: status() });
    });

    const onVisibility = () => {
      channel.track({ status: status() });
      if (!document.hidden) touchLastSeen().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibility);

    touchLastSeen().catch(() => {});
    const beat = setInterval(() => {
      if (!document.hidden) touchLastSeen().catch(() => {});
    }, HEARTBEAT);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(beat);
      supabase.removeChannel(channel);
    };
  }, [meId]);

  return presence;
}
