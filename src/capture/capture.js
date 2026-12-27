// Captures the screen and sound and sends them straight to the other device over an encrypted WebRTC connection.
let pc, sender, track, quality, n = 0, waiting = [], still = null;

// Exact pictures of still parts are for reading; games, and a chosen lower resolution, do without.
function sharpen() {
  const wanted = exactly(quality);
  if (wanted && !still && track) still = watchStill(track, (m) => main.send({ ...m, n }), quality.away);
  else if (!wanted && still) {
    still.stop();
    still = null;
    main.send({ t: 'still-reset', n });
  }
}

// Sharp text keeps every pixel; the others keep the frame rate up.
// Away from home nothing is held fixed: holding the resolution on a slow line stops the picture moving.
// With exact pictures of the still parts, the video only has to keep movement quick.
const keeps = (q) => (q.preset === 'smooth' || exactly(q) ? ['motion', 'maintain-framerate'] : q.preset === 'sharp' ? ['detail', q.away ? 'balanced' : 'maintain-resolution'] : ['motion', 'balanced']);
const exactly = (q) => q.sharpen && q.preset !== 'smooth' && !q.height;
// A home internet line sends far slower than home wifi.
const AWAY_MBPS = 12;
const limit = (q) => (q.away ? Math.min(q.mbps, AWAY_MBPS) : q.mbps);

async function tune() {
  if (!sender) return;
  const [hint, keep] = keeps(quality);
  track.contentHint = hint;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  params.degradationPreference = keep;
  const height = track.getSettings().height || 1080;
  Object.assign(params.encodings[0], { maxBitrate: limit(quality) * 1e6, maxFramerate: quality.fps, scaleResolutionDownBy: quality.height ? Math.max(1, height / quality.height) : 1 });
  await sender.setParameters(params);
}

// H.264 is made by the graphics card on most PCs, which is much quicker than the other formats.
function prefer(transceiver) {
  const first = 'video/H264';
  const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs || [];
  try { transceiver.setCodecPreferences([...codecs.filter((c) => c.mimeType === first), ...codecs.filter((c) => c.mimeType !== first)]); } catch { /* the default order works too */ }
}

// Offers the two notes each frame can carry: when to show it, and when it was captured.
function timing(transceiver) {
  try {
    const list = transceiver.getHeaderExtensionsToNegotiate();
    for (const e of list) if (/\/(playout-delay|abs-capture-time)$/.test(e.uri)) e.direction = 'sendrecv';
    transceiver.setHeaderExtensionsToNegotiate(list);
  } catch { /* the picture works without them */ }
}

// Without these the picture starts blurry while the speed is worked out, and sound is mono.
function boost(sdp) {
  const start = quality.away ? 1500 : Math.min(12000, Math.round(quality.mbps * 500));
  let kind = '';
  const lines = sdp.split('\r\n');
  const wanted = new Map();
  for (const line of lines) {
    if (line.startsWith('m=')) kind = line.slice(2).split(' ')[0];
    const codec = /^a=rtpmap:(\d+) ([^/]+)/.exec(line);
    if (!codec) continue;
    if (kind === 'video' && !/^(rtx|red|ulpfec|flexfec)/i.test(codec[2])) wanted.set(codec[1], `x-google-start-bitrate=${start}`);
    if (kind === 'audio' && codec[2].toLowerCase() === 'opus') wanted.set(codec[1], 'stereo=1;maxaveragebitrate=192000');
  }
  const done = new Set();
  const out = lines.map((line) => {
    const fmtp = /^a=fmtp:(\d+) /.exec(line);
    if (!fmtp || !wanted.has(fmtp[1])) return line;
    done.add(fmtp[1]);
    return `${line};${wanted.get(fmtp[1])}`;
  });
  for (const [type, extra] of wanted) {
    if (!done.has(type)) out.splice(out.findIndex((l) => l.startsWith(`a=rtpmap:${type} `)) + 1, 0, `a=fmtp:${type} ${extra}`);
  }
  return out.join('\r\n');
}

async function start(generation, wanted) {
  n = generation;
  quality = wanted;
  try {
    const grab = (audio) => navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio });
    // A PC with no sound device still shares its screen.
    const stream = await (quality.sound ? grab({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }).catch((err) => { main.send({ t: 'nosound', message: `${err.name}: ${err.message}`, n }); return grab(false); }) : grab(false));
    [track] = stream.getVideoTracks();
    pc = new RTCPeerConnection();
    pc.onicecandidate = (e) => { if (e.candidate) main.send({ t: 'ice', candidate: e.candidate.toJSON(), n }); };
    sender = pc.addTrack(track, stream);
    prefer(pc.getTransceivers()[0]);
    timing(pc.getTransceivers()[0]);
    const [sound] = stream.getAudioTracks();
    if (sound) pc.addTrack(sound, new MediaStream([sound]));
    await pc.setLocalDescription(await pc.createOffer());
    main.send({ t: 'offer', sdp: pc.localDescription.sdp, n });
    sharpen();
  } catch (err) {
    main.send({ t: 'error', message: String(err), n });
  }
}

// Lets go of the screen and sound before this window closes.
function finish() {
  still?.stop();
  still = null;
  for (const s of pc?.getSenders() || []) s.track?.stop();
  pc?.close();
  sender = null;
}

// What the PC's side of the video is costing, for the numbers shown on the other device.
let before = null;
setInterval(async () => {
  if (!sender || pc.connectionState !== 'connected') return;
  const report = await sender.getStats().catch(() => null);
  const now = [...(report?.values() || [])].find((s) => s.type === 'outbound-rtp');
  if (!now) return;
  const per = (total, count) => (before && before.id === now.id && now[count] > before[count] ? Math.round(((now[total] - before[total]) / (now[count] - before[count])) * 1000) : null);
  const stats = { encoder: String(now.encoderImplementation || ''), encode: per('totalEncodeTime', 'framesEncoded'), queue: per('totalPacketSendDelay', 'packetsSent'), held: String(now.qualityLimitationReason || 'none') };
  before = now;
  main.send({ t: 'pc-stats', ...stats, n });
}, 2000);

main.on(async (m) => {
  try {
    if (m.t === 'quality') { quality = { ...m.quality, sound: quality.sound, away: quality.away }; sharpen(); await tune(); }
    else if (m.t === 'still-ok') still?.received();
    else if (m.t === 'still-later') still?.later(m.rects);
    else if (m.t === 'still-sent') still?.sent(m.bytes);
    else if (m.t === 'answer' && pc) {
      await pc.setRemoteDescription({ type: 'answer', sdp: boost(m.sdp) });
      for (const c of waiting.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      await tune();
    } else if (m.t === 'ice' && pc && m.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.candidate);
      else waiting.push(m.candidate);
    }
  } catch { /* a candidate or setting that does not work is skipped */ }
});
