export async function createRoom(input, io) {
  const name = ppName(input.name);
  if (!name) return { error: 'Invalid' };
  const deck = ppDeck(input.deck);
  if (!deck) return { error: 'Invalid' };

  const id = await io.new();
  const memberId = await io.new();
  const token = await io.new();
  const now = new Date().toISOString();
  const room = {
    id,
    deck: deck.id,
    deckName: deck.name,
    cards: deck.cards,
    phase: 'voting',
    round: 1,
    topic: ppTopic(input.topic),
    hostMemberId: memberId,
    createdAt: now,
    updatedAt: now,
  };
  const member = { id: memberId, roomId: id, name, token, isHost: true, joinedAt: now };
  await ppSaveRoom(io, room);
  await io.save(PP_MEMBER_PREFIX + id + ':' + memberId, { b: member, h: null });
  await io.save(PP_TOKEN_PREFIX + token, { b: { roomId: id, memberId }, h: null });
  return {
    result: {
      id,
      deck: room.deck,
      deckName: room.deckName,
      cards: room.cards,
      hostToken: token,
      memberId,
      name,
      phase: room.phase,
      round: room.round,
      topic: room.topic,
    },
  };
}
