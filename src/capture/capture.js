// Captures the screen and sends it straight to the other device over an encrypted WebRTC connection.
let pc, sender, track, n = 0, waiting = [];
const MODES = {
  // Sharp keeps every pixel, for reading text. Smooth keeps the frame rate up, for games.
  sharp: { hint: 'detail', keep: 'maintain-resolution', fps: 30, bitrate: 20e6, height: Infinity },
  smooth: { hint: 'motion', keep: 'maintain-framerate', fps: 60, bitrate: 16e6, height: 1080 },
};

async function tune(mode) {
  const m = MODES[mode] || MODES.sharp;
  if (!sender) return;
  track.contentHint = m.hint;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  params.degradationPreference = m.keep;
  Object.assign(params.encodings[0], { maxBitrate: m.bitrate, maxFramerate: m.fps, scaleResolutionDownBy: Math.max(1, (track.getSettings().height || 1080) / m.height) });
  await sender.setParameters(params);
}

async function start(generation, mode) {
  n = generation;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 60 }, audio: false });
    [track] = stream.getVideoTracks();
    pc = new RTCPeerConnection();
    pc.onicecandidate = (e) => { if (e.candidate) main.send({ t: 'ice', candidate: e.candidate.toJSON(), n }); };
    sender = pc.addTrack(track, stream);
    await pc.setLocalDescription(await pc.createOffer());
    main.send({ t: 'offer', sdp: pc.localDescription.sdp, n });
    pc.mode = mode;
  } catch (err) {
    main.send({ t: 'error', message: String(err), n });
  }
}

main.on(async (m) => {
  try {
    if (m.t === 'mode' && pc) { pc.mode = m.mode; await tune(m.mode); }
    else if (m.t === 'answer' && pc) {
      await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      for (const c of waiting.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      await tune(pc.mode);
    } else if (m.t === 'ice' && pc && m.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.candidate);
      else waiting.push(m.candidate);
    }
  } catch { /* a candidate or setting that does not work is skipped */ }
});
