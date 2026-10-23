/** Browser media boundary fixture; never represents real microphone capture. */
export function captureStream(): MediaStream {
  return Object.assign(new EventTarget(), {
    id: 'capture-fixture',
    active: true,
    onaddtrack: null,
    onremovetrack: null,
    addTrack: (_track: MediaStreamTrack) => undefined,
    removeTrack: (_track: MediaStreamTrack) => undefined,
    getTracks: (): MediaStreamTrack[] => [],
    getAudioTracks: (): MediaStreamTrack[] => [],
    getVideoTracks: (): MediaStreamTrack[] => [],
    getTrackById: (_id: string): MediaStreamTrack | null => null,
    clone: captureStream,
  });
}
