export interface MixVisualState {
  isMixing: boolean;
  progress: number; // 0 = เพลง A เต็มตัว, 1 = เพลง B เต็มตัว
  activeTrackId: string | null;
}

let handedOffTrackId: string | null = null;

export function beginDeckHandoff(
  outgoingTrackId: string,
  incomingAudio: HTMLAudioElement,
  incomingStartSec: number,
  commitActiveTrackToB: () => void,
): boolean {
  if (handedOffTrackId === outgoingTrackId) return false;
  handedOffTrackId = outgoingTrackId;

  if (incomingAudio.paused) {
    incomingAudio.currentTime = Math.max(0, incomingStartSec);
    void incomingAudio.play();
  }

  // สลับ state เพลงปัจจุบัน พื้นหลัง เนื้อเพลง และแถบ Progress มาที่เพลง B ทันที
  commitActiveTrackToB();
  return true;
}

export function shouldIgnoreOutgoingEnded(endedTrackId: string): boolean {
  if (handedOffTrackId === endedTrackId) {
    handedOffTrackId = null;
    return true; // กัน event ended ของเพลง A สั่งเริ่มเพลง B ใหม่อีกรอบ
  }
  return false;
}
