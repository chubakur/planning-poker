export async function startRound(input, io) {
  const rec = await ppLoadRoom(io, input.id);
  if (!rec) return { error: 'NotFound' };
  const room = rec.b;
  const member = await ppMemberByToken(io, room.id, input.token);
  if (!member) return { error: 'Forbidden' };
  if (!member.isHost) return { error: 'Forbidden' };

  const topic = ppTopic(input.topic);
  room.round = (Number(room.round) || 0) + 1;
  room.phase = 'voting';
  if (topic) room.topic = topic;
  room.updatedAt = new Date().toISOString();
  await ppSaveRoom(io, room);
  await ppPublish(io, room);
  return { result: ppAck(room) };
}
