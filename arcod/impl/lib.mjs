// Shared helpers for the planning poker bodies. The build prepends this file
// once, so all names use the pp prefix to stay clear of generated handlers.
//
// Storage layout (each key is written by exactly one actor type, so a vote
// never needs a read-modify-write of the whole room):
//   poker:room:<roomId>                     room metadata and round phase
//   poker:member:<roomId>:<memberId>        one participant
//   poker:token:<token>                     token -> { roomId, memberId }
//   poker:vote:<roomId>:<round>:<memberId>  one card for the current round

const PP_ROOM_PREFIX = 'poker:room:';
const PP_MEMBER_PREFIX = 'poker:member:';
const PP_TOKEN_PREFIX = 'poker:token:';
const PP_VOTE_PREFIX = 'poker:vote:';

const PP_DECKS = [
  { id: 'fibonacci', name: 'Фибоначчи', cards: ['0', '1', '2', '3', '5', '8', '13', '21', '34', '55', '?', '☕'] },
  { id: 'modified', name: 'Mod. Fibonacci', cards: ['0', '½', '1', '2', '3', '5', '8', '13', '20', '40', '100', '?'] },
  { id: 'sequential', name: 'Последовательные', cards: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] },
  { id: 'tshirt', name: 'T-shirt', cards: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '?'] },
  { id: 'powers', name: 'Степени 2', cards: ['1', '2', '4', '8', '16', '32', '64'] },
];

function ppDeck(id) {
  const wanted = String(id || '').trim() || 'fibonacci';
  return PP_DECKS.find((deck) => deck.id === wanted) || null;
}

function ppName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 40) return '';
  return name;
}

function ppTopic(value) {
  return String(value || '').trim().slice(0, 240);
}

function ppRoomId(value) {
  const roomId = String(value || '').trim();
  if (!/^[0-9a-fA-F-]{36}$/.test(roomId)) return '';
  return roomId;
}

async function ppLoadRoom(io, id) {
  const roomId = ppRoomId(id);
  if (!roomId) return null;
  const rec = await io.load(PP_ROOM_PREFIX + roomId);
  if (!rec || !rec.b) return null;
  return rec;
}

async function ppSaveRoom(io, room) {
  await io.save(PP_ROOM_PREFIX + room.id, { b: room, h: null });
}

async function ppMemberByToken(io, roomId, token) {
  const raw = String(token || '').trim();
  if (!raw) return null;
  const link = await io.load(PP_TOKEN_PREFIX + raw);
  if (!link || !link.b || link.b.roomId !== roomId) return null;
  const rec = await io.load(PP_MEMBER_PREFIX + roomId + ':' + link.b.memberId);
  if (!rec || !rec.b) return null;
  return rec.b;
}

async function ppMembers(io, roomId) {
  const prefix = PP_MEMBER_PREFIX + roomId + ':';
  const all = await io.scan();
  const members = [];
  for (const item of all || []) {
    if (!item || !item.id || !String(item.id).startsWith(prefix) || !item.b) continue;
    members.push(item.b);
  }
  return members;
}

async function ppVotes(io, roomId, round) {
  const prefix = PP_VOTE_PREFIX + roomId + ':' + String(round) + ':';
  const all = await io.scan();
  const votes = {};
  for (const item of all || []) {
    if (!item || !item.id || !String(item.id).startsWith(prefix) || !item.b) continue;
    const memberId = String(item.id).slice(prefix.length);
    if (item.b.card != null) votes[memberId] = String(item.b.card);
  }
  return votes;
}

function ppPublish(io, room) {
  return io.publish('room:' + room.id, { type: 'changed', round: room.round, phase: room.phase });
}

function ppAck(room) {
  return { ok: true, round: room.round, phase: room.phase };
}

function ppState(room, member, members, votes) {
  members.sort((left, right) => {
    if (left.isHost !== right.isHost) return left.isHost ? -1 : 1;
    return String(left.joinedAt || '').localeCompare(String(right.joinedAt || '')) || String(left.id).localeCompare(String(right.id));
  });
  const participants = members.map((item) => {
    const voted = Object.prototype.hasOwnProperty.call(votes, item.id);
    const isMe = item.id === member.id;
    let card = null;
    if (room.phase === 'revealed' || isMe) {
      if (voted) card = votes[item.id];
    }
    return {
      id: item.id,
      name: item.name,
      isHost: !!item.isHost,
      isMe,
      voted,
      card,
    };
  });
  const ownVote = Object.prototype.hasOwnProperty.call(votes, member.id) ? votes[member.id] : null;
  return {
    id: room.id,
    deck: room.deck,
    deckName: room.deckName,
    cards: room.cards,
    phase: room.phase,
    round: room.round,
    topic: room.topic || '',
    participants,
    myId: member.id,
    isHost: !!member.isHost,
    myCard: ownVote,
  };
}
