// User-owned saved tracks and exportable playlists stored in Firestore.
// Uses collision-free SHA-256 doc IDs prefixed by ownerId_ and owner-scoped track subcollections.

import {
  doc,
  setDoc,
  deleteDoc,
  addDoc,
  updateDoc,
  getDocs,
  writeBatch,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from './firebase.js';
import { serializeTrackForParty, tsToMillis } from './party.js';

async function hashTrackKey(trackKey) {
  const bytes = new TextEncoder().encode(String(trackKey));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createLibraryManager({ onSavedChange, onPlaylistsChange }) {
  let unsubSaved = null;
  let unsubPlaylists = null;
  const trackUnsubs = new Map();
  const playlistTracksMap = new Map();
  let savedMap = new Map();
  let rawPlaylists = [];

  function emitPlaylists() {
    const merged = rawPlaylists
      .map((pl) => ({
        ...pl,
        tracks: playlistTracksMap.get(pl.id) || [],
      }))
      .sort((a, b) => tsToMillis(b.updatedAt) - tsToMillis(a.updatedAt));
    onPlaylistsChange?.(merged);
  }

  function clearTrackUnsubs() {
    trackUnsubs.forEach((unsub) => unsub());
    trackUnsubs.clear();
    playlistTracksMap.clear();
  }

  function syncPlaylistTrackListeners(playlists, user) {
    const liveIds = new Set(playlists.map((p) => p.id));
    for (const [plId, unsub] of trackUnsubs.entries()) {
      if (!liveIds.has(plId)) {
        unsub();
        trackUnsubs.delete(plId);
        playlistTracksMap.delete(plId);
      }
    }
    playlists.forEach((pl) => {
      if (trackUnsubs.has(pl.id)) return;
      if (!pl.createdAt || typeof pl.createdAt.toMillis !== 'function') return;
      // Filter by ownerId matching firestore.rules; sort client-side to avoid composite index requirement.
      const qTracks = query(
        collection(db, 'playlists', pl.id, 'tracks'),
        where('ownerId', '==', user.uid),
        limit(60)
      );
      const unsub = onSnapshot(
        qTracks,
        (snap) => {
          const items = snap.docs
            .map((d) => ({
              trackDocId: d.id,
              createdAtMs: tsToMillis(d.data().createdAt),
              ...(d.data().track || {}),
            }))
            .sort((a, b) => a.createdAtMs - b.createdAtMs);
          playlistTracksMap.set(pl.id, items);
          emitPlaylists();
        },
        (err) => {
          console.warn('Could not load playlist tracks:', err.message);
          trackUnsubs.delete(pl.id);
        }
      );
      trackUnsubs.set(pl.id, unsub);
    });
  }

  function subscribe(user) {
    unsubSaved?.();
    unsubPlaylists?.();
    clearTrackUnsubs();
    unsubSaved = null;
    unsubPlaylists = null;
    savedMap = new Map();
    rawPlaylists = [];

    if (!user) {
      onSavedChange?.([]);
      onPlaylistsChange?.([]);
      return;
    }

    const qSaved = query(collection(db, 'savedTracks'), where('ownerId', '==', user.uid));
    unsubSaved = onSnapshot(
      qSaved,
      (snap) => {
        savedMap = new Map();
        const list = [];
        snap.docs.forEach((d) => {
          const item = { id: d.id, ...d.data() };
          savedMap.set(item.trackKey, item);
          list.push(item);
        });
        list.sort((a, b) => tsToMillis(b.createdAt) - tsToMillis(a.createdAt));
        onSavedChange?.(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'savedTracks')
    );

    const qPl = query(collection(db, 'playlists'), where('ownerId', '==', user.uid));
    unsubPlaylists = onSnapshot(
      qPl,
      (snap) => {
        rawPlaylists = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        syncPlaylistTrackListeners(rawPlaylists, user);
        emitPlaylists();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'playlists')
    );
  }

  return {
    subscribe,
    isSaved: (trackKey) => savedMap.has(trackKey),
    getSavedTracks: () => Array.from(savedMap.values()),
    getPlaylists: () => rawPlaylists.map((pl) => ({ ...pl, tracks: playlistTracksMap.get(pl.id) || [] })),

    async toggleSave(track) {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in required to save tracks.');
      const serialized = serializeTrackForParty(track);
      if (!serialized) throw new Error('Local files stay on your device.');

      const keyHash = await hashTrackKey(serialized.trackKey);
      const docId = `${user.uid}_${keyHash}`;
      const existing = savedMap.get(serialized.trackKey);
      if (existing) {
        try {
          await deleteDoc(doc(db, 'savedTracks', existing.id || docId));
          return false;
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `savedTracks/${existing.id || docId}`);
        }
      } else {
        const payload = {
          ownerId: user.uid,
          trackKey: serialized.trackKey,
          source: serialized.source,
          title: serialized.title,
          artist: serialized.artist,
          cover: serialized.cover,
          duration: serialized.duration,
          seedHex: serialized.seedHex,
          createdAt: serverTimestamp(),
        };
        if (serialized.youtubeId) payload.youtubeId = serialized.youtubeId;
        try {
          await setDoc(doc(db, 'savedTracks', docId), payload);
          return true;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `savedTracks/${docId}`);
        }
      }
    },

    async createPlaylist(name, initialTrack = null) {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in required to create playlists.');
      const cleanName = String(name || '').trim().slice(0, 60);
      if (!cleanName) throw new Error('Enter a playlist name.');
      let docRef;
      try {
        docRef = await addDoc(collection(db, 'playlists'), {
          ownerId: user.uid,
          name: cleanName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'playlists');
      }
      if (initialTrack) {
        await this.addTrackToPlaylist(docRef.id, initialTrack);
      }
      return docRef.id;
    },

    async addTrackToPlaylist(playlistId, track) {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in required.');
      const s = serializeTrackForParty(track);
      if (!s) throw new Error('Only YouTube and Studio tracks can be saved to cloud playlists.');
      const existingTracks = playlistTracksMap.get(playlistId) || [];
      if (existingTracks.some((t) => t.trackKey === s.trackKey)) return;
      if (existingTracks.length >= 60) throw new Error('Playlist limit reached (60 tracks max).');
      try {
        await addDoc(collection(db, 'playlists', playlistId, 'tracks'), {
          ownerId: user.uid,
          track: s,
          createdAt: serverTimestamp(),
        });
        await updateDoc(doc(db, 'playlists', playlistId), {
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `playlists/${playlistId}/tracks`);
      }
    },

    async deletePlaylist(playlistId) {
      const user = auth.currentUser;
      if (!user) return;
      try {
        for (let i = 0; i < 5; i++) {
          const snap = await getDocs(
            query(collection(db, 'playlists', playlistId, 'tracks'), where('ownerId', '==', user.uid), limit(100))
          );
          if (snap.empty) break;
          const batch = writeBatch(db);
          snap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
          if (snap.size < 100) break;
        }
        await deleteDoc(doc(db, 'playlists', playlistId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `playlists/${playlistId}`);
      }
    },
  };
}
