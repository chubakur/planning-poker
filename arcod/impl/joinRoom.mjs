export async function joinRoom(input, io) {
  const rec = await ppLoadRoom(io, input.id);
  if (!rec) return { error: 'NotFound' };
  const name = ppName(input.name);
  if (!name) return { error: 'Invalid' };

  const room = rec.b;
  const members = await ppMembers(io, room.id);
  if (members.length >= 200) return { error: 'Invalid' };
  const memberId = await io.new();
  const token = await io.new();
  const member = { id: memberId, roomId: room.id, name, token, isHost: false, joinedAt: new Date().toISOString() };
  await io.save(PP_MEMBER_PREFIX + room.id + ':' + memberId, { b: member, h: null });
  await io.save(PP_TOKEN_PREFIX + token, { b: { roomId: room.id, memberId }, h: null });
  await ppPublish(io, room);
  return { result: { id: room.id, memberId, name, token } };
}
