// Global Listening Party Manager powered by real-time Firestore sync.
// Hardened with UID-keyed memberProfiles, epoch-scoped queue/events subcollections,
// host lock-rejoin support, batch cleanup on close, and serverTimestamp() sync.

import {
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  addDoc,
  writeBatch,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from './firebase.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MEMBER_COLORS = ['#00838F', '#B85C27', '#0F766E', '#A64B63', '#3F6F58', '#2563EB'];

export function generatePartyCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

export function normalizePartyCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

export function tsToMillis(ts) {
  if (!ts) return Date.now();
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  return Date.now();
}

export function clampPos(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(86400, n);
}

export function serializeTrackForParty(track) {
  if (!track || (track.source !== 'youtube' && track.source !== 'studio')) return null;
  const source = track.source === 'youtube' ? 'youtube' : 'studio';
  if (source === 'youtube' && !/^[A-Za-z0-9_-]{11}$/.test(track.youtubeId || '')) {
    return null;
  }

  const rawCover = String(track.ytThumb || track.cover || '/assets/ocean-glass.jpg').trim();
  const fallbackCover = (source === 'youtube' && track.youtubeId)
    ? `https://i.ytimg.com/vi/${track.youtubeId}/hqdefault.jpg`
    : '/assets/ocean-glass.jpg';
  const safeCover = (
    (rawCover.startsWith('/assets/') && !rawCover.includes('..') && /^\/assets\/[A-Za-z0-9._/-]{1,292}$/.test(rawCover)) ||
    /^https:\/\/[^\s"'<>]{1,292}$/.test(rawCover)
  ) ? rawCover : fallbackCover;

  const rawBpm = Number(track.bpm);
  const safeBpm = Number.isFinite(rawBpm) ? Math.max(30, Math.min(260, Math.round(rawBpm))) : 84;
  const rawDur = Number(track.duration);
  const safeDur = Number.isFinite(rawDur) ? Math.max(0, Math.min(86400, Math.round(rawDur))) : 0;

  const title = String(track.title || 'Untitled Track').replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 140) || 'Untitled Track';
  const artist = String(track.artist || 'Unknown Artist').replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 80) || 'Unknown Artist';

  const out = {
    trackKey: String(track.trackKey || track.id || 'studio-tidal').replace(/[\r\n\x00-\x1f\x7f]+/g, '').trim().slice(0, 80) || 'studio-tidal',
    source,
    title,
    artist,
    cover: safeCover,
    duration: safeDur,
    isLive: Boolean(track.isLive),
    bpm: safeBpm,
    seedHex: /^#[0-9A-Fa-f]{6}$/.test(track.seedHex || '') ? track.seedHex : '#00838F',
  };
  if (source === 'youtube') {
    out.youtubeId = track.youtubeId;
  }
  return out;
}

// Never expose email addresses or email local-parts in shared party room docs.
function shortName(user) {
  const raw = (user?.displayName || '').trim();
  const first = raw.split(/\s+/)[0]?.slice(0, 24);
  if (!first || first.includes('@')) return 'Listener';
  return first;
}

function colorForUid(uid) {
  let hash = 0;
  for (let i = 0; i < uid.length; i++) hash = (hash * 31 + uid.charCodeAt(i)) >>> 0;
  return MEMBER_COLORS[hash % MEMBER_COLORS.length];
}

async function deleteSubcollectionDocs(code, subName, createdAtTs) {
  if (!createdAtTs || typeof createdAtTs.toMillis !== 'function') return;
  try {
    const colRef = collection(db, 'partyRooms', code, subName);
    for (let i = 0; i < 5; i++) {
      const q = query(colRef, where('createdAt', '>=', createdAtTs), limit(200));
      const snap = await getDocs(q);
      if (snap.empty) return;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (snap.size < 200) return;
    }
  } catch (err) {
    console.warn(`Could not clear party ${subName}:`, err.message);
  }
}

