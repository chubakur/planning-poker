export async function roomInfo(input, io) {
  const rec = await ppLoadRoom(io, input.id);
  if (!rec) return { error: 'NotFound' };
  const room = rec.b;
  const members = await ppMembers(io, room.id);
  return {
    result: {
      id: room.id,
      deck: room.deck,
      deckName: room.deckName,
      cards: room.cards,
      phase: room.phase,
      round: room.round,
      topic: room.topic || '',
      participants: members.length,
    },
  };
}
