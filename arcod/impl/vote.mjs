export async function vote(input, io) {
  const rec = await ppLoadRoom(io, input.id);
  if (!rec) return { error: 'NotFound' };
  const room = rec.b;
  const member = await ppMemberByToken(io, room.id, input.token);
  if (!member) return { error: 'Forbidden' };
  if (room.phase !== 'voting') return { error: 'Invalid' };

  const card = String(input.card == null ? '' : input.card);
  if (!Array.isArray(room.cards) || !room.cards.includes(card)) return { error: 'Invalid' };

  // One key per member and round: a simultaneous vote writes a different key
  // instead of racing on a shared room record.
  await io.save(PP_VOTE_PREFIX + room.id + ':' + room.round + ':' + member.id, { b: { card }, h: null });
  await ppPublish(io, room);
  return { result: ppAck(room) };
}