export function createPartyManager({ onRoomUpdate, onQueueUpdate, onEvents, onMyRooms }) {
  let activeCode = null;
  let unsubRoom = null;
  let unsubQueue = null;
  let unsubEvents = null;
  let unsubMyRooms = null;
  let attachedEpochMs = null;
  let lastRoom = null;
  let lastQueue = [];

  function detachSubListeners() {
    unsubQueue?.();
    unsubQueue = null;
    unsubEvents?.();
    unsubEvents = null;
    attachedEpochMs = null;
  }

  function leaveLocalListeners() {
    unsubRoom?.();
    unsubRoom = null;
    detachSubListeners();
    activeCode = null;
    lastRoom = null;
    lastQueue = [];
    onRoomUpdate?.(null);
    onQueueUpdate?.([]);
    onEvents?.([]);
  }

  function clearUserListeners() {
    leaveLocalListeners();
    unsubMyRooms?.();
    unsubMyRooms = null;
    onMyRooms?.([]);
  }

  function subscribeMyRooms(user) {
    unsubMyRooms?.();
    unsubMyRooms = null;
    if (!user) {
      onMyRooms?.([]);
      return;
    }
    const q = query(
      collection(db, 'partyRooms'),
      where('memberIds', 'array-contains', user.uid),
      limit(12)
    );
    unsubMyRooms = onSnapshot(
      q,
      (snap) => {
        const rooms = snap.docs
          .map((d) => ({ code: d.id, ...d.data() }))
          .sort((a, b) => tsToMillis(b.updatedAt) - tsToMillis(a.updatedAt));
        onMyRooms?.(rooms);
      },
      (err) => {
        console.warn('Could not list party rooms:', err.message);
      }
    );
  }

  // Wait for a resolved Firestore Timestamp createdAt so queries scope strictly to this room epoch
  // and cannot see orphaned docs from any prior deleted room at the same code.
  function attachEpochSubListeners(code, createdAtTs) {
    if (!createdAtTs || typeof createdAtTs.toMillis !== 'function') return;
    const epochMs = createdAtTs.toMillis();
    if (attachedEpochMs === epochMs && unsubQueue && unsubEvents) return;
    detachSubListeners();
    attachedEpochMs = epochMs;

    const qQuery = query(
      collection(db, 'partyRooms', code, 'queue'),
      where('createdAt', '>=', createdAtTs),
      orderBy('createdAt', 'asc'),
      limit(40)
    );
    unsubQueue = onSnapshot(
      qQuery,
      (snap) => {
        lastQueue = snap.docs.map((d) => ({
          queueDocId: d.id,
          addedBy: d.data().addedBy,
          ...(d.data().track || {}),
        }));
        onQueueUpdate?.(lastQueue);
      },
      (err) => {
        if (err?.code === 'permission-denied') return;
        handleFirestoreError(err, OperationType.LIST, `partyRooms/${code}/queue`);
      }
    );

    const evQuery = query(
      collection(db, 'partyRooms', code, 'events'),
      where('createdAt', '>=', createdAtTs),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    unsubEvents = onSnapshot(
      evQuery,
      (snap) => {
        const items = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .reverse();
        onEvents?.(items);
      },
      (err) => {
        if (err?.code === 'permission-denied') return;
        handleFirestoreError(err, OperationType.LIST, `partyRooms/${code}/events`);
      }
    );
  }

  function attachRoom(code) {
    unsubRoom?.();
    detachSubListeners();
    activeCode = code;

    const roomRef = doc(db, 'partyRooms', code);
    unsubRoom = onSnapshot(
      roomRef,
      (snap) => {
        if (!snap.exists()) {
          leaveLocalListeners();
          return;
        }
        lastRoom = { code: snap.id, ...snap.data() };
        onRoomUpdate?.(lastRoom);
        attachEpochSubListeners(code, lastRoom.createdAt);
      },
      (err) => {
        if (err?.code === 'permission-denied') {
          leaveLocalListeners();
          return;
        }
        handleFirestoreError(err, OperationType.GET, `partyRooms/${code}`);
      }
    );
  }

  return {
    getActiveCode: () => activeCode,
    getActiveRoom: () => lastRoom,
    getQueue: () => lastQueue,
    subscribeMyRooms,
    clearUserListeners,
    leaveLocalListeners,

    async createRoom({ name, currentTrack, isPlaying, positionSec, allowGuestControl = true }) {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in required to host a party.');

      const code = generatePartyCode();
      const hostLabel = shortName(user);
      const serialized = serializeTrackForParty(currentTrack);
      const roomDoc = {
        code,
        name: String(name || `${hostLabel}'s Listening Party`).trim().slice(0, 60) || 'Opal Party',
        hostId: user.uid,
        hostName: hostLabel,
        allowGuestControl: Boolean(allowGuestControl),
        isLocked: false,
        memberIds: [user.uid],
        memberProfiles: {
          [user.uid]: { name: hostLabel, color: colorForUid(user.uid) },
        },
        currentTrack: serialized,
        isPlaying: Boolean(serialized && isPlaying),
        positionSec: clampPos(positionSec),
        stateUpdatedAt: serverTimestamp(),
        updatedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const ref = doc(db, 'partyRooms', code);
      try {
        await setDoc(ref, roomDoc);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `partyRooms/${code}`);
      }
      attachRoom(code);
      return roomDoc;
    },

    async joinRoom(rawCode) {
      const user = auth.currentUser;
      if (!user) throw new Error('Sign in required to join a party.');
      const code = normalizePartyCode(rawCode);
      if (code.length !== 6) {
        throw new Error('Enter a valid 6-character party code.');
      }

      const ref = doc(db, 'partyRooms', code);
      let snap;
      try {
        snap = await getDoc(ref);
      } catch (err) {
        if (err?.code === 'permission-denied') {
          throw new Error('Party not found or currently locked by the host.');
        }
        handleFirestoreError(err, OperationType.GET, `partyRooms/${code}`);
      }
      if (!snap.exists()) {
        throw new Error(`No active listening party found for code ${code}.`);
      }

      const data = snap.data();
      const memberIds = Array.isArray(data.memberIds) ? [...data.memberIds] : [];
      if (!memberIds.includes(user.uid)) {
        if (data.isLocked && data.hostId !== user.uid) {
          throw new Error('This listening party is currently locked by the host.');
        }
        if (memberIds.length >= 25) {
          throw new Error('This party room is full (25 listeners max).');
        }
        memberIds.push(user.uid);
        try {
          await updateDoc(ref, {
            memberIds,
            [`memberProfiles.${user.uid}`]: {
              name: shortName(user),
              color: colorForUid(user.uid),
            },
            updatedAt: serverTimestamp(),
            updatedBy: user.uid,
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `partyRooms/${code}`);
        }
      }

      attachRoom(code);
      return { code, ...data, memberIds };
    },

    async leaveRoom() {
      const user = auth.currentUser;
      const code = activeCode;
      const room = lastRoom;
      leaveLocalListeners();
      if (!user || !code || !room) return;

      const nextIds = (room.memberIds || []).filter((id) => id !== user.uid);
      const ref = doc(db, 'partyRooms', code);
      try {
        if (room.hostId === user.uid && nextIds.length === 0) {
          await deleteSubcollectionDocs(code, 'queue', room.createdAt);
          await deleteSubcollectionDocs(code, 'events', room.createdAt);
          await deleteDoc(ref);
        } else {
          await updateDoc(ref, {
            memberIds: nextIds,
            [`memberProfiles.${user.uid}`]: deleteField(),
            updatedAt: serverTimestamp(),
            updatedBy: user.uid,
          });
        }
      } catch (err) {
        console.warn('Could not update room on leave:', err.message);
      }
    },

    async syncPlayback({ currentTrack, isPlaying, positionSec }) {
      const user = auth.currentUser;
      if (!user || !activeCode || !lastRoom) return;
      const canControl = lastRoom.hostId === user.uid || lastRoom.allowGuestControl;
      if (!canControl) return;

      const serialized = serializeTrackForParty(currentTrack);
      const nextPlaying = Boolean(serialized && isPlaying);
      const nextPos = clampPos(positionSec);

      // Avoid no-op writes that would fail the playback stateUpdatedAt rule
      const prevTrackKey = lastRoom.currentTrack?.trackKey || null;
      const nextTrackKey = serialized?.trackKey || null;
      if (
        prevTrackKey === nextTrackKey &&
        Boolean(lastRoom.isPlaying) === nextPlaying &&
        Math.abs((Number(lastRoom.positionSec) || 0) - nextPos) < 1
      ) {
        return;
      }

      const ref = doc(db, 'partyRooms', activeCode);
      try {
        await updateDoc(ref, {
          currentTrack: serialized,
          isPlaying: nextPlaying,
          positionSec: nextPos,
          stateUpdatedAt: serverTimestamp(),
          updatedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `partyRooms/${activeCode}`);
      }
    },

    async addToPartyQueue(track) {
      const user = auth.currentUser;
      if (!user || !activeCode || !lastRoom) return;
      const serialized = serializeTrackForParty(track);
      if (!serialized) throw new Error('Local files stay on your device; share Studio or YouTube tracks in a party.');
      if (lastQueue.length >= 40) {
        throw new Error('Party queue is full (40 tracks max). Remove a track to add more.');
      }
      try {
        await addDoc(collection(db, 'partyRooms', activeCode, 'queue'), {
          track: serialized,
          addedBy: user.uid,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `partyRooms/${activeCode}/queue`);
      }
    },

    async removeFromPartyQueue(queueDocId) {
      const user = auth.currentUser;
      if (!user || !activeCode || !queueDocId) return;
      try {
        await deleteDoc(doc(db, 'partyRooms', activeCode, 'queue', queueDocId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `partyRooms/${activeCode}/queue/${queueDocId}`);
      }
    },

    async toggleGuestControl(nextValue) {
      const user = auth.currentUser;
      if (!user || !activeCode || !lastRoom || lastRoom.hostId !== user.uid) return;
      const ref = doc(db, 'partyRooms', activeCode);
      try {
        await updateDoc(ref, {
          allowGuestControl: Boolean(nextValue),
          updatedAt: serverTimestamp(),
          updatedBy: user.uid,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `partyRooms/${activeCode}`);
      }
    },

    async toggleRoomLock(nextValue) {
      const user = auth.currentUser;
      if (!user || !activeCode || !lastRoom || lastRoom.hostId !== user.uid) return;
      const ref = doc(db, 'partyRooms', activeCode);
      try {
        await updateDoc(ref, {
          isLocked: Boolean(nextValue),
          updatedAt: serverTimestamp(),
          updatedBy: user.uid,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `partyRooms/${activeCode}`);
      }
    },

    async sendEvent(kind, value) {
      const user = auth.currentUser;
      if (!user || !activeCode) return;
      const cleanVal = String(value || '').trim().slice(0, kind === 'reaction' ? 12 : 160);
      if (!cleanVal) return;
      const senderName = lastRoom?.memberProfiles?.[user.uid]?.name || shortName(user);
      try {
        await addDoc(collection(db, 'partyRooms', activeCode, 'events'), {
          senderId: user.uid,
          senderName,
          kind: kind === 'reaction' ? 'reaction' : 'chat',
          value: cleanVal,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `partyRooms/${activeCode}/events`);
      }
    },
  };
}
