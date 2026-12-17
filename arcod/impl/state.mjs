export async function state(input, io) {
  const rec = await ppLoadRoom(io, input.id);
  if (!rec) return { error: 'NotFound' };
  const room = rec.b;
  const member = await ppMemberByToken(io, room.id, input.token);
  if (!member) return { error: 'Forbidden' };
  const members = await ppMembers(io, room.id);
  const votes = await ppVotes(io, room.id, room.round);
  return { result: ppState(room, member, members, votes) };
}
