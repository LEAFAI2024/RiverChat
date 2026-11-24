export const SOCIAL_ROOM_CREATE_EVENT = 'leaf:open-social-room-create';

export function openSocialRoomCreateDialog(): void {
  window.dispatchEvent(new Event(SOCIAL_ROOM_CREATE_EVENT));
}
