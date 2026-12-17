#!/usr/bin/env bash
# End-to-end smoke: build, start the stack, run a full planning-poker round,
# verify vote masking, websocket delivery and the next round, then stop.
set -euo pipefail
cd "$(dirname "$0")"

ARCOD="${ARCOD:-arcod}"
PORT="${PORT:-8097}"
BASE="http://localhost:${PORT}"
LOG="${LOG:-/tmp/arcod-planning-poker.log}"

cleanup() {
  "$ARCOD" run --down --impl >/dev/null 2>&1 || true
}
trap 'echo "ERR line $LINENO: $BASH_COMMAND" >&2' ERR
trap cleanup EXIT

say() { printf '%s\n' "$*"; }

say "check"
"$ARCOD" check >/dev/null
"$ARCOD" test --impl >/dev/null

say "build"
"$ARCOD" build --impl >/dev/null

say "start :${PORT}"
"$ARCOD" run --impl --port "$PORT" >"$LOG" 2>&1 &
for _ in $(seq 1 90); do
  if curl -fsS "$BASE/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl -fsS "$BASE/healthz" >/dev/null 2>&1; then
  tail -60 "$LOG" >&2 || true
  say "service did not become healthy" >&2
  exit 1
fi
curl -fsS "$BASE/healthz" | jq -e '.service == "Poker"' >/dev/null
say "health ok"
curl -fsS "$BASE/" | grep -q 'Planning Poker'
[ "$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/styles.css")" = "200" ]
say "custom frontend served by the arcod web container"

ROOM_JSON=$(curl -fsS -X POST "$BASE/v1/rooms" -H 'content-type: application/json' \
  -d '{"name":"Аня","deck":"fibonacci","topic":"Оценка входа"}')
ROOM=$(echo "$ROOM_JSON" | jq -r .id)
HOST_TOKEN=$(echo "$ROOM_JSON" | jq -r .hostToken)
[ -n "$ROOM" ]
[ "$(echo "$ROOM_JSON" | jq -r '.cards | length')" = "12" ]
say "room $ROOM created with fibonacci (12 cards)"

G1_JSON=$(curl -fsS -X POST "$BASE/v1/rooms/$ROOM/join" -H 'content-type: application/json' -d '{"name":"Борис"}')
G1_TOKEN=$(echo "$G1_JSON" | jq -r .token)
G1_MEMBER=$(echo "$G1_JSON" | jq -r .memberId)
G2_JSON=$(curl -fsS -X POST "$BASE/v1/rooms/$ROOM/join" -H 'content-type: application/json' -d '{"name":"Вера"}')
[ "$(curl -fsS "$BASE/v1/rooms/$ROOM" | jq -r .participants)" = "3" ]
say "two guests joined, roomInfo reports 3 participants"

[ "$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/v1/rooms/00000000-0000-4000-8000-000000000999")" = "404" ]
[ "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/rooms" -H 'content-type: application/json' -d '{"name":"","deck":"fibonacci"}')" = "400" ]
[ "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/rooms" -H 'content-type: application/json' -d '{"name":"Аня","deck":"nope"}')" = "400" ]
say "declared errors: unknown room 404, empty name and unknown deck 400"

v=$(curl -fsS -X POST "$BASE/v1/rooms/$ROOM/vote" -H 'content-type: application/json' -d "$(jq -nc --arg token "$HOST_TOKEN" --arg card "5" '{token:$token,card:$card}')")
echo "$v" | jq -e '.ok == true and .phase == "voting"' >/dev/null
curl -fsS -X POST "$BASE/v1/rooms/$ROOM/vote" -H 'content-type: application/json' -d "$(jq -nc --arg token "$G1_TOKEN" --arg card "8" '{token:$token,card:$card}')" >/dev/null
[ "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/rooms/$ROOM/vote" -H 'content-type: application/json' -d "$(jq -nc --arg token "$G1_TOKEN" --arg card "99" '{token:$token,card:$card}')")" = "400" ]
say "votes accepted, invalid card rejected with 400"

# Before reveal, a guest sees their own card and only whether others voted.
curl -fsS "$BASE/v1/rooms/$ROOM/state?token=$G1_TOKEN" | jq -e --arg mid "$G1_MEMBER" '
  .phase == "voting" and
  (.participants[] | select(.id == $mid) | .card == "8") and
  (.participants[] | select(.isHost) | .voted == true and .card == null)
' >/dev/null
say "vote masking before reveal: own card visible, host card hidden"

[ "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE/v1/rooms/$ROOM/reveal" -H 'content-type: application/json' -d "$(jq -nc --arg token "$G1_TOKEN" '{token:$token}')")" = "403" ]
say "non-host reveal rejected with 403"

# A websocket subscriber watches the reveal event and checks the frame shape.
ROOM="$ROOM" BASE="$BASE" HOST_TOKEN="$HOST_TOKEN" node - <<'NODE'
const { ROOM, BASE, HOST_TOKEN } = process.env;
const timer = setTimeout(() => { console.log('websocket timeout'); process.exit(1); }, 10000);
const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?topic=room:' + ROOM);
ws.onopen = async () => {
  const res = await fetch(BASE + '/v1/rooms/' + ROOM + '/reveal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: HOST_TOKEN }),
  });
  if (!res.ok) { console.log('reveal failed', res.status, await res.text()); process.exit(1); }
};
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.type === 'changed' && msg.phase === 'revealed' && msg.round === 1) {
    clearTimeout(timer);
    console.log('websocket broadcast received:', JSON.stringify(msg));
    ws.close();
    process.exit(0);
  }
};
ws.onerror = () => { console.log('websocket error'); process.exit(1); };
NODE
say "websocket delivered the reveal"

curl -fsS "$BASE/v1/rooms/$ROOM/state?token=$G1_TOKEN" | jq -e --arg mid "$G1_MEMBER" '
  .phase == "revealed" and
  (.participants[] | select(.id == $mid) | .card == "8") and
  (.participants[] | select(.isHost) | .card == "5")
' >/dev/null
say "after reveal everyone sees both cards"

curl -fsS -X POST "$BASE/v1/rooms/$ROOM/start" -H 'content-type: application/json' \
  -d "$(jq -nc --arg token "$HOST_TOKEN" --arg topic "Новая задача" '{token:$token,topic:$topic}')" | jq -e '.round == 2 and .phase == "voting"' >/dev/null
curl -fsS "$BASE/v1/rooms/$ROOM/state?token=$G1_TOKEN" | jq -e '
  .phase == "voting" and .round == 2 and .topic == "Новая задача" and
  .myCard == null and ([.participants[] | select(.voted)] | length) == 0
' >/dev/null
[ "$(curl -fsS "$BASE/v1/rooms/$ROOM" | jq -r '.phase + ":" + (.round | tostring)')" = "voting:2" ]
say "next round clears votes and updates the topic"

say "planning poker smoke: PASS"
