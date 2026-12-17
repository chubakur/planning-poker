module planning_poker @0.1.0 {
  meta {
    owner: "@genry"
    status: draft
    since: "2026-12-17"
  }
}

use capability arcod.std.kv @1
use capability arcod.std.ids @1
use capability arcod.std.stream @1

// A planning poker room is a short-lived shared workspace. There is no
// account system: the creator gets a host token, every guest gets a personal
// token after choosing a name, and the link carries only the room id.
//
// Votes are hidden in the HTTP state until the host reveals them. Websocket
// events carry only a "changed" signal and never the card values, so a guest
// cannot read someone else's card by subscribing to the room topic.

type CreatedRoom = {
  id: string,
  deck: string,
  deckName: string,
  cards: list<string>,
  hostToken: string,
  memberId: string,
  name: string,
  phase: string,
  round: int,
  topic: string
}

type RoomInfo = {
  id: string,
  deck: string,
  deckName: string,
  cards: list<string>,
  phase: string,
  round: int,
  topic: string,
  participants: int
}

type JoinedRoom = {
  id: string,
  memberId: string,
  name: string,
  token: string
}

type Participant = {
  id: string,
  name: string,
  isHost: bool,
  isMe: bool,
  voted: bool,
  card: string?
}

type RoomState = {
  id: string,
  deck: string,
  deckName: string,
  cards: list<string>,
  phase: string,
  round: int,
  topic: string,
  participants: list<Participant>,
  myId: string,
  isHost: bool,
  myCard: string?
}

type Ack = {
  ok: boolean,
  round: int,
  phase: string
}

error NotFound status 404
error Invalid status 400
error Forbidden status 403

service Poker : http {
  uses store: kv(ttl: 86400s)
  uses uuid: ids
  uses stream: stream

  effects {
    allow store.get, store.set, store.scan, uuid.new, stream.publish
  }

  contract {
    // The creator becomes the host and the first participant. The deck is one
    // of the built-in ids validated by the body; the service returns its
    // cards so the page never has to guess them.
    public op createRoom(name: string, deck: string = "fibonacci", topic: string = "") -> CreatedRoom {
      route: "POST /v1/rooms"
      effects: store.get, store.set, uuid.new
      errors: Invalid
      post: result != null
      on error Invalid: name != null
    }

    // Public metadata for the join screen: deck, task and the current phase.
    // No tokens, participants or votes are exposed here.
    public op roomInfo(id: string) -> RoomInfo {
      route: "GET /v1/rooms/:id"
      effects: store.get, store.scan
      errors: NotFound
      post: result != null
      on error NotFound: id != null
    }

    // A guest picks a name and receives a personal token. The name is the only
    // identity this service knows.
    public op joinRoom(id: string, name: string) -> JoinedRoom {
      route: "POST /v1/rooms/:id/join"
      effects: store.get, store.set, store.scan, uuid.new
      errors: NotFound, Invalid
      post: result != null
      on error NotFound: id != null
      on error Invalid: name != null
    }

    // Full live state for one participant. Before reveal a participant sees
    // only their own card; after reveal everyone sees every card.
    public op state(id: string, token: string) -> RoomState {
      route: "GET /v1/rooms/:id/state"
      effects: store.get, store.scan
      errors: NotFound, Forbidden
      post: result != null
      on error NotFound: id != null
      on error Forbidden: token != null
    }

    public op vote(id: string, token: string, card: string) -> Ack {
      route: "POST /v1/rooms/:id/vote"
      effects: store.get, store.set, stream.publish
      errors: NotFound, Forbidden, Invalid
      post: result != null
      on error NotFound: id != null
      on error Forbidden: token != null
      on error Invalid: card != null
    }

    // Only the host starts a new round: the round number grows, all previous
    // votes are cleared and the task text is replaced (or kept when empty).
    public op startRound(id: string, token: string, topic: string) -> Ack {
      route: "POST /v1/rooms/:id/start"
      effects: store.get, store.set, stream.publish
      errors: NotFound, Forbidden
      post: result != null
      on error NotFound: id != null
      on error Forbidden: token != null
    }

    // Revealing is irreversible for the current round; the host starts the
    // next round to hide the cards again.
    public op reveal(id: string, token: string) -> Ack {
      route: "POST /v1/rooms/:id/reveal"
      effects: store.get, store.set, stream.publish
      errors: NotFound, Forbidden
      post: result != null
      on error NotFound: id != null
      on error Forbidden: token != null
    }
  }

  examples {
    example estimate_one_task {
      when {
        let room = createRoom("Аня", "fibonacci", "Оценка входа")
        let guest = joinRoom(room.id, "Борис")
        let voted = vote(room.id, guest.token, "5")
        let shown = reveal(room.id, room.hostToken)
        let live = state(room.id, guest.token)
      }
      then {
        guest.name == "Борис"
        voted.ok == true
        shown.ok == true
        live.phase == "revealed"
        live.round == 1
      }
    }

    example room_info_and_new_round {
      when {
        let room = createRoom("Аня", "tshirt", "Первая задача")
        let info = roomInfo(room.id)
        let next = startRound(room.id, room.hostToken, "Вторая задача")
        let live = state(room.id, room.hostToken)
      }
      then {
        info.deck == "tshirt"
        info.participants == 1
        next.round == 2
        live.phase == "voting"
        live.topic == "Вторая задача"
      }
    }
  }
}

ui PokerWeb {
  kind: spa
  route: "/"
  title: "Planning Poker"
  assets: "web"
  uses Poker.createRoom, Poker.joinRoom, Poker.roomInfo, Poker.state, Poker.vote, Poker.reveal, Poker.startRound
}

environment dev {
  bind store -> redis(host: "kv", port: 6379)
  bind uuid -> local
  bind stream -> websocket()
  deploy docker
}
