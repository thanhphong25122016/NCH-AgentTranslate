import type {
  LanguageCode,
  LiveRoomInfo,
  TranscriptSegment,
  WsServerMessage,
} from '@nch/shared';

export interface BroadcastSocket {
  send(data: string): void;
  readyState: number;
}

interface InternalRoom {
  roomCode: string;
  sessionId: string;
  title: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  active: boolean;
  viewers: Set<BroadcastSocket>;
  recentSegments: TranscriptSegment[];
}

export class LiveRoomManager {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly publicUrl: string;

  constructor(publicUrl: string) {
    this.publicUrl = publicUrl;
  }

  private generateCode(): string {
    const digits = Math.floor(1000 + Math.random() * 9000);
    return `NCH-${digits}`;
  }

  createRoom(params: {
    sessionId: string;
    title: string;
    sourceLang: LanguageCode;
    targetLang: LanguageCode;
  }): LiveRoomInfo {
    let roomCode = this.generateCode();
    while (this.rooms.has(roomCode)) {
      roomCode = this.generateCode();
    }

    const room: InternalRoom = {
      roomCode,
      sessionId: params.sessionId,
      title: params.title,
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      active: true,
      viewers: new Set(),
      recentSegments: [],
    };
    this.rooms.set(roomCode, room);
    return this.toInfo(room);
  }

  getRoomInfo(roomCode: string): LiveRoomInfo | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    return room ? this.toInfo(room) : null;
  }

  listActiveRooms(): LiveRoomInfo[] {
    return Array.from(this.rooms.values())
      .filter((r) => r.active)
      .map((r) => this.toInfo(r));
  }

  updateDirection(roomCode: string, sourceLang: LanguageCode, targetLang: LanguageCode): void {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    room.sourceLang = sourceLang;
    room.targetLang = targetLang;
    this.broadcast(roomCode, {
      type: 'room.state',
      room: this.toInfo(room),
      recentSegments: room.recentSegments,
    });
  }

  joinViewer(roomCode: string, socket: BroadcastSocket): LiveRoomInfo | null {
    const key = roomCode.toUpperCase();
    const room = this.rooms.get(key);
    if (!room) return null;

    room.viewers.add(socket);
    const info = this.toInfo(room);
    this.safeSend(socket, {
      type: 'room.state',
      room: info,
      recentSegments: room.recentSegments,
    });
    this.broadcast(key, {
      type: 'room.viewers',
      roomCode: key,
      viewerCount: room.viewers.size,
    });
    return info;
  }

  leaveViewer(socket: BroadcastSocket): void {
    for (const [key, room] of this.rooms.entries()) {
      if (room.viewers.delete(socket)) {
        this.broadcast(key, {
          type: 'room.viewers',
          roomCode: key,
          viewerCount: room.viewers.size,
        });
      }
    }
  }

  publishPartial(
    roomCode: string,
    payload: Extract<WsServerMessage, { type: 'transcript.partial' }>
  ): void {
    this.broadcast(roomCode, payload);
  }

  publishSegment(roomCode: string, segment: TranscriptSegment): void {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    room.recentSegments.push(segment);
    if (room.recentSegments.length > 80) {
      room.recentSegments.shift();
    }
    this.broadcast(roomCode, { type: 'transcript.segment', segment });
  }

  closeRoom(roomCode: string): void {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    room.active = false;
    this.broadcast(roomCode, {
      type: 'status',
      level: 'info',
      message: 'Phiên dịch hội trường đã kết thúc.',
    });
    this.broadcast(roomCode, {
      type: 'room.state',
      room: this.toInfo(room),
      recentSegments: room.recentSegments,
    });
  }

  private broadcast(roomCode: string, msg: WsServerMessage): void {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    const raw = JSON.stringify(msg);
    for (const viewer of room.viewers) {
      if (viewer.readyState === 1) {
        try {
          viewer.send(raw);
        } catch {
          room.viewers.delete(viewer);
        }
      } else {
        room.viewers.delete(viewer);
      }
    }
  }

  private safeSend(socket: BroadcastSocket, msg: WsServerMessage): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(msg));
    }
  }

  private toInfo(room: InternalRoom): LiveRoomInfo {
    return {
      roomCode: room.roomCode,
      sessionId: room.sessionId,
      title: room.title,
      sourceLang: room.sourceLang,
      targetLang: room.targetLang,
      viewerCount: room.viewers.size,
      active: room.active,
      shareUrl: `${this.publicUrl}/?room=${encodeURIComponent(room.roomCode)}`,
    };
  }
}
